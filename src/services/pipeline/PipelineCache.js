// src/services/pipeline/PipelineCache.js
/**
 * Caché en memoria acotado con deduplicación in-flight para pipelines y Hunter.
 */

const HUNTER_CACHE_TTL_MS = Number(process.env.HUNTER_CACHE_TTL_MS || 15 * 60 * 1000);
const HUNTER_CACHE_MAX_ENTRIES = Number(process.env.HUNTER_CACHE_MAX_ENTRIES || 300);

const liveHunterProcessCache = new Map();
const liveHunterProcessInFlight = new Map();
const hunterResultCache = new Map();
const hunterResultInFlight = new Map();

function normalizeTextKey(val) {
  return String(val || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

function buildHunterCacheKey(inputData = {}, extra = {}) {
  const rawQuery = extra.searchTerms || inputData?.query || inputData?.name || inputData?.product_family_name || '';
  const rawMarkets = extra.targetMarkets || inputData?.marketplaces || ['exito', 'alkosto', 'mercadolibre'];
  const markets = (Array.isArray(rawMarkets) ? rawMarkets : String(rawMarkets).split(','))
    .map(m => String(m || '').trim().toLowerCase().replace(/[^a-z]/g, ''))
    .filter(Boolean)
    .sort();

  return JSON.stringify({
    q: normalizeTextKey(rawQuery),
    m: markets,
    d: Boolean(extra.isDiscoveryMode ?? inputData?.discoveryMode),
    l: Number(extra.limitPerMarket || 0),
    p: Number(inputData?.price || inputData?.currentPrice || 0) || 0,
    b: normalizeTextKey(inputData?.brand),
    c: normalizeTextKey(inputData?.category),
    mod: normalizeTextKey(inputData?.model || inputData?.modelName),
    cid: normalizeTextKey(extra.clientId)
  });
}

function getValidCache(map, key) {
  const entry = map.get(key);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    map.delete(key);
    return null;
  }
  return entry;
}

function setBoundedCache(map, key, payload, ttlMs = HUNTER_CACHE_TTL_MS) {
  const now = Date.now();
  if (map.size >= HUNTER_CACHE_MAX_ENTRIES) {
    for (const [k, v] of map.entries()) {
      if (v.expiresAt <= now) map.delete(k);
    }
    if (map.size >= HUNTER_CACHE_MAX_ENTRIES) {
      const oldestKey = map.keys().next().value;
      if (oldestKey !== undefined) map.delete(oldestKey);
    }
  }
  map.set(key, { ...payload, expiresAt: now + ttlMs });
}

module.exports = {
  HUNTER_CACHE_TTL_MS,
  HUNTER_CACHE_MAX_ENTRIES,
  liveHunterProcessCache,
  liveHunterProcessInFlight,
  hunterResultCache,
  hunterResultInFlight,
  normalizeTextKey,
  buildHunterCacheKey,
  getValidCache,
  setBoundedCache
};
