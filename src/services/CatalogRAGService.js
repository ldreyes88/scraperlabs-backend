// src/services/CatalogRAGService.js
// Fuente única de verdad (Single Source of Truth) para el RAG de estructuración
// y nombrado de familias y productos de Oferty (usado por pipelines AI y /api/ai/enrich-product).

const axios = require('axios');
const BotKnowledgeRepository = require('../repositories/BotKnowledgeRepository');

const KNOWLEDGE_ID = 'oferty-catalog-architecture-guide';
const KNOWLEDGE_CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutos
let cachedKnowledgeRules = null;
let cachedKnowledgeAt = 0;

const DEFAULT_CATALOG_RULES = `# REGLAS OFICIALES DE NOMBRADO Y ESTRUCTURA DE CATÁLOGO (ESTÁNDAR OFERTY)

## 1. NOMBRADO DE FAMILIA ('family.familyName' y 'family.familyId')
- REGLA OBLIGATORIA DE MARCA: TODA familia DEBE iniciar con el nombre oficial de la marca: "{Marca} {Línea} {Modelo}".
  - Aplica a TODAS las marcas sin excepción, incluyendo Apple:
    * Celulares: "Samsung Galaxy S26 Ultra", "Samsung Galaxy S25 Ultra", "Xiaomi Poco X7 Pro", "Motorola Edge 60", "Apple iPhone 17 Pro Max".
    * Tablets: "Apple iPad Air M3", "Samsung Galaxy Tab S10 Ultra", "Lenovo Idea Tab 11".
    * Computadores: "Apple MacBook Pro 14 M5", "Apple MacBook Air 13 M4", "Lenovo ThinkPad X1 Carbon", "Acer Nitro V15".
    * Consolas: "Nintendo Switch 2", "Sony PlayStation 5 Slim".
    * Televisores: "Samsung Crystal UHD BU8000", "LG OLED C4".
    * Electrodomésticos: "LG WashTower WK25VS6", "Lavadora Secadora LG Carga Frontal 16 Kilos", "Nevera Electrolux Frost ERB163HB".
- PROHIBIDO incluir en 'familyName': capacidad de almacenamiento (256GB, 512GB, 1TB), RAM (8GB, 12GB), color (Blanco, Negro), ni palabras de relleno de tiendas ("Celular", "Smartphone", "5G" redundante, "Libre", "Nuevo", "Original", "Envío gratis").
- 'familyId': slug limpio en minúsculas con guiones derivado de 'familyName' (ej: "samsung-galaxy-s26-ultra", "apple-iphone-17-pro-max", "xiaomi-poco-x7-pro").

## 2. NOMBRADO DE PRODUCTOS VARIANTES ('product.name')
- Idioma: ESPAÑOL (Colombia) para colores y descriptores (ej: "Negro Titanio", "Gris Titanio", "Blanco", "Azul", "Verde", "Plata"). Evita colores en inglés como "Phantom Black" o "Titanium Gray" cuando exista equivalente natural en español.
- Unidades normalizadas SIEMPRE en MAYÚSCULAS consistentes: "GB", "TB", "kg", "BTU" (NUNCA "256Gb", "512gb" ni "1tb").
- Formato estricto por categoría:
  1) Celulares y Tablets:
     - Si la RAM es fija en toda la familia: "{familyName} {Storage} - {Color}"
       Ej: "Samsung Galaxy S26 Ultra 512GB - Blanco", "Apple iPhone 17 Pro Max 256GB - Negro Titanio".
     - Si la RAM varía entre variantes (está en 'variantFields'): "{familyName} {RAM}/{Storage} - {Color}"
       Ej: "Xiaomi Poco X7 Pro 12GB/512GB - Negro", "Xiaomi Poco X7 Pro 8GB/256GB - Verde".
  2) Computadores / Laptops:
     - "{familyName} {Chip/Procesador si varía} {RAM}/{Storage} - {Color}" (o "{familyName} {Storage} - {Color}" si RAM y procesador son fijos en la familia).
     - Ej: "Apple MacBook Pro 14 M5 16GB/512GB - Plata".
  3) Televisores:
     - "{familyName} {Pulgadas}\"" (ej: "Samsung Crystal UHD BU8000 55\"").
  4) Electrodomésticos:
     - "{familyName} {Capacidad si varía} - {Color}" (sin duplicar la capacidad si ya figura en 'familyName').
- Si el término de entrada menciona una variante específica (ej: "12+512GB Blanco"), ESA variante DEBE incluirse en el listado de productos y ubicarse como PRIMER elemento del array 'products'.

## 3. EXCLUSIÓN MUTUA ESTRICTA Y CAPITALIZACIÓN ('genericSpecs' vs 'variantFields' / 'variantSpecs')
- Todas las llaves de 'genericSpecs', 'variantFields', 'variantType', 'variantSpecs' y 'specs' DEBEN ir en MINÚSCULAS.
- **Capitalización obligatoria de valores**: NUNCA escribas los valores de características ni de variantes en TODO MAYÚSCULAS (ej: ❌ "NEGRO TITANIO", ❌ "GRIS"). Déjalos SIEMPRE capitalizados (ej: ✅ "Negro Titanio", ✅ "Gris", ✅ "Acero Inoxidable"), preservando únicamente siglas y unidades técnicas estándar ('GB', 'TB', '5G', '4K', 'OLED', 'USB-C', 'Wi-Fi', 'macOS', 'iOS').
- **variantFields (solo lo que CAMBIA entre SKUs)**: incluye ÚNICAMENTE atributos que realmente varían entre SKUs/precios dentro de la familia ('color', 'storage', 'ram', 'pulgadas', 'edicion', 'accesorio'). NUNCA pongas en 'variantFields' un atributo fijo idéntico en toda la familia (ej: procesador fijo o sistema operativo).
- **genericSpecs (características FIJAS de la familia)**: pobla SIEMPRE entre 4 y 7 especificaciones técnicas fijas reales de la familia en español ('procesador' si es fijo, 'pantalla', 'sistema_operativo', 'conectividad', 'bateria', 'camara'/'puertos'). PROHIBIDO dejarlo vacío o con solo 1 campo.
- **Exclusión mutua absoluta**: si una especificación está en 'variantFields', está PROHIBIDA en 'genericSpecs'.
- 'product.specs' DEBE ser la unión completa de 'family.genericSpecs' + 'product.variantSpecs'.

## 4. LISTADO OFICIAL DE CATEGORÍAS (Usar SOLO estos valores exactos)
1. Tecnologia (parentCategory: "Tecnologia"):
   - Subcategorías: "Celulares", "Computadores", "Tablets", "Consolas-y-Videojuegos", "Tecnologia-Accesorios"
2. Electrodomesticos (parentCategory: "Electrodomesticos"):
   - Subcategorías: "Televisores", "Neveras", "Lavadoras", "Aires-Acondicionados", "Pequenos-Electrodomesticos"
3. Moda (parentCategory: "Moda"):
   - Subcategorías: "Infantil", "Dama", "Caballero", "Calzado"`;

