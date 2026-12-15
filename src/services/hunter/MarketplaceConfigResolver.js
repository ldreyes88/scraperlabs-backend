// src/services/hunter/MarketplaceConfigResolver.js
/**
 * Resuelve la configuración de marketplaces y sus conectores de búsqueda
 * directamente desde DomainConfigService (DynamoDB), con caché en memoria (5 min)
 * y fallback seguro para retrocompatibilidad.
 */
const DomainConfigService = require('../DomainConfigService');

const CACHE_TTL_MS = Number(process.env.MARKETPLACE_CONFIG_CACHE_TTL_MS || 5 * 60 * 1000);

const FALLBACK_CONFIGS = {
  alkosto: {
    domainId: 'alkosto.com',
    hunterKey: 'alkosto',
    hunterName: 'Alkosto',
    searchUrlTemplate: 'https://www.alkosto.com/search?text={{query}}',
    hunterConnector: {
      type: 'algolia',
      appId: 'QX5IPS1B1Q',
      apiKey: 'ODNiNzFhOTg5MWEyNWYxZGIyMmMyODFjYjNkMWU3NjVhNjUzYzgzZWUwMjkwODI3NmM4MDliNTY4OTEzODc5NCZmaWx0ZXJzPWF2YWlsYWJsZUJ1eUJ1dE5vdFZpc2libGVfYm9vbGVhbiUzQWZhbHNl',
      indexName: 'alkostoIndexAlgoliaPRD',
      host: 'https://www.alkosto.com'
    }
  },
  ktronix: {
    domainId: 'ktronix.com',
    hunterKey: 'ktronix',
    hunterName: 'Ktronix',
    searchUrlTemplate: 'https://www.ktronix.com/search?text={{query}}',
    hunterConnector: {
      type: 'algolia',
      appId: 'QX5IPS1B1Q',
      apiKey: 'ODNiNzFhOTg5MWEyNWYxZGIyMmMyODFjYjNkMWU3NjVhNjUzYzgzZWUwMjkwODI3NmM4MDliNTY4OTEzODc5NCZmaWx0ZXJzPWF2YWlsYWJsZUJ1eUJ1dE5vdFZpc2libGVfYm9vbGVhbiUzQWZhbHNl',
      indexName: 'ktronixIndexAlgoliaPRD',
      host: 'https://www.ktronix.com'
    }
  },
  alkomprar: {
    domainId: 'alkomprar.com',
    hunterKey: 'alkomprar',
    hunterName: 'Alkomprar',
    searchUrlTemplate: 'https://www.alkomprar.com/search?text={{query}}',
    hunterConnector: {
      type: 'algolia',
      appId: 'QX5IPS1B1Q',
      apiKey: 'ODNiNzFhOTg5MWEyNWYxZGIyMmMyODFjYjNkMWU3NjVhNjUzYzgzZWUwMjkwODI3NmM4MDliNTY4OTEzODc5NCZmaWx0ZXJzPWF2YWlsYWJsZUJ1eUJ1dE5vdFZpc2libGVfYm9vbGVhbiUzQWZhbHNl',
      indexName: 'alkomprarIndexAlgoliaPRD',
      host: 'https://www.alkomprar.com'
    }
  },
  exito: {
    domainId: 'exito.com',
    hunterKey: 'exito',
    hunterName: 'Éxito',
    searchUrlTemplate: 'https://www.exito.com/s?q={{query}}',
    hunterConnector: { type: 'vtex' }
  },
  jumbo: {
    domainId: 'jumbocolombia.com',
    hunterKey: 'jumbo',
    hunterName: 'Jumbo',
    searchUrlTemplate: 'https://www.jumbocolombia.com/{{query}}?_q={{query}}&map=ft',
    hunterConnector: { type: 'vtex' }
  },
  metro: {
    domainId: 'tiendasmetro.co',
    hunterKey: 'metro',
    hunterName: 'Metro',
    searchUrlTemplate: 'https://www.tiendasmetro.co/{{query}}?_q={{query}}&map=ft',
    hunterConnector: { type: 'vtex' }
  },
  olimpica: {
    domainId: 'olimpica.com',
    hunterKey: 'olimpica',
    hunterName: 'Olímpica',
    searchUrlTemplate: 'https://www.olimpica.com/{{query}}?_q={{query}}&map=ft',
    hunterConnector: { type: 'vtex' }
  },
  panamericana: {
    domainId: 'panamericana.com.co',
    hunterKey: 'panamericana',
    hunterName: 'Panamericana',
    searchUrlTemplate: 'https://www.panamericana.com.co/{{query}}?_q={{query}}&map=ft',
    hunterConnector: { type: 'vtex' }
  },
  homecenter: {
    domainId: 'homecenter.com.co',
    hunterKey: 'homecenter',
    hunterName: 'Homecenter',
    searchUrlTemplate: 'https://www.homecenter.com.co/homecenter-co/search/?Ntt={{query}}',
    hunterConnector: {
      type: 'homecenter',
      apiUrlTemplate: 'https://www.homecenter.com.co/s/search/v1/soco?q={{query}}&currentpage=1&priceGroup=10',
      productUrlPrefix: 'https://www.homecenter.com.co/homecenter-co/product/'
    }
  },
  mercadolibre: {
    domainId: 'mercadolibre.com.co',
    hunterKey: 'mercadolibre',
    hunterName: 'Mercado Libre',
    searchUrlTemplate: 'https://listado.mercadolibre.com.co/{{query}}',
    hunterConnector: { type: 'scraper' }
  },
  falabella: {
    domainId: 'falabella.com.co',
    hunterKey: 'falabella',
    hunterName: 'Falabella',
    searchUrlTemplate: 'https://www.falabella.com.co/falabella-co/search?Ntt={{query}}',
    hunterConnector: { type: 'scraper' }
  },
  maccenter: {
    domainId: 'mac-center.com',
    hunterKey: 'maccenter',
    hunterName: 'Mac Center',
    searchUrlTemplate: 'https://mac-center.com/search?q={{query}}',
    hunterConnector: { type: 'scraper' }
  },
  ishop: {
    domainId: 'co.tiendasishop.com',
    hunterKey: 'ishop',
    hunterName: 'iShop',
    searchUrlTemplate: 'https://co.tiendasishop.com/search?q={{query}}',
    hunterConnector: { type: 'scraper' }
  },
  claro: {
    domainId: 'tienda.claro.com.co',
    hunterKey: 'claro',
    hunterName: 'Tienda Claro',
    searchUrlTemplate: 'https://tienda.claro.com.co/claro/catalogo?q={{query}}',
    hunterConnector: { type: 'scraper' }
  }
};

