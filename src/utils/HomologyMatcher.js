/**
 * Utilitario de scoring y homologación lógica para Hunter
 * Determina si un producto encontrado en un marketplace es homólogo al producto base.
 */

// Palabras de ruido o accesorios que descalifican inmediatamente
const ACCESSORY_KEYWORDS = [
  'funda', 'forro', 'protector', 'repuesto', 'accesorio', 'accesorios', 'soporte',
  'cable', 'cargador', 'adaptador', 'filtro', 'manual', 'tapa', 'bandeja', 'repisa',
  'control remoto', 'bateria', 'estuche', 'vidrio templado', 'vidrio', 'lamina', 'pelicula',
  'mica', 'correa', 'manilla', 'motor', 'tubo', 'manguera', 'resistencia', 'termostato',
  'valvula', 'empaque', 'case', 'cover', 'sleeve', 'bolso', 'morral', 'maletin', 'mochila',
  'tripode', 'hub', 'dock', 'antena', 'mousepad', 'base refrigerante', 'airtag',
  'mouse', 'raton', 'teclado', 'keyboard', 'lapiz', 'pencil', 'stylus', 'diadema'
];

// Palabras de periféricos que pueden aparecer legítimamente como bundle ("Tablet con Teclado y Lápiz")
const BUNDLE_TOLERABLE_PERIPHERALS = new Set([
  'mouse', 'raton', 'teclado', 'keyboard', 'lapiz', 'pencil', 'stylus', 'funda', 'estuche', 'cargador', 'correa'
]);

/**
 * Verifica si una palabra de periférico aparece solo como bundle/incluido del equipo principal
 * (ej. "Tablet Lenovo con Teclado y Lapiz", "Portátil HP + Mouse", "iPad incluye Pencil").
 */
function isPeripheralMentionedAsBundle(candNorm, keyword) {
  if (!BUNDLE_TOLERABLE_PERIPHERALS.has(keyword)) return false;
  const bundleRegex = new RegExp(`\\b(?:con|incluye|incluido|incluida|mas|y)\\s+(?:su\\s+|el\\s+|la\\s+|un\\s+|una\\s+)?${keyword}\\b`, 'i');
  if (!bundleRegex.test(candNorm)) return false;
  // Asegurar que la palabra no encabece el título (si empieza por "Mouse..." o "Teclado...", ES el periférico)
  const startsWithKeyword = new RegExp(`^(?:kit\\s+|combo\\s+)?${keyword}\\b`, 'i').test(candNorm);
  return !startsWithKeyword;
}

/**
 * Detecta patrones de accesorio relacional ("Mouse para iPad A16", "Case for iPhone 15", "Compatible con Galaxy S24"):
 * Si los términos principales del producto buscado aparecen SOLO después de "para/for/compatible con"
 * y la búsqueda base no incluye esos conectores, el candidato es un accesorio PARA el producto, no el producto.
 */
function isRelationalAccessory(baseNorm = '', candNorm = '') {
  if (!baseNorm || !candNorm) return false;
  if (/\b(?:para|for|compatible)\b/i.test(baseNorm)) return false;

  const relMatch = candNorm.match(/\b(para|for|compatible\s+con)\b/i);
  if (!relMatch || relMatch.index === undefined) return false;

  const beforeRel = candNorm.slice(0, relMatch.index).trim();
  const afterRel = candNorm.slice(relMatch.index + relMatch[0].length).trim();
  if (!beforeRel || !afterRel) return false;

  const stopWords = new Set(['de', 'la', 'el', 'en', 'para', 'con', 'y', 'los', 'las', 'un', 'una']);
  const baseTokens = baseNorm.split(' ').filter(t => t.length >= 2 && !stopWords.has(t));
  if (baseTokens.length === 0) return false;

  const beforeHits = baseTokens.filter(t => new RegExp(`\\b${t}\\b`, 'i').test(beforeRel)).length;
  const afterHits = baseTokens.filter(t => new RegExp(`\\b${t}\\b`, 'i').test(afterRel)).length;

  // Si antes de "para/for/compatible con" no aparece el producto buscado (0 hits)
  // y después sí aparecen los términos del producto buscado, es un accesorio relacional.
  return beforeHits === 0 && afterHits >= 1;
}

// Familias canónicas de colores (español + equivalentes comerciales/inglés)
const COLOR_FAMILIES = [
  { canonical: 'negro', terms: ['negro', 'negra', 'black', 'obsidiana', 'obsidian', 'medianoche', 'midnight', 'grafito', 'graphite', 'onix', 'onyx', 'carbon'] },
  { canonical: 'gris', terms: ['gris', 'gray', 'grey', 'plata', 'plateado', 'plateada', 'silver', 'plomo', 'acero', 'inox', 'inoxidable'] },
  { canonical: 'blanco', terms: ['blanco', 'blanca', 'white', 'estelar', 'starlight', 'crema', 'cream', 'marfil', 'ivory', 'perla', 'pearl'] },
  { canonical: 'azul', terms: ['azul', 'blue', 'marino', 'navy', 'celeste', 'cian', 'cyan', 'zafiro', 'sapphire', 'cobalto', 'cobalt', 'ultramar', 'ultramarine'] },
  { canonical: 'morado', terms: ['morado', 'morada', 'violeta', 'violet', 'purpura', 'purple', 'lila', 'lilac', 'lavanda', 'lavender', 'ciruela', 'plum'] },
  { canonical: 'rojo', terms: ['rojo', 'roja', 'red', 'borgona', 'burgundy', 'vino', 'wine', 'carmesi', 'coral', 'escarlata'] },
  { canonical: 'verde', terms: ['verde', 'green', 'menta', 'mint', 'oliva', 'olive', 'esmeralda', 'emerald', 'salvia', 'sage', 'jade', 'lima', 'lime', 'turquesa', 'turquoise', 'teal'] },
  { canonical: 'rosado', terms: ['rosado', 'rosada', 'rosa', 'pink', 'rose', 'fucsia', 'fuchsia', 'salmon'] },
  { canonical: 'dorado', terms: ['dorado', 'dorada', 'oro', 'gold', 'champagne', 'champan', 'bronce', 'bronze', 'cobre', 'copper', 'arena', 'sand', 'desierto', 'desert', 'beige'] },
  { canonical: 'amarillo', terms: ['amarillo', 'amarilla', 'yellow', 'ambar', 'amber'] },
  { canonical: 'naranja', terms: ['naranja', 'anaranjado', 'anaranjada', 'orange', 'durazno', 'peach', 'terracota'] },
  { canonical: 'cafe', terms: ['cafe', 'marron', 'brown', 'chocolate'] }
];

