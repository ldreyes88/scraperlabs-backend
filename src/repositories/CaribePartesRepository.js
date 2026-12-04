// src/repositories/CaribePartesRepository.js
const { dynamoDB, TABLES } = require('../config/database');
const { ScanCommand, BatchWriteCommand } = require('@aws-sdk/lib-dynamodb');

const INDEX_TTL_MS = 15 * 60 * 1000; // 15 minutos en memoria warm de Lambda

// Diccionario de marcas y modelos clave para exigir coincidencia vehicular cuando el usuario menciona vehículo
const VEHICLE_TOKENS = new Set([
  'chevrolet', 'renault', 'toyota', 'mazda', 'kia', 'hyundai', 'nissan', 'suzuki',
  'ford', 'volkswagen', 'mitsubishi', 'honda', 'jeep', 'dodge', 'peugeot', 'fiat',
  'chery', 'jac', 'foton', 'dfsk', 'subaru', 'ssangyong', 'isuzu', 'daihatsu',
  'spark', 'cronos', 'gt', 'beat', 'sail', 'aveo', 'optra', 'astra', 'onix', 'tracker',
  'cruze', 'sonic', 'captiva', 'dmax', 'luv', 'rodeo', 'corsa', 'esteem', 'swift',
  'vitara', 'alto', 'jimny', 'baleno', 'ertiga', 'celerio', 'zafira',
  'logan', 'sandero', 'stepway', 'duster', 'oroch', 'captur', 'kwid', 'clio',
  'symbol', 'megane', 'twingo', 'kangoo', 'koleos', 'master', 'trafic', 'fluence',
  'hilux', 'vigo', 'revo', 'prado', 'fortuner', '4runner', 'rav4', 'corolla',
  'yaris', 'camry', 'land', 'cruiser', 'tundra', 'burbuja', 'macho',
  'allegro', 'cx5', 'cx30', 'cx3', 'cx9', 'bt50', 'demio',
  'picanto', 'ion', 'ekotaxi', 'rio', 'stylus', 'spice', 'cerato', 'forte',
  'sportage', 'sorento', 'soul', 'carens', 'pregios',
  'atos', 'i10', 'getz', 'accent', 'vision', 'verna', 'gyro', 'elantra', 'sonata', 'tucson',
  'ix35', 'santa', 'starex', 'h1', 'hd65', 'hd78',
  'march', 'versa', 'sentra', 'almera', 'b13', 'b14', 'b15', 'tiida', 'note', 'kicks',
  'qashqai', 'xtrail', 'pathfinder', 'murano', 'frontier', 'np300', 'navara', 'd21', 'd22', 'urvan',
  'fiesta', 'ecosport', 'escape', 'explorer', 'ranger', 'fusion', 'focus',
  'gol', 'voyage', 'saveiro', 'jetta', 'bora', 'amarok', 'tiguan', 'crossfox',
  'montero', 'l200', 'sportero', 'asx', 'outlander', 'lancer', 'canter',
  'civic', 'crv', 'fit', 'pilot', 'hrv', 'n200', 'n300', 'n400', 'nhr', 'nkr', 'npr'
]);

const CONVERSATIONAL_STOPWORDS = new Set([
  'cuanto', 'cuanta', 'cuantos', 'cuantas', 'salen', 'sale', 'vale', 'valen',
  'cuesta', 'cuestan', 'precio', 'precios', 'costo', 'valor', 'buenas', 'tardes',
  'dias', 'noches', 'hola', 'amigo', 'amigos', 'favor', 'porfa', 'tienes', 'tienen',
  'tiene', 'habra', 'hay', 'necesito', 'busco', 'cotizar', 'cotizacion', 'para',
  'con', 'del', 'los', 'las', 'unos', 'unas', 'que', 'como', 'donde', 'cuando',
  'quien', 'por', 'sobre', 'este', 'esta', 'estos', 'estas', 'ese', 'esa', 'mio',
  'carro', 'auto', 'vehiculo', 'camioneta', 'modelo', 'marca', 'referencia',
  'repuesto', 'repuestos', 'original', 'homologado', 'unidad', 'unidades', 'par',
  'juego', 'disponible', 'disponibles', 'stock', 'gracias', 'señor', 'senor'
]);