let cachedMap = null;
let cacheExpiresAt = 0;

function normalizeKey(raw = '') {
  return String(raw || '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

function toRuntimeConfig(raw, source = 'dynamodb') {
  const connector = raw.hunterConnector || { type: 'scraper' };
  const template = raw.searchUrlTemplate || '';
  return {
    domainId: raw.domainId,
    hunterKey: normalizeKey(raw.hunterKey || raw.domainId?.split('.')[0] || ''),
    name: raw.hunterName || raw.name || raw.domainId,
    connector: connector.type || 'scraper',
    connectorConfig: connector,
    searchUrlTemplate: template,
    searchUrl: (q) => template ? template.replace(/\{\{query\}\}/g, encodeURIComponent(q)) : '',
    enabled: raw.enabled !== false,
    source
  };
}

async function loadMarketplaceMap(forceRefresh = false) {
  if (!forceRefresh && cachedMap && Date.now() < cacheExpiresAt) {
    return cachedMap;
  }

  const map = new Map();

  // 1. Sembrar fallback base (siempre sobrescrito por DynamoDB si existe)
  for (const cfg of Object.values(FALLBACK_CONFIGS)) {
    const rt = toRuntimeConfig(cfg, 'fallback');
    map.set(rt.hunterKey, rt);
    map.set(cfg.domainId.toLowerCase(), rt);
  }

  // 2. Cargar configuraciones reales desde DynamoDB (DomainConfigService)
  try {
    const domains = await DomainConfigService.getAllConfigs();
    for (const d of (domains || [])) {
      if (!d || !d.domainId) continue;
      if (!d.hunterConnector && !d.hunterKey && !d.searchUrlTemplate) continue;

      const rt = toRuntimeConfig(d, 'dynamodb');
      if (rt.hunterKey) map.set(rt.hunterKey, rt);
      map.set(d.domainId.toLowerCase(), rt);
    }
  } catch (err) {
    console.warn('[MarketplaceConfigResolver] Error leyendo DomainConfigService, usando fallback:', err.message);
  }

  cachedMap = map;
  cacheExpiresAt = Date.now() + CACHE_TTL_MS;
  return map;
}

async function resolveMarketplace(marketKey) {
  const map = await loadMarketplaceMap();
  const rawLower = String(marketKey || '').trim().toLowerCase();
  const normalized = normalizeKey(rawLower);
  const cfg = map.get(normalized) || map.get(rawLower) || null;
  if (cfg && cfg.enabled === false) {
    console.log(`[MarketplaceConfigResolver] Dominio deshabilitado en configuración: ${cfg.domainId}`);
    return null;
  }
  return cfg;
}

function invalidateCache() {
  cachedMap = null;
  cacheExpiresAt = 0;
}

module.exports = {
  FALLBACK_CONFIGS,
  loadMarketplaceMap,
  resolveMarketplace,
  invalidateCache
};