/**
 * Extrae las familias de colores presentes en un texto ya normalizado.
 */
function extractColors(text = '') {
  const norm = cleanString(text);
  if (!norm) return [];
  const found = [];
  for (const family of COLOR_FAMILIES) {
    const matched = family.terms.some(term => new RegExp(`\\b${term}\\b`, 'i').test(norm));
    if (matched) {
      found.push(family.canonical);
    }
  }
  return found;
}

/**
 * Normaliza cadenas de texto eliminando acentos, caracteres especiales y puntuación.
 */
function cleanString(str = '') {
  return String(str)
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Extrae especificaciones numéricas clave (ej. 173 litros, 128 gb almacenamiento, 12 gb ram, 55 pulgadas, etc.)
 */
function extractAttributes(text = '') {
  const norm = cleanString(text);
  const attributes = {};

  // 1. Memoria RAM explícita (ej. "12 gb ram", "ram 12gb", "16gb de ram")
  const ramBefore = norm.match(/\b(\d+)\s*gb\s*(?:de\s*)?ram\b/);
  const ramAfter = norm.match(/\bram\s*(?:de\s*)?(\d+)\s*gb\b/);
  const ramExplicit = ramBefore ? ramBefore[1] : (ramAfter ? ramAfter[1] : null);
  if (ramExplicit) {
    attributes.ram = `${ramExplicit}gb`;
  }

  // 2. Capacidad de almacenamiento (GB / TB), excluyendo explícitamente la porción que corresponde a RAM
  const normWithoutRam = norm
    .replace(/\b\d+\s*gb\s*(?:de\s*)?ram\b/g, ' ')
    .replace(/\bram\s*(?:de\s*)?\d+\s*gb\b/g, ' ');

  const allMemMatches = [...normWithoutRam.matchAll(/\b(\d+)\s*(gb|tb)\b/g)].map(m => ({
    raw: `${m[1]}${m[2]}`,
    gbValue: m[2] === 'tb' ? Number(m[1]) * 1024 : Number(m[1])
  }));

  if (allMemMatches.length > 0) {
    // Elegimos la mayor capacidad como almacenamiento (evita confundir RAM sin etiqueta con storage)
    allMemMatches.sort((a, b) => b.gbValue - a.gbValue);
    attributes.storage = allMemMatches[0].raw;
    // Si no había RAM explícita y hay un segundo valor típico de RAM menor al storage (<= 64GB y < storage)
    if (!attributes.ram && allMemMatches.length >= 2) {
      const candidateRam = allMemMatches[allMemMatches.length - 1];
      if (candidateRam.gbValue <= 64 && candidateRam.gbValue < allMemMatches[0].gbValue) {
        attributes.ram = candidateRam.raw;
      }
    }
  }

  // Volumen / Capacidad (Litros / Lts / L)
  const volMatch = norm.match(/(\d+)\s*(litros|litro|lts|lt|l)\b/);
  if (volMatch) attributes.volume = `${volMatch[1]}l`;

  // Pulgadas (pantallas / televisores)
  const inchMatch = norm.match(/(\d+)\s*(pulgadas|pulgada|pulg)\b/);
  if (inchMatch) attributes.inches = `${inchMatch[1]}`;

  // Capacidad / Peso en Kilos (Lavadoras / Secadoras / Línea Blanca)
  const weightMatch = norm.match(/(\d+)\s*(kilos|kilo|kg)\b/);
  if (weightMatch) attributes.weight = `${weightMatch[1]}kg`;

  // Potencia (Watts / W)
  const wattMatch = norm.match(/(\d+)\s*(watts|watt|w)\b/);
  if (wattMatch) attributes.watts = `${wattMatch[1]}w`;

  // Identificadores alfanuméricos de modelo (ej. VT40SPM, ERTS17G2HKS, S24, A16, etc.)
  // Excluimos explícitamente tokens de almacenamiento (como 512gb, 128gb, 1tb) y volumen (173l)
  const modelTokens = norm.split(' ').filter(token => {
    if (/^\d+(gb|tb|l|lt|lts|w|watts|pulg|pulgadas|kg|kilos|k)$/.test(token)) {
      return false;
    }
    // Al menos 3 caracteres, contiene dígitos y letras
    return token.length >= 3 && /[0-9]/.test(token) && /[a-z]/.test(token);
  });
  if (modelTokens.length > 0) {
    attributes.models = modelTokens;
  }

  return attributes;
}

// Tokens genéricos de contenedor o calificativos subjetivos que por sí solos NO identifican el producto
// (evita que "juego de sala pequeño" haga match con "Set de Juego Cocina", o "celulares mejor gama" con "Combo GAMA Recortadora")
const GENERIC_MODIFIER_TOKENS = new Set([
  'juego', 'juegos', 'set', 'sets', 'kit', 'kits', 'combo', 'combos', 'pack', 'paquete', 'paquetes',
  'gama', 'alta', 'media', 'baja', 'mejor', 'mejores', 'bueno', 'buena', 'buenos', 'buenas',
  'pequeno', 'pequena', 'pequenos', 'pequenas', 'chico', 'chica', 'grande', 'grandes', 'mediano', 'mediana',
  'economico', 'economica', 'barato', 'barata', 'baratos', 'baratas',
  'nuevo', 'nueva', 'nuevos', 'nuevas', 'otro', 'otra', 'otros', 'otras',
  'regalo', 'regalos', 'detalle', 'detalles', 'ideal', 'oferta', 'ofertas', 'promocion', 'descuento',
  'estilo', 'tipo', 'calidad', 'premium', 'original', 'super', 'basico', 'basica'
]);

// Grupos de sinónimos directos de categoría/producto para equivalencia léxica
const CATEGORY_SYNONYM_GROUPS = [
  ['celular', 'celulares', 'smartphone', 'smartphones', 'telefono', 'telefonos'],
  ['portatil', 'portatiles', 'laptop', 'laptops', 'notebook', 'notebooks'],
  ['nevera', 'neveras', 'refrigerador', 'refrigeradores', 'nevecon', 'nevecones'],
  ['audifono', 'audifonos', 'auricular', 'auriculares'],
  ['sofa', 'sofas', 'sala', 'salas']
];

const TOKEN_SYNONYM_MAP = new Map();
for (const group of CATEGORY_SYNONYM_GROUPS) {
  const groupSet = new Set(group);
  for (const term of group) {
    TOKEN_SYNONYM_MAP.set(term, groupSet);
  }
}

/**
 * Compara si dos tokens son equivalentes considerando plurales/singulares en español y sinónimos directos de producto.
 */
function areTokensEquivalent(t1 = '', t2 = '') {
  if (t1 === t2) return true;

  const synGroup = TOKEN_SYNONYM_MAP.get(t1);
  if (synGroup && synGroup.has(t2)) return true;

  if (Math.abs(t1.length - t2.length) > 2) return false;

  const s1 = t1.endsWith('s') ? t1.slice(0, -1) : t1;
  const s2 = t2.endsWith('s') ? t2.slice(0, -1) : t2;
  if (s1 === s2 || s1 === t2 || t1 === s2) return true;

  const es1 = t1.endsWith('es') ? t1.slice(0, -2) : t1;
  const es2 = t2.endsWith('es') ? t2.slice(0, -2) : t2;
  if (es1 === es2 || es1 === t2 || t1 === es2) return true;

  return false;
}

/**
 * Extrae la familia/nivel de procesador normalizado de un texto (Intel Core, Ryzen, Apple M, Celeron, etc.)
 * Unifica "Core Ultra 5" / "Core i5" / "Core 5" bajo el mismo nivel para tolerar títulos comerciales.
 */
function extractProcessor(text = '') {
  const norm = cleanString(text);
  if (!norm) return null;

  // Intel Core (Ultra 5, i5, 5 -> intel_core_5)
  const coreIntel = norm.match(/\b(?:intel\s+)?core\s+(?:ultra\s+)?i?([3579])\b/) || norm.match(/\bi([3579])\b/);
  if (coreIntel) return `intel_core_${coreIntel[1]}`;

  // AMD Ryzen 3/5/7/9
  const ryzen = norm.match(/\bryzen\s+([3579])\b/);
  if (ryzen) return `amd_ryzen_${ryzen[1]}`;

  // Apple Silicon M1/M2/M3/M4/M5 (+ pro/max/ultra)
  const appleM = norm.match(/\b(m[1-5])(?:\s+(pro|max|ultra))?\b/);
  if (appleM) return `apple_${appleM[1]}${appleM[2] ? `_${appleM[2]}` : ''}`;

  // Celeron / Pentium / Athlon
  const other = norm.match(/\b(celeron|pentium|athlon)\b/);
  if (other) return other[1];

  return null;
}

/**
 * Valida dinámicamente cada variante declarada en base.variantSpecs contra el candidato en 2 niveles:
 * - Nivel 1 (Estricto): color, storage, ram, pulgadas, procesador, capacidad física (kg/L/W) y edición (digital vs disco).
 * - Nivel 2 (Flexible): panel (OLED/AMOLED equivalentes), conectividad, Hz y specs secundarias (penalización suave, no descarte).
 */
function validateDynamicVariants(variantSpecs = {}, candNorm = '', candAttrs = {}, candColors = []) {
  if (!variantSpecs || typeof variantSpecs !== 'object') {
    return { valid: true, bonus: 0, penalty: 0, matchedReasons: [] };
  }

  let bonus = 0;
  let penalty = 0;
  const matchedReasons = [];

  // Edición principal (Estricto)
  const STRICT_EDITION_GROUPS = [
    ['digital', 'disco', 'fisica', 'lector']
  ];

  // Specs secundarias (Flexible: penaliza suave en vez de descartar)
  const SOFT_PANEL_FAMILIES = [
    { canonical: 'oled', terms: ['oled', 'amoled', 'poled'] },
    { canonical: 'qled', terms: ['qled', 'miniled', 'neo qled'] },
    { canonical: 'lcd', terms: ['ips', 'lcd', 'led', 'tn', 'va'] }
  ];
  const SOFT_CONNECTIVITY_GROUP = ['wifi', 'cellular', 'lte'];

  for (const [rawKey, rawVal] of Object.entries(variantSpecs)) {
    if (rawVal === undefined || rawVal === null || String(rawVal).trim() === '') continue;

    const key = cleanString(rawKey);
    const valStr = String(rawVal);
    const valNorm = cleanString(valStr);

    // 1. Color (Estricto)
    if (key.includes('color')) {
      const vColors = extractColors(valStr);
      if (vColors.length > 0 && candColors.length > 0) {
        if (!vColors.some(c => candColors.includes(c))) {
          return {
            valid: false,
            reason: `Descartado: variante [${rawKey}] no coincide (base=${vColors.join('/')} vs cand=${candColors.join('/')})`
          };
        }
        matchedReasons.push(`Variante [${rawKey}] confirmada: ${valStr}`);
      }
      continue;
    }

    // 2. Almacenamiento (Estricto)
    if (/(storage|almacenamiento|ssd|disco)/.test(key)) {
      const sMatch = valNorm.match(/(\d+)\s*(gb|tb)\b/);
      if (sMatch && candAttrs.storage) {
        const expected = `${sMatch[1]}${sMatch[2]}`;
        if (candAttrs.storage !== expected) {
          return {
            valid: false,
            reason: `Descartado: variante [${rawKey}] no coincide (base=${expected} vs cand=${candAttrs.storage})`
          };
        }
        matchedReasons.push(`Variante [${rawKey}] confirmada: ${expected}`);
      }
      continue;
    }

    // 3. RAM (Estricto)
    if (/\bram\b|memoria/.test(key)) {
      const rMatch = valNorm.match(/(\d+)\s*gb\b/);
      if (rMatch && candAttrs.ram) {
        const expected = `${rMatch[1]}gb`;
        if (candAttrs.ram !== expected) {
          return {
            valid: false,
            reason: `Descartado: variante [${rawKey}] no coincide (base=${expected} vs cand=${candAttrs.ram})`
          };
        }
        matchedReasons.push(`Variante [${rawKey}] confirmada: ${expected}`);
      }
      continue;
    }

    // 4. Pantalla / Pulgadas (Estricto en pulgadas; flexible en tipo de panel)
    if (/(pantalla|pulgada|tamano)/.test(key)) {
      const inchMatch = valNorm.match(/(\d+(?:\.\d+)?)\s*(?:pulgadas|pulgada|pulg)\b/) || valNorm.match(/^(\d+(?:\.\d+)?)$/);
      const candInch = candAttrs.inches || (candNorm.match(/(\d+(?:\.\d+)?)\s*(?:pulgadas|pulgada|pulg)\b/)?.[1]);
      if (inchMatch && candInch) {
        const expNum = Math.round(Number(inchMatch[1]));
        const candNum = Math.round(Number(candInch));
        if (expNum !== candNum) {
          return {
            valid: false,
            reason: `Descartado: variante [${rawKey}] no coincide (base=${inchMatch[1]}" vs cand=${candInch}")`
          };
        }
        bonus += 5;
        matchedReasons.push(`Variante [${rawKey}] confirmada: ${inchMatch[1]}"`);
      }

      // Validación flexible del panel (OLED ≈ AMOLED; discrepancia con LCD/IPS solo penaliza -15)
      const basePanel = SOFT_PANEL_FAMILIES.find(f => f.terms.some(t => new RegExp(`\\b${t}\\b`, 'i').test(valNorm)));
      const candPanel = SOFT_PANEL_FAMILIES.find(f => f.terms.some(t => new RegExp(`\\b${t}\\b`, 'i').test(candNorm)));
      if (basePanel && candPanel) {
        if (basePanel.canonical === candPanel.canonical) {
          bonus += 5;
        } else {
          penalty += 15;
          matchedReasons.push(`Panel distinto (flexible): base=${basePanel.canonical} vs cand=${candPanel.canonical} (-15 pts)`);
        }
      }
      continue;
    }

    // 5. Procesador / CPU / Chip (Estricto por serie/marca, flexible Ultra 5 ≈ Core 5)
    if (/(procesador|cpu|chip)/.test(key)) {
      const baseProc = extractProcessor(valStr);
      const candProc = extractProcessor(candNorm);
      if (baseProc && candProc) {
        if (baseProc !== candProc) {
          return {
            valid: false,
            reason: `Descartado: variante [${rawKey}] no coincide (base=${baseProc} vs cand=${candProc})`
          };
        }
        bonus += 10;
        matchedReasons.push(`Variante [${rawKey}] confirmada: ${valStr}`);
      }
      continue;
    }

    // 6. Capacidad física (Kilos / Litros / Watts -> Estricto) y Frecuencia (Hz -> Flexible)
    const unitMatch = valNorm.match(/(\d+)\s*(kilos|kilo|kg|litros|litro|lts|lt|l|watts|watt|w|hz)\b/);
    if (unitMatch) {
      const expVal = unitMatch[1];
      const rawUnit = unitMatch[2];
      const isSoftUnit = rawUnit === 'hz';
      const unitGroup = /^(kilos|kilo|kg)$/.test(rawUnit)
        ? '(kilos|kilo|kg)'
        : /^(litros|litro|lts|lt|l)$/.test(rawUnit)
        ? '(litros|litro|lts|lt|l)'
        : /^(watts|watt|w)$/.test(rawUnit)
        ? '(watts|watt|w)'
        : 'hz';
      const candUnitMatch = candNorm.match(new RegExp(`\\b(\\d+)\\s*${unitGroup}\\b`));
      if (candUnitMatch && candUnitMatch[1] !== expVal) {
        if (isSoftUnit) {
          penalty += 15;
          matchedReasons.push(`Frecuencia distinta (flexible): base=${expVal}hz vs cand=${candUnitMatch[1]}hz (-15 pts)`);
        } else {
          return {
            valid: false,
            reason: `Descartado: variante [${rawKey}] no coincide (base=${expVal}${rawUnit} vs cand=${candUnitMatch[1]}${candUnitMatch[2] || rawUnit})`
          };
        }
      } else if (candUnitMatch && candUnitMatch[1] === expVal) {
        bonus += 5;
        matchedReasons.push(`Variante [${rawKey}] confirmada: ${valStr}`);
      }
      continue;
    }

    // 7. Edición principal (Estricto: Digital vs Disco)
    for (const group of STRICT_EDITION_GROUPS) {
      const baseInGroup = group.filter(t => new RegExp(`\\b${t}\\b`, 'i').test(valNorm));
      const candInGroup = group.filter(t => new RegExp(`\\b${t}\\b`, 'i').test(candNorm));
      if (baseInGroup.length > 0 && candInGroup.length > 0 && !baseInGroup.some(t => candInGroup.includes(t))) {
        return {
          valid: false,
          reason: `Descartado: variante [${rawKey}] no coincide (base=${baseInGroup.join('/')} vs cand=${candInGroup.join('/')})`
        };
      }
    }

    // 8. Conectividad secundaria (Flexible: penaliza suave si difiere)
    const baseConn = SOFT_CONNECTIVITY_GROUP.filter(t => new RegExp(`\\b${t}\\b`, 'i').test(valNorm));
    const candConn = SOFT_CONNECTIVITY_GROUP.filter(t => new RegExp(`\\b${t}\\b`, 'i').test(candNorm));
    if (baseConn.length > 0 && candConn.length > 0 && !baseConn.some(t => candConn.includes(t))) {
      penalty += 15;
      matchedReasons.push(`Conectividad distinta (flexible): base=${baseConn.join('/')} vs cand=${candConn.join('/')} (-15 pts)`);
    }

    // 9. Tallas (Flexible: penaliza suave si difiere)
    if (key.includes('talla') || key.includes('size')) {
      const sizeMatch = valNorm.match(/\b(xs|s|m|l|xl|xxl|\d{2})\b/);
      if (sizeMatch) {
        const candSize = candNorm.match(/\btalla\s+(xs|s|m|l|xl|xxl|\d{2})\b/);
        if (candSize && candSize[1] !== sizeMatch[1]) {
          penalty += 15;
          matchedReasons.push(`Talla distinta (flexible): base=${sizeMatch[1]} vs cand=${candSize[1]} (-15 pts)`);
        } else if (candSize && candSize[1] === sizeMatch[1]) {
          bonus += 5;
          matchedReasons.push(`Variante [${rawKey}] confirmada: ${valStr}`);
        }
      }
    }
  }

  return { valid: true, bonus: Math.min(bonus, 15), penalty: Math.min(penalty, 30), matchedReasons };
}

/**
 * Calcula un score de 0 a 100 de compatibilidad entre el producto base y el candidato.
 * 
 * @param {Object} base - { name, price, brand, category }
 * @param {Object} candidate - { title/name, price, marketplace }
 * @returns {Object} { score: number, isMatch: boolean, reasons: string[] }
 */
function calculateHomologyScore(base = {}, candidate = {}, options = {}) {
  const baseName = base.name || '';
  const candName = candidate.title || candidate.name || '';
  const baseNorm = cleanString(baseName);
  const candNorm = cleanString(candName);

  const reasons = [];

  // 1. REGLA DE EXCLUSIÓN INMEDIATA: Accesorios relacionales ("Mouse para iPad A16", "Compatible con...")
  if (isRelationalAccessory(baseNorm, candNorm)) {
    return {
      score: 0,
      isMatch: false,
      reasons: ['Descartado: accesorio/complemento relacional ("para / compatible con") del producto buscado']
    };
  }

  // 1.01 REGLA DE EXCLUSIÓN INMEDIATA: Accesorios o Repuestos
  // Si el candidato tiene palabra de accesorio y el base NO la tiene en su nombre
  for (const acc of ACCESSORY_KEYWORDS) {
    const accRegex = new RegExp(`\\b${acc}\\b`, 'i');
    if (accRegex.test(candNorm) && !accRegex.test(baseNorm)) {
      // Excepción: "bateria" mencionada como especificación técnica del equipo (ej. "Batería 5000mAh")
      if (acc === 'bateria' && (/\bbateria\s+\d+/i.test(candNorm) || /\b\d+\s*mah\b/i.test(candNorm))) {
        continue;
      }
      // Excepción: periférico incluido como bundle del dispositivo principal (ej. "Tablet con Teclado y Lápiz")
      if (isPeripheralMentionedAsBundle(candNorm, acc)) {
        continue;
      }
      return {
        score: 0,
        isMatch: false,
        reasons: [`Descartado: contiene palabra de accesorio/repuesto ("${acc}")`]
      };
    }
  }

  // 1.05 REGLA DE EXCLUSIÓN: Productos reacondicionados o usados (si el base es nuevo)
  const REFURBISHED_KEYWORDS = ['reacondicionado', 'refurbished', 'usado', 'seminuevo', 'exhibicion', 'open box'];
  for (const refKw of REFURBISHED_KEYWORDS) {
    const refRegex = new RegExp(`\\b${refKw}\\b`, 'i');
    if (refRegex.test(candNorm) && !refRegex.test(baseNorm)) {
      return {
        score: 0,
        isMatch: false,
        reasons: [`Descartado: producto ${refKw} no coincide con producto nuevo`]
      };
    }
  }

  // 1.1 REGLA DE EXCLUSIÓN POR TIPO DE DISPOSITIVO CRUZADO
  // Familias incompatibles (si la base pertenece a una familia, el candidato no puede pertenecer a otra)
  const CROSS_DEVICE_FAMILIES = [
    { family: 'computadores', types: ['laptop', 'portatil', 'portátil', 'computador', 'computadores', 'macbook'] },
    { family: 'tablets', types: ['tablet', 'tablets', 'tab', 'ipad'] },
    { family: 'celulares', types: ['celular', 'celulares', 'smartphone', 'smartphones', 'telefono', 'teléfono', 'telefonos', 'teléfonos'] },
    { family: 'smartwatches', types: ['smartwatch', 'smartwatches', 'reloj inteligente'] },
    { family: 'audifonos', types: ['audifonos', 'audífonos', 'airpods', 'auriculares'] },
    { family: 'perifericos', types: ['mouse', 'raton', 'teclado', 'keyboard', 'webcam', 'mousepad', 'apple pencil', 'stylus'] },
    { family: 'televisores', types: ['televisor', 'televisores', 'smart tv'] },
    { family: 'consolas', types: ['consola', 'playstation', 'ps5', 'ps4', 'xbox', 'nintendo switch'] },
    { family: 'linea_blanca', types: ['nevera', 'neveras', 'refrigerador', 'refrigeradores', 'lavadora', 'lavadoras', 'secadora', 'secadoras'] },
    { family: 'cuidado_personal', types: ['recortadora', 'trimmer', 'afeitadora', 'depiladora', 'secador', 'plancha de cabello', 'cortadora de cabello', 'patillera', 'barbera'] },
    { family: 'muebles_hogar', types: ['sala', 'salas', 'sofa', 'sofas', 'comedor', 'colchon', 'colchones', 'poltrona', 'armario', 'closet', 'escritorio'] },
    { family: 'juguetes', types: ['juguete', 'juguetes', 'muneca', 'muneco', 'peluche', 'mini world', 'rompecabezas', 'playmobil', 'hot wheels', 'barbie', 'lego'] }
  ];

  const baseCatClean = cleanString(base.category || '');
  const combinedBase = `${baseNorm} ${baseCatClean}`;

  for (const group of CROSS_DEVICE_FAMILIES) {
    const isBaseInFamily = group.types.some(t => new RegExp(`\\b${t}\\b`, 'i').test(combinedBase));
    if (isBaseInFamily) {
      // Si la base es de una familia (ej: celular), no puede aparecer una palabra de otra familia distinta (ej: tablet)
      for (const otherGroup of CROSS_DEVICE_FAMILIES) {
        if (otherGroup.family !== group.family) {
          for (const forbiddenType of otherGroup.types) {
            const forbiddenRegex = new RegExp(`\\b${forbiddenType}\\b`, 'i');
            if (forbiddenRegex.test(candNorm) && !forbiddenRegex.test(baseNorm)) {
              if (otherGroup.family === 'perifericos' && isPeripheralMentionedAsBundle(candNorm, forbiddenType)) {
                continue;
              }
              return {
                score: 0,
                isMatch: false,
                reasons: [`Descartado: tipo de producto no coincide (${group.family} vs ${forbiddenType})`]
              };
            }
          }
        }
      }
    }
  }

  // 1.2 REGLA DE SUB-MODELO (ej. Pro vs Pro Max, Plus vs Mini, Ultra vs Base)
  const SUB_MODELS = ['pro max', 'pro', 'max', 'plus', 'mini', 'ultra', 'fe'];
  const baseSubModels = SUB_MODELS.filter(sm => new RegExp(`\\b${sm}\\b`, 'i').test(baseNorm));
  const candSubModels = SUB_MODELS.filter(sm => new RegExp(`\\b${sm}\\b`, 'i').test(candNorm));

  if (baseSubModels.length > 0) {
    const baseBestSub = baseSubModels[0]; // ej: "pro max"
    const candBestSub = candSubModels[0] || '';
    if (baseBestSub !== candBestSub) {
      return {
        score: 0,
        isMatch: false,
        reasons: [`Descartado: variante de modelo no coincide (base=${baseBestSub} vs cand=${candBestSub || 'estándar'})`]
      };
    }
  }

  // 1.3 REGLA DE GENERACIÓN DE SERIE (ej. S26 vs S25, A55 vs A54, iPhone 17 vs iPhone 16)
  const baseGenMatches = baseNorm.match(/\b([a-z])(\d{2})\b/g) || [];
  const candGenMatches = candNorm.match(/\b([a-z])(\d{2})\b/g) || [];
  for (const bg of baseGenMatches) {
    const prefix = bg[0];
    const samePrefixInCand = candGenMatches.filter(cg => cg[0] === prefix);
    if (samePrefixInCand.length > 0 && !samePrefixInCand.includes(bg)) {
      return {
        score: 0,
        isMatch: false,
        reasons: [`Descartado: generación de serie no coincide (base=${bg} vs cand=${samePrefixInCand.join(',')})`]
      };
    }
  }

  // 1.4 REGLA DE COLOR (si el producto base especifica color y el candidato también indica color, deben coincidir)
  const baseColorSource = base.color ? `${baseName} ${base.color}` : baseName;
  const baseColors = extractColors(baseColorSource);
  const candColors = extractColors(candName);

  if (baseColors.length > 0 && candColors.length > 0) {
    const colorMatches = baseColors.some(c => candColors.includes(c));
    if (!colorMatches) {
      return {
        score: 0,
        isMatch: false,
        reasons: [`Descartado: color no coincide (base=${baseColors.join('/')} vs cand=${candColors.join('/')})`]
      };
    }
  }

  // 2. REGLA DE EXCLUSIÓN POR PRECIO:
  // Si el precio del candidato es menor al 25% o mayor al 350% del producto base (cuando basePrice existe y es razonable > 10.000 COP)
  const basePrice = Number(base.price || base.currentPrice || base.originalPrice || 0);
  const candPrice = Number(candidate.price || candidate.currentPrice || 0);

  if (basePrice > 10000 && candPrice > 0) {
    const ratio = candPrice / basePrice;
    if (ratio < 0.25) {
      return {
        score: 10,
        isMatch: false,
        reasons: [`Descartado: precio anormalmente bajo (${candPrice} vs base ${basePrice})`]
      };
    }
    if (ratio > 3.5) {
      return {
        score: 15,
        isMatch: false,
        reasons: [`Descartado: precio anormalmente alto (${candPrice} vs base ${basePrice})`]
      };
    }
  }

  let score = 0;

  // 3. ATRIBUTOS NUMÉRICOS TÉCNICOS (Volumen, Almacenamiento, RAM, Pulgadas, Kilos)
  const baseAttrs = extractAttributes(baseName);
  const candAttrs = extractAttributes(candName);

  // Completar storage y ram del producto base desde specs explícitos si no estaban en el título
  if (!baseAttrs.storage && base.storage) {
    const sMatch = cleanString(base.storage).match(/(\d+)\s*(gb|tb)\b/);
    if (sMatch) baseAttrs.storage = `${sMatch[1]}${sMatch[2]}`;
  }
  if (!baseAttrs.ram && base.ram) {
    const rMatch = cleanString(base.ram).match(/(\d+)\s*gb\b/);
    if (rMatch) baseAttrs.ram = `${rMatch[1]}gb`;
  }

  // Almacenamiento (GB/TB) — Match estricto si ambos especifican almacenamiento
  if (baseAttrs.storage && candAttrs.storage) {
    if (baseAttrs.storage === candAttrs.storage) {
      score += 25;
      reasons.push(`Almacenamiento idéntico: ${baseAttrs.storage}`);
    } else {
      return {
        score: 0,
        isMatch: false,
        reasons: [`Descartado: almacenamiento no coincide (base=${baseAttrs.storage} vs cand=${candAttrs.storage})`]
      };
    }
  }

  // Memoria RAM (GB) — Match estricto si ambos especifican RAM
  if (baseAttrs.ram && candAttrs.ram) {
    if (baseAttrs.ram === candAttrs.ram) {
      score += 15;
      reasons.push(`RAM idéntica: ${baseAttrs.ram}`);
    } else {
      return {
        score: 0,
        isMatch: false,
        reasons: [`Descartado: memoria RAM no coincide (base=${baseAttrs.ram} vs cand=${candAttrs.ram})`]
      };
    }
  }

  // Capacidad de volumen (Litros) — Match estricto
  if (baseAttrs.volume && candAttrs.volume) {
    if (baseAttrs.volume === candAttrs.volume) {
      score += 25;
      reasons.push(`Volumen idéntico: ${baseAttrs.volume}`);
    } else {
      return {
        score: 0,
        isMatch: false,
        reasons: [`Descartado: volumen no coincide (base=${baseAttrs.volume} vs cand=${candAttrs.volume})`]
      };
    }
  }

  // Pulgadas — Match estricto
  if (baseAttrs.inches && candAttrs.inches) {
    if (baseAttrs.inches === candAttrs.inches) {
      score += 25;
      reasons.push(`Pulgadas idénticas: ${baseAttrs.inches}"`);
    } else {
      return {
        score: 0,
        isMatch: false,
        reasons: [`Descartado: pulgadas no coinciden (base=${baseAttrs.inches}" vs cand=${candAttrs.inches}")`]
      };
    }
  }

  // Capacidad de Carga / Kilos (Lavadoras / Secadoras) — Match estricto
  if (baseAttrs.weight && candAttrs.weight) {
    if (baseAttrs.weight === candAttrs.weight) {
      score += 25;
      reasons.push(`Capacidad idéntica: ${baseAttrs.weight}`);
    } else {
      return {
        score: 0,
        isMatch: false,
        reasons: [`Descartado: capacidad no coincide (base=${baseAttrs.weight} vs cand=${candAttrs.weight})`]
      };
    }
  }

  // 3.1 VALIDACIÓN ESTRICTA DE VARIANTES DINÁMICAS (variantSpecs: procesador, pantalla, color, edición, talla, etc.)
  if (base.variantSpecs && typeof base.variantSpecs === 'object' && Object.keys(base.variantSpecs).length > 0) {
    const dynCheck = validateDynamicVariants(base.variantSpecs, candNorm, candAttrs, candColors);
    if (!dynCheck.valid) {
      return {
        score: 0,
        isMatch: false,
        reasons: [dynCheck.reason]
      };
    }
    if (dynCheck.bonus > 0) {
      score += dynCheck.bonus;
    }
    if (dynCheck.penalty > 0) {
      score -= dynCheck.penalty;
    }
    if (dynCheck.matchedReasons.length > 0) {
      reasons.push(...dynCheck.matchedReasons);
    }
  }

  // Modelo alfanumérico coincidente (o contenido, ej. "bu8000" dentro de "un55bu8000", o serie numérica compartida ej. 8000)
  const baseModels = [...(baseAttrs.models || [])];
  if (base.model) {
    const cleanBaseModel = cleanString(base.model);
    if (cleanBaseModel && !baseModels.includes(cleanBaseModel)) {
      baseModels.push(cleanBaseModel);
    }
  }

  let modelMatchFound = false;
  if (baseModels.length > 0) {
    const candModels = [...(candAttrs.models || [])];
    modelMatchFound = baseModels.some(m => {
      // 1. Está presente literalmente en el título del candidato
      if (candNorm.includes(m)) return true;
      // 2. Coincide con algún token de modelo del candidato
      return candModels.some(cm => {
        if (cm === m || cm.includes(m) || m.includes(cm)) return true;
        const numM = m.match(/\d{3,}/);
        const numCm = cm.match(/\d{3,}/);
        return numM && numCm && numM[0] === numCm[0];
      });
    });

    if (modelMatchFound) {
      score += 35;
      reasons.push(`Modelo o serie coincidente: ${baseModels.join(', ')}`);
    }
  }

  // 4. MARCA
  let brandMatchFound = false;
  const candBrand = cleanString(candidate.brand || candidate.brandName || '');
  if (base.brand) {
    const brandClean = cleanString(base.brand);
    if (brandClean && (candNorm.includes(brandClean) || candBrand.includes(brandClean))) {
      brandMatchFound = true;
      score += 20;
      reasons.push(`Marca coincidente: ${base.brand}`);
    }
  }

  // 4.1 BONO POR COLOR COINCIDENTE
  if (baseColors.length > 0 && candColors.length > 0) {
    const matchedColors = baseColors.filter(c => candColors.includes(c));
    if (matchedColors.length > 0) {
      score += 15;
      reasons.push(`Color coincidente: ${matchedColors.join('/')}`);
    }
  }

  // 5. SIMILITUD DE TOKENS (Jaccard / Coincidencia de Palabras + Validación de Términos Principales)
  const stopWords = new Set(['de', 'la', 'el', 'en', 'para', 'con', 'y', 'los', 'las', 'un', 'una', 'frost', 'no', 'inferior', 'superior']);
  const baseTokens = baseNorm.split(' ').filter(t => t.length > 2 && !stopWords.has(t));
  const candTokens = new Set(candNorm.split(' ').filter(t => t.length > 2 && !stopWords.has(t)));
  const coreTokens = baseTokens.filter(t => !GENERIC_MODIFIER_TOKENS.has(t));

  let tokenMatchRatio = 0;
  let coreTokenMatchRatio = 0;
  if (baseTokens.length > 0) {
    let matchedTokens = 0;
    let matchedCoreTokens = 0;
    const candTokensArray = Array.from(candTokens);

    for (const token of baseTokens) {
      const found = candTokens.has(token) || candTokensArray.some(ct => areTokensEquivalent(token, ct));
      if (found) {
        matchedTokens++;
        if (!GENERIC_MODIFIER_TOKENS.has(token)) {
          matchedCoreTokens++;
        }
      }
    }

    // Si hay términos principales (no genéricos) y NINGUNO coincide (ni marca ni modelo),
    // descartamos para evitar falsos positivos por palabras genéricas ("juego", "gama", "combo", "set").
    if (coreTokens.length > 0 && matchedCoreTokens === 0 && !modelMatchFound && !brandMatchFound) {
      return {
        score: 0,
        isMatch: false,
        reasons: [`Descartado: no coincide ningún término principal del producto buscado (${coreTokens.join(', ')})`]
      };
    }

    tokenMatchRatio = matchedTokens / baseTokens.length;
    coreTokenMatchRatio = coreTokens.length > 0 ? matchedCoreTokens / coreTokens.length : tokenMatchRatio;
    const effectiveTokenRatio = coreTokens.length > 0 ? Math.max(tokenMatchRatio, coreTokenMatchRatio) : tokenMatchRatio;
    const tokenPoints = Math.round(effectiveTokenRatio * 35);
    score += tokenPoints;
    reasons.push(`Coincidencia léxica: ${Math.round(effectiveTokenRatio * 100)}% (+${tokenPoints} pts)`);
  }

  // 6. DETECCIÓN EN BÚSQUEDA ABIERTA (Live Search sin producto base en catálogo)
  // Cuando es una búsqueda directa del usuario (basePrice === 0 o sin marca base),
  // y todos los términos principales buscados están presentes en el título del candidato
  const isOpenSearch = (!basePrice || basePrice <= 0) && (!base.brand || base.brand.trim() === '');
  const openSearchTokenRatio = coreTokens.length > 0 ? coreTokenMatchRatio : tokenMatchRatio;
  if (isOpenSearch && openSearchTokenRatio >= 0.95 && baseTokens.length > 0) {
    // Si contiene el 100% de las palabras clave principales buscadas, se considera coincidencia directa
    score += 35;
    reasons.push('Búsqueda abierta: coincidencia total de términos principales (+35 pts)');
  }

  // Normalizar score entre 0 y 100
  const finalScore = Math.max(0, Math.min(100, score));
  // Umbral configurable por pipeline/nodo (default 65; 50 en búsqueda abierta con coincidencia total)
  const configuredThreshold = Number(options.threshold);
  const baseThreshold = Number.isFinite(configuredThreshold) && configuredThreshold > 0 ? configuredThreshold : 65;
  const openThreshold = Number.isFinite(Number(options.openSearchThreshold)) && Number(options.openSearchThreshold) > 0
    ? Number(options.openSearchThreshold)
    : 50;
  const threshold = (isOpenSearch && openSearchTokenRatio >= 0.95) ? openThreshold : baseThreshold;
  const isMatch = finalScore >= threshold; // Umbral de aceptación homóloga

  return {
    score: finalScore,
    isMatch,
    reasons
  };
}

module.exports = {
  calculateHomologyScore,
  extractAttributes,
  extractColors,
  extractProcessor,
  isRelationalAccessory,
  isPeripheralMentionedAsBundle,
  cleanString
};