// Sinónimos automotrices bidireccionales en Colombia (normalizados y lematizados)
const SYNONYM_GROUPS = [
  ['munec', 'bielet'],
  ['tiemp', 'reparticion', 'distribucion'],
  ['clutch', 'embragu'],
  ['bocin', 'rodamient', 'baliner'],
  ['tijer', 'meset'],
  ['homocinetic', 'punt'],
  ['guardapolv', 'chup', 'fuell'],
  ['empaqu', 'empaquetadur', 'junt']
];

class CaribePartesRepository {
  static _cache = {
    loadedAt: 0,
    loadingPromise: null,
    catalogs: new Map() // catalogId -> { docs, codeMap, invertedIndex, idf, vocab }
  };

  static invalidateCache() {
    this._cache.loadedAt = 0;
    this._cache.loadingPromise = null;
    this._cache.catalogs.clear();
  }

  /**
   * Decodifica texto exportado en MacRoman (0x84 = Ñ) o UTF-8 de forma limpia
   */
  static decodeMacRomanBuffer(buffer) {
    let out = '';
    for (let i = 0; i < buffer.length; i++) {
      const b = buffer[i];
      if (b === 0x84) out += 'Ñ';
      else out += String.fromCharCode(b);
    }
    return out;
  }

  /**
   * Repara palabras pegadas y corrupciones generadas por reemplazos masivos en Excel/ERP
   * (ej: OPTRASERO -> OPTRA, ELANTRASERO -> ELANTRA, SENTRASERO -> SENTRA, TRASERODERECHAMAZDA -> TRASERO DERECHA MAZDA)
   * devolviendo un título limpio y legible para mostrar al cliente.
   */
  static cleanProductDisplayName(raw = '') {
    if (!raw) return '';
    let s = String(raw)
      // 1. Revertir corrupciones internas de modelos/marcas producidas en el Excel origen
      .replace(/OPTRASERO/gi, 'OPTRA ')
      .replace(/ELANTRASERO/gi, 'ELANTRA ')
      .replace(/SENTRASERO/gi, 'SENTRA ')
      .replace(/A[SZ]TRASERO/gi, 'ASTRA ')
      .replace(/ZETRASERO/gi, 'ZETRA ')
      .replace(/PAT+HFINDERECHA|PATFHINDERECHA/gi, 'PATHFINDER ')
      .replace(/OUTLANDERECHA/gi, 'OUTLANDER ')
      .replace(/XTENDERECHA|XTRNDERECHA/gi, 'XTENDER ')
      .replace(/\bDDELANTERO/gi, 'DELANTERO')
      // 2. Corregir errores ortográficos visibles frecuentes del ERP
      .replace(/\bREPATACION\b/gi, 'REPARACION')
      .replace(/\bLAN\s+CRUSIER\b/gi, 'LAND CRUISER')
      .replace(/\bCRUSIER\b/gi, 'CRUISER');

    // 3. Separar cadenas pegadas de posiciones (aplicar 2 pasadas para cadenas triples ej. SUPERIORDELANTERODERECHACHEVROLET)
    for (let pass = 0; pass < 2; pass++) {
      s = s.replace(
        /(SUPERIOR|INFERIOR|EXTERIOR|INTERIOR|DELANTER[OA]|TRASER[OA]|IZQUIERD[OA]|DERECH[OA])(?=[A-Z0-9ÁÉÍÓÚÑ])/gi,
        '$1 '
      );
      s = s.replace(
        /(?<=[A-ZÁÉÍÓÚÑ]{3})(SUPERIOR|INFERIOR|DELANTER[OA]|TRASER[OA]|IZQUIERD[OA]|DERECH[OA])\b/gi,
        ' $1'
      );
    }

    // 4. Separar modelo pegado a cilindraje (ej. VIGO2.7 -> VIGO 2.7) y normalizar espacios en "/"
    s = s
      .replace(/([A-ZÁÉÍÓÚÑ]{3,})(\d+\.\d+)/gi, '$1 $2')
      .replace(/\s*\/\s*/g, ' / ')
      .replace(/\bA\s*\/\s*C\b/gi, 'A/C')
      .replace(/\bA\s*\/\s*T\b/gi, 'A/T')
      .replace(/\bM\s*\/\s*T\b/gi, 'M/T')
      .replace(/\s{2,}/g, ' ')
      .trim();

    return s;
  }