function slugifyText(value = '') {
  return String(value || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function normalizeUnits(text = '') {
  return String(text || '')
    .replace(/(\d+)\s*gb\b/gi, '$1GB')
    .replace(/(\d+)\s*tb\b/gi, '$1TB')
    .replace(/(\d+)\s*mb\b/gi, '$1MB')
    .replace(/\s+/g, ' ')
    .trim();
}

const TECH_UPPER_TOKENS = new Set([
  'GB', 'TB', 'MB', 'KB', 'RAM', 'SSD', 'HDD', 'NVME', 'CPU', 'GPU', 'NPU',
  '5G', '4G', 'LTE', 'NFC', 'GPS', 'USB', 'USB-C', 'HDMI', 'LAN', 'OLED',
  'AMOLED', 'QLED', 'PROLED', 'LED', 'LCD', 'IPS', 'UHD', 'FHD', 'QHD',
  'HDR', 'HDR10', '4K', '8K', 'BTU', 'IP68', 'IP67', 'IP54', 'TV', 'OS',
  'LG', 'HP', 'AMD', 'AI', 'XDR', 'AC', 'DC', 'RPM', 'FPS', 'W', 'V'
]);

const MIXED_BRAND_TOKENS = {
  macos: 'macOS',
  ios: 'iOS',
  ipados: 'iPadOS',
  iphone: 'iPhone',
  ipad: 'iPad',
  macbook: 'MacBook',
  imac: 'iMac',
  airpods: 'AirPods',
  'wi-fi': 'Wi-Fi',
  wifi: 'Wi-Fi',
  mah: 'mAh',
  hz: 'Hz',
  ghz: 'GHz',
  mhz: 'MHz',
  mp: 'MP',
  mpx: 'Mpx',
  kg: 'kg',
  cm: 'cm',
  mm: 'mm',
  gb: 'GB',
  tb: 'TB',
  btu: 'BTU',
  playstation: 'PlayStation',
  washtower: 'WashTower',
  ideapad: 'IdeaPad',
  thinkpad: 'ThinkPad',
  magsafe: 'MagSafe'
};

const LOWER_CONNECTORS = new Set([
  'de', 'del', 'la', 'las', 'el', 'los', 'en', 'con', 'sin', 'para', 'por', 'y', 'e', 'o', 'u', 'a', 'al', 'vía', 'via'
]);

function formatSpecValue(value) {
  if (typeof value !== 'string') return value;
  const trimmed = normalizeUnits(value);
  if (!trimmed) return trimmed;

  return trimmed
    .split(' ')
    .map((word, idx) => {
      const cleanLower = word.toLowerCase();
      const cleanUpper = word.toUpperCase();

      const numUnit = word.match(/^(\d+(?:[.,]\d+)?)(gb|tb|mb|mah|hz|ghz|mhz|mp|mpx|btu|kg|cm|mm|w|v)$/i);
      if (numUnit) {
        const unitNorm = MIXED_BRAND_TOKENS[numUnit[2].toLowerCase()] || numUnit[2].toUpperCase();
        return `${numUnit[1]}${unitNorm}`;
      }

      if (MIXED_BRAND_TOKENS[cleanLower]) return MIXED_BRAND_TOKENS[cleanLower];
      if (TECH_UPPER_TOKENS.has(cleanUpper)) return cleanUpper;
      if (idx > 0 && LOWER_CONNECTORS.has(cleanLower)) return cleanLower;

      const lettersOnly = word.replace(/[^a-zA-ZáéíóúñÁÉÍÓÚÑ]/g, '');
      const isAllUpper = lettersOnly.length >= 2 && lettersOnly === lettersOnly.toUpperCase();
      const isAllLower = lettersOnly.length >= 1 && lettersOnly === lettersOnly.toLowerCase();

      if (isAllUpper || isAllLower) {
        return cleanLower.charAt(0).toUpperCase() + cleanLower.slice(1);
      }
      if (idx === 0) {
        return word.charAt(0).toUpperCase() + word.slice(1);
      }
      return word;
    })
    .join(' ');
}

function normalizeObjectKeysLower(obj) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return {};
  const result = {};
  for (const [k, v] of Object.entries(obj)) {
    const cleanKey = String(k).toLowerCase().trim();
    if (!cleanKey) continue;
    result[cleanKey] = typeof v === 'string' ? formatSpecValue(v) : v;
  }
  return result;
}

class CatalogRAGService {
  static getDefaultRules() {
    return DEFAULT_CATALOG_RULES;
  }

  /**
   * Retorna las reglas canónicas oficiales desde ScraperLab-BotKnowledge (fuente única en BD)
   * con caché de 5 minutos y fallback a DEFAULT_CATALOG_RULES.
   */
  static async getKnowledgeRules() {
    if (cachedKnowledgeRules && Date.now() - cachedKnowledgeAt < KNOWLEDGE_CACHE_TTL_MS) {
      return cachedKnowledgeRules;
    }
    try {
      const doc = await BotKnowledgeRepository.getById(KNOWLEDGE_ID);
      if (doc) {
        const parts = [];
        if (doc.title) parts.push(`# ${doc.title}`);
        if (doc.summary) parts.push(String(doc.summary).trim());
        if (Array.isArray(doc.rules) && doc.rules.length > 0) {
          parts.push(doc.rules.map((r) => (typeof r === 'string' ? r : JSON.stringify(r))).join('\n'));
        } else if (typeof doc.rules === 'string' && doc.rules.trim()) {
          parts.push(doc.rules.trim());
        }
        const combined = parts.join('\n\n').trim();
        if (combined.length > 100) {
          cachedKnowledgeRules = combined;
          cachedKnowledgeAt = Date.now();
          return cachedKnowledgeRules;
        }
      }
    } catch (err) {
      console.warn('[CatalogRAGService] No se pudo leer BotKnowledge, usando DEFAULT_CATALOG_RULES:', err.message);
    }
    return DEFAULT_CATALOG_RULES;
  }

  /**
   * Consulta el catálogo real de Oferty (GET /api/internal/products/search)
   * para traer familias hermanas y productos de ejemplo en vivo.
   */
  static async fetchLiveCatalogContext({ query, brand = '', category = '' } = {}) {
    const baseUrl = process.env.OFERTY_INTERNAL_API_URL;
    const apiKey = process.env.OFERTY_INTERNAL_API_KEY;

    if (!baseUrl || !query) {
      return {
        ragPromptContext: '',
        matchedFamilies: [],
        referenceCatalog: [],
        results: []
      };
    }

    try {
      const params = new URLSearchParams({ q: String(query).trim() });
      if (brand) params.set('brand', String(brand).trim());
      if (category) params.set('category', String(category).trim());

      const url = `${baseUrl.replace(/\/$/, '')}/api/internal/products/search?${params.toString()}`;
      const headers = {};
      if (apiKey) headers['x-internal-api-key'] = apiKey;

      const resp = await axios.get(url, { headers, timeout: 15000 });
      const data = resp.data || {};
      return {
        ragPromptContext: data.ragPromptContext || '',
        matchedFamilies: data.matchedFamilies || [],
        referenceCatalog: data.referenceCatalog || [],
        results: data.results || []
      };
    } catch (err) {
      console.warn(`[CatalogRAGService] Error consultando RAG en vivo de Oferty:`, err.message);
      return {
        ragPromptContext: '',
        matchedFamilies: [],
        referenceCatalog: [],
        results: []
      };
    }
  }

  /**
   * Construye el contexto RAG completo (Reglas canónicas + Ejemplos en vivo del catálogo).
   * Permite inyectar `liveData` ya resuelto por un nodo del pipeline (rag_search) para evitar doble llamada HTTP.
   */
  static async buildFullRAGContext({ query = '', brand = '', category = '', liveData = null } = {}) {
    const [rulesText, liveCatalog] = await Promise.all([
      this.getKnowledgeRules(),
      liveData ? Promise.resolve(liveData) : this.fetchLiveCatalogContext({ query, brand, category })
    ]);

    const livePromptSection =
      liveCatalog?.ragPromptContext ||
      (Array.isArray(liveCatalog?.results) && liveCatalog.results.length > 0
        ? `=== EJEMPLOS REALES DEL CATÁLOGO OFERTY ===\n${JSON.stringify(liveCatalog.results, null, 2)}`
        : '=== EJEMPLOS REALES DEL CATÁLOGO OFERTY ===\n(No se encontraron familias previas coincidentes; aplica estrictamente las reglas oficiales de nombrado).');

    return {
      rulesText,
      livePromptSection,
      combinedContext: `${rulesText}\n\n${livePromptSection}`
    };
  }

  /**
   * Normalizador determinista de salida AI:
   * - Garantiza que family.familyName incluya la marca oficial al inicio (salvo que ya aparezca en el nombre).
   * - Regenera family.familyId consistente si el nombre cambió o faltaba.
   * - Normaliza unidades (GB, TB) y actualiza el prefijo de producto si la familia fue ajustada.
   * - Garantiza llaves en minúsculas y exclusión mutua entre genericSpecs y variantFields/variantSpecs.
   * Soporta tanto { family, products: [...] } (pipeline) como { family, product: {...} } (ai-enrich).
   */
  static enforceCatalogStandards(payload) {
    if (!payload || typeof payload !== 'object') return payload;

    const family = payload.family && typeof payload.family === 'object' ? { ...payload.family } : {};
    const brand = String(family.brand || payload.product?.brand || payload.products?.[0]?.brand || '').trim();
    const isValidBrand = brand && !['generica', 'genérica', 'n/a', 'na', 'sin marca', 'unknown'].includes(brand.toLowerCase());

    const originalFamilyName = normalizeUnits(family.familyName || '');
    let finalFamilyName = originalFamilyName;

    // Asegurar que la marca esté incluida en familyName (ej: "Galaxy S26 Ultra" -> "Samsung Galaxy S26 Ultra")
    if (isValidBrand && finalFamilyName) {
      const lowerFam = finalFamilyName.toLowerCase();
      const lowerBrand = brand.toLowerCase();
      if (!lowerFam.includes(lowerBrand)) {
        finalFamilyName = `${brand} ${finalFamilyName}`;
      }
    }

    if (finalFamilyName) {
      family.familyName = finalFamilyName;
      family.familyId = slugifyText(finalFamilyName);
    }

    if (isValidBrand && !family.brand) {
      family.brand = brand;
    }

    // Normalizar variantFields en minúsculas
    const variantFieldsSet = new Set(
      Array.isArray(family.variantFields)
        ? family.variantFields.map(f => String(f).toLowerCase().trim()).filter(Boolean)
        : []
    );

    const normalizeSingleProduct = (rawProd) => {
      if (!rawProd || typeof rawProd !== 'object') return rawProd;
      const prod = { ...rawProd };

      // Normalizar variantSpecs y variantType
      prod.variantSpecs = normalizeObjectKeysLower(prod.variantSpecs);
      const vtSet = new Set(
        Array.isArray(prod.variantType)
          ? prod.variantType.map(v => String(v).toLowerCase().trim()).filter(Boolean)
          : []
      );
      for (const key of Object.keys(prod.variantSpecs)) {
        vtSet.add(key);
        variantFieldsSet.add(key);
      }
      prod.variantType = Array.from(vtSet);

      // Normalizar nombre del producto: unidades + prefijo de marca/familia si se corrigió
      let prodName = normalizeUnits(prod.name || '');
      if (originalFamilyName && finalFamilyName && originalFamilyName !== finalFamilyName) {
        const lowerProd = prodName.toLowerCase();
        const lowerOrigFam = originalFamilyName.toLowerCase();
        const lowerFinalFam = finalFamilyName.toLowerCase();
        if (lowerProd.startsWith(lowerOrigFam) && !lowerProd.startsWith(lowerFinalFam)) {
          prodName = `${finalFamilyName}${prodName.slice(originalFamilyName.length)}`;
        } else if (isValidBrand && !lowerProd.includes(brand.toLowerCase())) {
          prodName = `${brand} ${prodName}`;
        }
      }
      prod.name = prodName;

      // Sincronizar marca, categoría y familia
      prod.brand = prod.brand || family.brand;
      prod.brandName = prod.brandName || prod.brand || family.brand;
      prod.category = prod.category || family.category;
      prod.parentCategory = prod.parentCategory || family.parentCategory;
      if (family.familyName) {
        prod.productFamilyName = family.familyName;
      }

      return prod;
    };

    let normalizedProducts = null;
    let normalizedProduct = null;

    if (Array.isArray(payload.products)) {
      normalizedProducts = payload.products.map(normalizeSingleProduct);
    }
    if (payload.product && typeof payload.product === 'object') {
      normalizedProduct = normalizeSingleProduct(payload.product);
    }

    // Exclusión mutua en genericSpecs
    const cleanGeneric = normalizeObjectKeysLower(family.genericSpecs);
    for (const vf of variantFieldsSet) {
      delete cleanGeneric[vf];
    }
    family.genericSpecs = cleanGeneric;
    family.variantFields = Array.from(variantFieldsSet);

    // Recomponer specs finales (genericSpecs + product.specs + variantSpecs)
    const finalizeSpecs = (prod) => {
      if (!prod || typeof prod !== 'object') return prod;
      const merged = {
        ...family.genericSpecs,
        ...normalizeObjectKeysLower(prod.specs),
        ...prod.variantSpecs
      };
      return { ...prod, specs: merged };
    };

    const output = { ...payload, family };
    if (normalizedProducts) {
      output.products = normalizedProducts.map(finalizeSpecs);
    }
    if (normalizedProduct) {
      output.product = finalizeSpecs(normalizedProduct);
    }

    return output;
  }
}

module.exports = CatalogRAGService;