  /**
   * Normaliza texto automotriz separando palabras pegadas, corrigiendo errores comunes de ERP
   * y expandiendo abreviaturas frecuentes de catálogos de repuestos.
   */
  static normalizeAutoText(raw = '') {
    if (!raw) return '';
    let s = this.cleanProductDisplayName(raw)
      .toLowerCase()
      .replace(/ñ/g, 'n')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '');

    // Normalizar modelos con guiones
    s = s
      .replace(/\bd[\s-]*max\b/g, 'dmax')
      .replace(/\bcx[\s-]*5\b/g, 'cx5')
      .replace(/\bcx[\s-]*30\b/g, 'cx30')
      .replace(/\bcx[\s-]*3\b/g, 'cx3')
      .replace(/\bcx[\s-]*9\b/g, 'cx9')
      .replace(/\bbt[\s-]*50\b/g, 'bt50')
      .replace(/\brav[\s-]*4\b/g, 'rav4')
      .replace(/\bcr[\s-]*v\b/g, 'crv')
      .replace(/\bhr[\s-]*v\b/g, 'hrv')
      .replace(/\bx[\s-]*trail\b/g, 'xtrail')
      .replace(/\bt[\s-]*cross\b/g, 'tcross')
      .replace(/\bf\.?\s*a\/c\.?\b/g, 'filtro aire acondicionado')
      .replace(/\bf\.?\s*a\.?\b/g, 'filtro aire')
      .replace(/\bf\.?\s*c\.?\b/g, 'filtro combustible')
      .replace(/\ba\/t\b|\batm\b/g, 'automatico')
      .replace(/\bm\/t\b/g, 'mecanico');

    // Preservar puntos decimales de cilindrajes (ej. 1.6, 1.8, 2.0, 2.5, 2.7, 3.2, 3.5)
    s = s.replace(/(\d),(\d)/g, '$1.$2');
    s = s.replace(/[^a-z0-9.]+/g, ' ');
    // Quitar puntos que NO estén entre dos dígitos (ej. "che." -> "che ")
    s = s.replace(/(?<!\d)\.|\.(?!\d)/g, ' ');

    // Corregir errores de digitación de origen y expandir abreviaturas
    const replacements = {
      che: 'chevrolet',
      chev: 'chevrolet',
      ren: 'renault',
      toy: 'toyota',
      maz: 'mazda',
      hyu: 'hyundai',
      nis: 'nissan',
      mit: 'mitsubishi',
      suz: 'suzuki',
      repatacion: 'reparacion',
      crusier: 'cruiser',
      amortigudor: 'amortiguador',
      distribuicion: 'distribucion',
      embrage: 'embrague',
      estabilisador: 'estabilizador',
      estabilisadora: 'estabilizadora',
      estab: 'estabilizador',
      tras: 'trasero',
      izq: 'izquierdo',
      lh: 'izquierdo',
      der: 'derecho',
      rh: 'derecho',
      sup: 'superior',
      inf: 'inferior',
      aut: 'automatico',
      mec: 'mecanico',
      dir: 'direccion',
      adm: 'admision',
      esc: 'escape'
    };

    const tokens = s.split(/\s+/).filter(Boolean).map(tok => replacements[tok] || tok);
    // "lan cruiser" -> "land cruiser"
    for (let i = 0; i < tokens.length - 1; i++) {
      if (tokens[i] === 'lan' && tokens[i + 1] === 'cruiser') {
        tokens[i] = 'land';
      }
    }

    return tokens.join(' ').trim();
  }

  /**
   * Lematizador ligero español enfocado en vocabulario automotriz
   */
  static stemToken(word) {
    if (!word) return '';
    // Preservar dígitos puros ("3", "2", "6") y cilindrajes ("2.7", "1.6") o códigos con números
    if (/\d/.test(word)) return word;
    if (word.length <= 3) return word;

    let w = word;
    // Unificar género/plural de posiciones y repuestos
    if (w.startsWith('delanter')) return 'delanter';
    if (w.startsWith('traser')) return 'traser';
    if (w.startsWith('izquierd')) return 'izquierd';
    if (w.startsWith('derech')) return 'derech';
    if (w.startsWith('estabilizad')) return 'estabilizad';
    if (w.startsWith('amortiguador')) return 'amortiguador';
    if (w.startsWith('rodamient')) return 'rodamient';
    if (w.startsWith('automatic')) return 'automatic';
    if (w.startsWith('mecanic')) return 'mecanic';
    if (w.startsWith('hidraulic')) return 'hidraulic';
    if (w.startsWith('electric')) return 'electric';

    if (w.endsWith('adores')) w = w.slice(0, -2);
    else if (w.endsWith('ciones')) w = w.slice(0, -2);
    else if (w.endsWith('es') && w.length > 5 && /[dlrnstz]es$/.test(w)) w = w.slice(0, -2);
    else if ((w.endsWith('os') || w.endsWith('as') || w.endsWith('es')) && w.length > 4) w = w.slice(0, -2);
    else if ((w.endsWith('o') || w.endsWith('a') || w.endsWith('e')) && w.length > 4 && !VEHICLE_TOKENS.has(w)) {
      w = w.slice(0, -1);
    }

    return w;
  }

  /**
   * Extrae tokens significativos manteniendo modelos de 1 dígito (Mazda 2/3/6) y cilindrajes (2.7)
   */
  static tokenizeForSearch(text) {
    const normalized = this.normalizeAutoText(text);
    if (!normalized) return [];

    const rawWords = normalized.split(/\s+/);
    const result = [];

    for (const w of rawWords) {
      if (!w || CONVERSATIONAL_STOPWORDS.has(w)) continue;
      // Permitir dígitos de modelo de 1 carácter (ej: Mazda 3, Mazda 2, Mazda 6, Renault 4/9)
      if (w.length === 1 && !/^[2345689]$/.test(w)) continue;
      const stem = this.stemToken(w);
      if (stem) result.push(stem);
    }

    return Array.from(new Set(result));
  }

  /**
   * Expande sinónimos automotrices para enriquecer índice o consulta
   */
  static expandSynonyms(stems = []) {
    const expanded = new Set(stems);
    for (const s of stems) {
      for (const group of SYNONYM_GROUPS) {
        if (group.some(g => s.startsWith(g) || g.startsWith(s))) {
          for (const g of group) expanded.add(g);
        }
      }
    }
    return Array.from(expanded);
  }

  /**
   * Distancia de edición <= 1 ultrarrápida para tolerar errores ortográficos del cliente
   */
  static isEditDistanceAtMostOne(a, b) {
    const la = a.length;
    const lb = b.length;
    if (Math.abs(la - lb) > 1) return false;
    if (a === b) return true;

    let i = 0;
    let j = 0;
    let edits = 0;
    while (i < la && j < lb) {
      if (a[i] === b[j]) {
        i++;
        j++;
      } else {
        edits++;
        if (edits > 1) return false;
        if (la > lb) i++;
        else if (lb > la) j++;
        else {
          i++;
          j++;
        }
      }
    }
    if (i < la || j < lb) edits++;
    return edits <= 1;
  }

  /**
   * Extrae códigos OEM embebidos en descripciones tipo "PRODUCTO / MARCA / 16603-75010"
   */
  static extractEmbeddedCodes(codigo = '', nombreOriginal = '', referenciaOEM = '') {
    const codes = new Set();
    const addClean = (val) => {
      if (!val) return;
      const clean = String(val).replace(/[^a-zA-Z0-9]/g, '').toLowerCase();
      if (clean.length >= 4 && /\d/.test(clean)) {
        codes.add(clean);
        // También versión sin ceros a la izquierda para códigos de barras
        const noLeadingZeros = clean.replace(/^0+/, '');
        if (noLeadingZeros.length >= 4) codes.add(noLeadingZeros);
      }
    };

    addClean(codigo);
    addClean(referenciaOEM);

    // Extraer segmentos tras "/" en nombreOriginal (donde viene la referencia OEM en BD CARIBE PARTES)
    const slashParts = String(nombreOriginal).split('/').slice(1);
    for (const part of slashParts) {
      for (const token of part.trim().split(/\s+/)) {
        const clean = token.replace(/[^a-zA-Z0-9]/g, '');
        if (clean.length >= 4 && /\d/.test(clean)) {
          addClean(clean);
        }
      }
    }

    return Array.from(codes);
  }

  /**
   * Construye el índice invertido + tabla BM25/IDF para una lista de documentos
   */
  static buildCatalogIndex(items = []) {
    const docs = [];
    const codeMap = new Map();
    const invertedIndex = new Map();

    for (let idx = 0; idx < items.length; idx++) {
      const raw = items[idx];
      const textSource = `${raw.nombreOriginal || ''} ${raw.marca || ''} ${raw.grupo || ''} ${raw.referenciaOEM || ''} ${raw.codigo || ''}`;
      const baseTokens = this.tokenizeForSearch(textSource);
      const indexedTokens = this.expandSynonyms(baseTokens);
      const groupNorm = this.normalizeAutoText(raw.grupo || '');
      const nameNorm = this.normalizeAutoText(raw.nombreOriginal || '');

      const nombreLimpio = this.cleanProductDisplayName(raw.nombreOriginal || '');
      const doc = {
        codigo: raw.codigo,
        codigoLimpio: raw.codigoLimpio || String(raw.codigo || '').replace(/[^a-zA-Z0-9]/g, ''),
        referenciaOEM: raw.referenciaOEM || '',
        nombreOriginal: raw.nombreOriginal || '',
        nombreLimpio,
        marca: raw.marca || 'GENERICA',
        grupo: (raw.grupo || 'REPUESTOS').trim(),
        groupNorm,
        nameNorm,
        stockTotal: Number(raw.stockTotal || 0),
        disponible: Boolean(raw.disponible || Number(raw.stockTotal || 0) > 0),
        precio: Number(raw.precio || 0),
        precioFormato: raw.precioFormato || `$ ${Number(raw.precio || 0).toLocaleString('es-CO')}`,
        tokenSet: new Set(indexedTokens)
      };
      docs.push(doc);

      // Indexar códigos de barras y OEMs en O(1)
      const allCodes = this.extractEmbeddedCodes(raw.codigo, raw.nombreOriginal, raw.referenciaOEM);
      for (const c of allCodes) {
        let list = codeMap.get(c);
        if (!list) {
          list = [];
          codeMap.set(c, list);
        }
        list.push(idx);
      }

      // Indexar tokens en índice invertido
      for (const tok of doc.tokenSet) {
        let postings = invertedIndex.get(tok);
        if (!postings) {
          postings = [];
          invertedIndex.set(tok, postings);
        }
        postings.push(idx);
      }
    }

    const N = Math.max(docs.length, 1);
    const idf = new Map();
    const vocab = [];
    for (const [tok, postings] of invertedIndex.entries()) {
      const df = postings.length;
      idf.set(tok, Math.log(1 + (N - df + 0.5) / (df + 0.5)));
      if (tok.length >= 4 && !/\d/.test(tok)) {
        vocab.push(tok);
      }
    }

    return { docs, codeMap, invertedIndex, idf, vocab };
  }

  /**
   * Carga todos los catálogos desde DynamoDB usando Scan paralelo de 4 segmentos y los cachea en RAM
   */
  static async ensureIndexLoaded() {
    const now = Date.now();
    if (this._cache.catalogs.size > 0 && (now - this._cache.loadedAt) < INDEX_TTL_MS) {
      return this._cache.catalogs;
    }

    if (this._cache.loadingPromise) {
      return this._cache.loadingPromise;
    }

    this._cache.loadingPromise = (async () => {
      try {
        const TABLE_NAME = TABLES.CARIBE_PARTES_PRODUCTS;
        const TOTAL_SEGMENTS = 4;

        const scanSegment = async (segment) => {
          const segItems = [];
          let lastKey = undefined;
          do {
            const res = await dynamoDB.send(new ScanCommand({
              TableName: TABLE_NAME,
              Segment: segment,
              TotalSegments: TOTAL_SEGMENTS,
              ProjectionExpression: 'catalogId, codigo, codigoLimpio, referenciaOEM, nombreOriginal, marca, grupo, stockTotal, disponible, precio, precioFormato',
              ExclusiveStartKey: lastKey
            }));
            if (res.Items && res.Items.length > 0) {
              segItems.push(...res.Items);
            }
            lastKey = res.LastEvaluatedKey;
          } while (lastKey);
          return segItems;
        };

        const segmentsResult = await Promise.all(
          Array.from({ length: TOTAL_SEGMENTS }, (_, seg) => scanSegment(seg))
        );
        const allItems = segmentsResult.flat();

        const grouped = new Map();
        for (const item of allItems) {
          const catId = item.catalogId || 'lubricantes-caribe';
          let bucket = grouped.get(catId);
          if (!bucket) {
            bucket = [];
            grouped.set(catId, bucket);
          }
          bucket.push(item);
        }

        const builtCatalogs = new Map();
        for (const [catId, list] of grouped.entries()) {
          builtCatalogs.set(catId, this.buildCatalogIndex(list));
        }

        this._cache.catalogs = builtCatalogs;
        this._cache.loadedAt = Date.now();
        console.log(`[CaribePartesRepository] Índice híbrido en memoria cargado (${allItems.length} SKUs en ${builtCatalogs.size} catálogo(s)).`);
        return builtCatalogs;
      } finally {
        this._cache.loadingPromise = null;
      }
    })();

    return this._cache.loadingPromise;
  }

  /**
   * Carga masiva por lotes de 25 items en DynamoDB con concurrencia controlada
   */
  static async batchWrite(items = []) {
    const TABLE_NAME = TABLES.CARIBE_PARTES_PRODUCTS;
    const CHUNK_SIZE = 25;
    const CONCURRENCY = 8;

    const chunks = [];
    for (let i = 0; i < items.length; i += CHUNK_SIZE) {
      chunks.push(items.slice(i, i + CHUNK_SIZE));
    }

    const writeChunk = async (chunk) => {
      let params = {
        RequestItems: {
          [TABLE_NAME]: chunk.map(item => ({ PutRequest: { Item: item } }))
        }
      };

      let retries = 0;
      do {
        const response = await dynamoDB.send(new BatchWriteCommand(params));
        const unprocessed = response.UnprocessedItems?.[TABLE_NAME];
        if (unprocessed && unprocessed.length > 0) {
          retries++;
          await new Promise(res => setTimeout(res, 150 * retries));
          params = { RequestItems: { [TABLE_NAME]: unprocessed } };
        } else {
          break;
        }
      } while (retries < 6);
    };

    for (let i = 0; i < chunks.length; i += CONCURRENCY) {
      const batch = chunks.slice(i, i + CONCURRENCY);
      await Promise.all(batch.map(writeChunk));
    }
  }

  /**
   * Ejecuta la búsqueda híbrida BM25 + Códigos OEM + Desambiguación Automotriz sobre un índice construido
   */
  static searchInIndex(catalogIndex, { query = '', vehicle = '', partType = '', limit = 6 }) {
    if (!catalogIndex || catalogIndex.docs.length === 0) return [];
    const { docs, codeMap, invertedIndex, idf, vocab } = catalogIndex;

    const fullText = `${query} ${vehicle} ${partType}`.trim();
    if (!fullText) return [];

    // 1. Búsqueda O(1) por código de barras o referencia OEM exacta
    const rawTokens = fullText.split(/[\s,;:/]+/).filter(Boolean);
    const directDocIndices = new Set();
    for (const raw of rawTokens) {
      const clean = raw.replace(/[^a-zA-Z0-9]/g, '').toLowerCase();
      // Evitar falsos positivos con años (2010-2029) o viscosidades (20w50)
      const isYear = /^20[0-2]\d$/.test(clean);
      const isViscosity = /^\d{1,2}w\d{2}$/.test(clean);
      if (clean.length >= 4 && /\d/.test(clean) && !isYear && !isViscosity) {
        const matches = codeMap.get(clean) || codeMap.get(clean.replace(/^0+/, ''));
        if (matches) {
          for (const idx of matches) directDocIndices.add(idx);
        }
      }
    }

    if (directDocIndices.size > 0) {
      return Array.from(directDocIndices)
        .map(idx => docs[idx])
        .sort((a, b) => (Number(b.disponible) - Number(a.disponible)) || (a.precio - b.precio))
        .slice(0, limit);
    }

    // 2. Tokenización semántica + corrección ortográfica automática (distancia <= 1)
    const rawQueryTerms = this.tokenizeForSearch(fullText);
    if (rawQueryTerms.length === 0) return [];

    const resolvedTerms = [];
    for (const term of rawQueryTerms) {
      if (invertedIndex.has(term)) {
        resolvedTerms.push(term);
      } else if (term.length >= 4 && !/\d/.test(term)) {
        // Fallback fuzzy para errores ortográficos del usuario (ej. "amortigudor", "hiluz")
        let bestMatch = null;
        let bestDf = 0;
        for (const v of vocab) {
          if (this.isEditDistanceAtMostOne(term, v)) {
            const df = invertedIndex.get(v)?.length || 0;
            if (df > bestDf) {
              bestDf = df;
              bestMatch = v;
            }
          }
        }
        resolvedTerms.push(bestMatch || term);
      } else {
        resolvedTerms.push(term);
      }
    }

    // Detectar qué tokens de la consulta corresponden al vehículo vs al repuesto
    const normWords = this.normalizeAutoText(fullText).split(/\s+/);
    const vehicleQueryStems = new Set();
    for (const w of normWords) {
      if (VEHICLE_TOKENS.has(w) || /^[2345689]$/.test(w) || /^\d+\.\d+$/.test(w)) {
        vehicleQueryStems.add(this.stemToken(w));
      }
    }

    // Tokens que describen el repuesto en sí (no son vehículo ni posición pura)
    const POSITIONAL_STEMS = new Set(['delanter', 'traser', 'izquierd', 'derech', 'superior', 'inferior', 'automatic', 'mecanic']);
    const partQueryStems = new Set(
      resolvedTerms.filter(t => !vehicleQueryStems.has(t) && !POSITIONAL_STEMS.has(t))
    );

    // Recolectar candidatos desde el índice invertido (incluyendo sinónimos por concepto)
    const candidateScores = new Map(); // docIdx -> { matchedConcepts, idfSum, matchedVehicleCount, matchedPartCount }
    let totalQueryIdf = 0;

    for (const term of resolvedTerms) {
      const termVariants = this.expandSynonyms([term]);
      // IDF representativo del concepto (usando el término original o el mejor variante)
      const conceptIdf = idf.get(term) || Math.max(...termVariants.map(v => idf.get(v) || 0), 2.5);
      totalQueryIdf += conceptIdf;

      // Reunir documentos que cumplan cualquiera de las variantes sinónimas de este concepto
      const matchedForConcept = new Set();
      for (const variant of termVariants) {
        const postings = invertedIndex.get(variant);
        if (postings) {
          for (const docIdx of postings) matchedForConcept.add(docIdx);
        }
      }

      const isVehicleConcept = vehicleQueryStems.has(term);
      const isPartConcept = partQueryStems.has(term);
      for (const docIdx of matchedForConcept) {
        let entry = candidateScores.get(docIdx);
        if (!entry) {
          entry = { matchedConcepts: 0, idfSum: 0, matchedVehicleCount: 0, matchedPartCount: 0 };
          candidateScores.set(docIdx, entry);
        }
        entry.matchedConcepts += 1;
        entry.idfSum += conceptIdf;
        if (isVehicleConcept) entry.matchedVehicleCount += 1;
        if (isPartConcept) entry.matchedPartCount += 1;
      }
    }

    if (candidateScores.size === 0) return [];

    // Contexto para desambiguación de categorías principales vs sub-accesorios
    const qNorm = this.normalizeAutoText(fullText);
    const asksSubPart = /\b(soporte|soportes|tope|topes|guardapolvo|guardapolvos|balinera|balineras|copela|copelas|arandela|buje|bujes)\b/.test(qNorm);
    const asksShock = /\bamortiguador/.test(qNorm) && !asksSubPart;
    const asksBrakePad = /\bpastilla/.test(qNorm);
    const asksBrakeDisc = /\bdisco/.test(qNorm) && /\bfreno/.test(qNorm);
    const asksClutchKit = /\b(clutch|embrague)\b/.test(qNorm) && !/\b(bomba|guaya|cilindro)\b/.test(qNorm);
    const requiredVehicles = vehicleQueryStems.size;
    const requiredParts = partQueryStems.size;

    const scored = [];
    for (const [docIdx, stats] of candidateScores.entries()) {
      const doc = docs[docIdx];

      // Si el cliente especificó vehículo y este candidato no coincide con NINGÚN token del vehículo, descartar
      if (requiredVehicles > 0 && stats.matchedVehicleCount === 0) {
        continue;
      }
      // Si el cliente especificó repuesto y este candidato no coincide con NINGÚN token del repuesto, descartar
      if (requiredParts > 0 && stats.matchedPartCount === 0) {
        continue;
      }

      const coverageRatio = stats.idfSum / Math.max(totalQueryIdf, 1);
      let score = stats.idfSum * (1 + coverageRatio * 1.5) + (stats.matchedConcepts * 3.0);

      // Penalizar si faltó parte del vehículo específico (ej. pidió "spark gt" o "mazda 3" y solo coincidió la marca)
      if (requiredVehicles > 1 && stats.matchedVehicleCount < requiredVehicles) {
        score -= (requiredVehicles - stats.matchedVehicleCount) * 8.0;
      }

      // Bonus de desambiguación por categoría exacta
      if (asksShock) {
        if (doc.groupNorm === 'amortiguadores') score += 10.0;
        else if (doc.groupNorm.includes('soporte') || doc.groupNorm.includes('tope') || doc.groupNorm.includes('balinera')) score -= 6.0;
      }
      if (asksBrakePad && doc.groupNorm.includes('pastillas')) score += 8.0;
      if (asksBrakeDisc && doc.groupNorm.includes('discos')) score += 8.0;
      if (asksClutchKit && doc.groupNorm === 'kit clutch') score += 7.0;

      // Desempate por disponibilidad física en almacén
      if (doc.stockTotal > 0) {
        score += 2.2;
      }

      scored.push({ doc, score, matchedConcepts: stats.matchedConcepts });
    }

    scored.sort((a, b) => b.score - a.score);

    // Filtrar candidatos débiles si ya tenemos coincidencias de alta cobertura
    const topConcepts = scored[0]?.matchedConcepts || 0;
    const minConcepts = topConcepts >= 3 ? topConcepts - 1 : 1;

    const uniqueResults = [];
    const seenCodes = new Set();
    for (const entry of scored) {
      if (entry.matchedConcepts < minConcepts && uniqueResults.length >= 2) continue;
      if (!seenCodes.has(entry.doc.codigo)) {
        seenCodes.add(entry.doc.codigo);
        uniqueResults.push(entry.doc);
      }
      if (uniqueResults.length >= limit) break;
    }

    return uniqueResults;
  }

  /**
   * Punto de entrada principal usado por AgentOrchestratorService
   */
  static async searchProducts({ query = '', vehicle = '', partType = '', catalogId = 'caribe-partes', limit = 6 }) {
    try {
      const catalogs = await this.ensureIndexLoaded();
      const targetIndex = catalogs.get(catalogId) || catalogs.get('caribe-partes') || catalogs.get('lubricantes-caribe');
      if (!targetIndex) return [];

      return this.searchInIndex(targetIndex, { query, vehicle, partType, limit });
    } catch (error) {
      console.error('[CaribePartesRepository] Error en búsqueda híbrida:', error);
      return [];
    }
  }
}

module.exports = CaribePartesRepository;
