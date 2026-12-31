// src/services/hunter/HunterService.js
/**
 * Servicio especializado de Hunter IA:
 * - Resuelve conectores de tiendas dinámicamente desde DomainConfigService (DynamoDB)
 * - Búsqueda multi-marketplace en paralelo (VTEX, Algolia, Homecenter BFF, ScraperService)
 * - Evaluación de homología con HomologyMatcher
 * - Verificación por lotes de variantes propuestas por Gemini (gemini_first)
 */
const ScraperService = require('../ScraperService');
const { calculateHomologyScore } = require('../../utils/HomologyMatcher');
const { filterPriceOutliers } = require('../../utils/PriceOutlierFilter');
const { clusterHomologousOffers } = require('../../utils/ProductClusterMatcher');
const { searchVtexProducts } = require('../../utils/vtex');
const { resolveMarketplace } = require('./MarketplaceConfigResolver');
const {
  HUNTER_CACHE_TTL_MS,
  hunterResultCache,
  hunterResultInFlight,
  buildHunterCacheKey,
  getValidCache,
  setBoundedCache
} = require('../pipeline/PipelineCache');

const ELECTRO_KEYWORDS = [
  'televisor', 'televisores', 'tv', 'smart tv', 'nevera', 'neveras', 'refrigerador',
  'lavadora', 'lavadoras', 'secadora', 'microondas', 'freidora', 'aire acondicionado',
  'aspiradora', 'licuadora', 'cafetera', 'estufa', 'horno'
];

const TECH_KEYWORDS = [
  'celular', 'celulares', 'smartphone', 'telefono', 'iphone', 'samsung', 'xiaomi',
  'motorola', 'huawei', 'computador', 'computadores', 'laptop', 'portatil', 'portátil',
  'macbook', 'lenovo', 'asus', 'dell', 'hp', 'tablet', 'tablets', 'ipad', 'audifonos', 'audífonos',
  'airpods', 'auriculares', 'smartwatch', 'reloj inteligente', 'consola', 'playstation',
  'ps5', 'xbox', 'nintendo', 'switch', 'monitor', 'teclado', 'mouse', 'gamer',
  'microfono', 'micrófono', 'mic', 'parlante', 'altavoz', 'camara', 'cámara', 'drone', 'dji'
];

const MAX_REASONABLE_PRICE = 1_000_000_000; // 1.000 millones COP (descarta concatenaciones absurdas de dígitos)

function toSafeNumber(val, fallback = 0) {
  const n = Number(val);
  if (!Number.isFinite(n) || Math.abs(n) > MAX_REASONABLE_PRICE || !Number.isSafeInteger(Math.round(n))) {
    return fallback;
  }
  return n;
}

async function fetchVtexCandidates(marketCfg, searchTerms, query, limit) {
  try {
    const items = await searchVtexProducts(marketCfg.domainId, searchTerms, limit);
    if (!items.length) return [];
    return items.slice(0, limit).map((item, idx) => ({
      marketplace: marketCfg.name,
      marketplaceName: marketCfg.name,
      store: marketCfg.name,
      domainId: marketCfg.domainId,
      seller: item.seller || marketCfg.name,
      name: item.title || query,
      productName: item.title || query,
      title: item.title || query,
      brand: item.brand || '',
      currentPrice: item.currentPrice,
      originalPrice: item.originalPrice,
      discount: item.discount,
      pay_options: item.pay_options || {},
      url: item.url || marketCfg.searchUrl(searchTerms),
      image: item.image || null,
      position: idx + 1
    }));
  } catch (err) {
    console.warn(`[Hunter] Error en conector directo VTEX de ${marketCfg.name}:`, err.message);
    throw err;
  }
}

async function fetchAlgoliaCandidates(marketCfg, searchTerms, query, limit) {
  try {
    const { appId, apiKey, indexName, host } = marketCfg.connectorConfig || {};
    if (!appId || !apiKey || !indexName) {
      console.warn(`[Hunter] Configuración Algolia incompleta para ${marketCfg.domainId}`);
      throw new Error(`Configuración Algolia incompleta para ${marketCfg.domainId}`);
    }

    const algoliaUrl = `https://${appId}-dsn.algolia.net/1/indexes/${indexName}/query`;
    const res = await fetch(algoliaUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Algolia-Application-Id': appId,
        'X-Algolia-API-Key': apiKey
      },
      body: JSON.stringify({ query: searchTerms, hitsPerPage: limit })
    });

    if (!res.ok) {
      throw new Error(`Algolia HTTP ${res.status}`);
    }
    const data = await res.json();
    if (!Array.isArray(data.hits) || !data.hits.length) return [];

    const baseHost = host || `https://www.${marketCfg.domainId}`;
    return data.hits.slice(0, limit).map((hit, idx) => {
      const price = toSafeNumber(hit.lowestprice_double || hit.discountprice_double || hit.pricevalue_cop_double, 0);
      const origPrice = toSafeNumber(hit.baseprice_cop_string || hit.pricevalue_cop_double, price);
      const discount = toSafeNumber(
        hit.percentagediscount_string,
        origPrice > price && origPrice > 0 ? Math.round(((origPrice - price) / origPrice) * 100) : 0
      );
      const pUrl = hit.url_es_string ? `${baseHost}${hit.url_es_string}` : marketCfg.searchUrl(searchTerms);
      const pImg = hit['img-750wx750h_string'] || hit['img-310wx310h_string'] || hit['img-1400wx1400h_string'] || null;
      const pName = hit.name_text_es || query;
      const pBrand = hit.brand_string || (Array.isArray(hit.brand_string_mv) ? hit.brand_string_mv[0] : hit.marca_text) || '';

      return {
        marketplace: marketCfg.name,
        marketplaceName: marketCfg.name,
        store: marketCfg.name,
        domainId: marketCfg.domainId,
        name: pName,
        productName: pName,
        title: pName,
        brand: pBrand,
        currentPrice: price,
        originalPrice: origPrice,
        discount,
        url: pUrl,
        image: pImg,
        position: idx + 1
      };
    });
  } catch (err) {
    console.warn(`[Hunter] Error en conector directo Algolia de ${marketCfg.name}:`, err.message);
    throw err;
  }
}

async function fetchHomecenterCandidates(marketCfg, searchTerms, query, limit) {
  try {
    const {
      apiUrlTemplate = 'https://www.homecenter.com.co/s/search/v1/soco?q={{query}}&currentpage=1&priceGroup=10',
      productUrlPrefix = 'https://www.homecenter.com.co/homecenter-co/product/'
    } = marketCfg.connectorConfig || {};

    const hcUrl = apiUrlTemplate.replace(/\{\{query\}\}/g, encodeURIComponent(searchTerms));
    const res = await fetch(hcUrl, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
        Accept: 'application/json'
      }
    });
    if (!res.ok) {
      throw new Error(`Homecenter HTTP ${res.status}`);
    }
    const json = await res.json();
    const results = json?.data?.results || [];
    if (!Array.isArray(results) || !results.length) return [];

    return results.slice(0, limit).map((item, idx) => {
      const prices = Array.isArray(item.prices) ? item.prices : [];
      const internetObj = prices.find((p) => String(p.type).toUpperCase() === 'INTERNET') || prices[0];
      const normalObj = prices.find((p) => String(p.type).toUpperCase() === 'NORMAL') || internetObj;
      const cmrObj = prices.find((p) => String(p.type).toUpperCase() === 'CMR');

      const price = toSafeNumber(internetObj?.priceWithoutFormatting, 0);
      const origPrice = toSafeNumber(normalObj?.priceWithoutFormatting, price);
      const discount = origPrice > price && origPrice > 0 ? Math.round(((origPrice - price) / origPrice) * 100) : 0;
      const pName = item.displayName || query;
      const pUrl = item.productId
        ? `${productUrlPrefix}${item.productId}`
        : marketCfg.searchUrl(searchTerms);

      const pay_options = {};
      const cmrPrice = toSafeNumber(cmrObj?.priceWithoutFormatting, 0);
      if (cmrPrice > 0 && cmrPrice < price) {
        pay_options.cmr = {
          id: 'cmr',
          name: 'Tarjeta CMR',
          price: cmrPrice,
          currency: 'COP',
          discount_percentage: Math.round((1 - cmrPrice / price) * 100),
          badge: 'CMR'
        };
      }

      return {
        marketplace: marketCfg.name,
        marketplaceName: marketCfg.name,
        store: marketCfg.name,
        domainId: marketCfg.domainId,
        name: pName,
        productName: pName,
        title: pName,
        brand: item.brand || '',
        currentPrice: price,
        originalPrice: origPrice,
        discount,
        pay_options,
        url: pUrl,
        image: item.mediaUrls?.[0] || null,
        position: idx + 1
      };
    }).filter((c) => c.currentPrice > 0);
  } catch (err) {
    console.warn(`[Hunter] Error en conector directo de ${marketCfg.name}:`, err.message);
    throw err;
  }
}

async function fetchScraperCandidates(marketCfg, searchTerms, query, limit) {
  const searchUrl = marketCfg.searchUrl(searchTerms);
  if (!searchUrl) return [];
  console.log(`[Hunter] Buscando vía ScraperService en ${marketCfg.name}: ${searchUrl}`);
  try {
    const scrapeRes = await ScraperService.scrapeUrl(searchUrl, false, 'search', null, null, 'simple', { limit });
    if (!scrapeRes?.success || !Array.isArray(scrapeRes.data?.results) || !scrapeRes.data.results.length) {
      return [];
    }
    return scrapeRes.data.results.slice(0, limit).map((res, idx) => {
      const price = toSafeNumber(res.currentPrice || res.price, 0);
      const origPrice = toSafeNumber(res.originalPrice || res.price, price);
      const discount = toSafeNumber(
        res.discount,
        origPrice > price && origPrice > 0 ? Math.round(((origPrice - price) / origPrice) * 100) : 0
      );
      const pName = res.title || res.name || query;

      return {
        marketplace: marketCfg.name,
        marketplaceName: marketCfg.name,
        store: marketCfg.name,
        domainId: marketCfg.domainId,
        name: pName,
        productName: pName,
        title: pName,
        currentPrice: price,
        originalPrice: origPrice,
        discount,
        url: res.url || res.productUrl || searchUrl,
        image: res.image || res.imageUrl || null,
        position: idx + 1
      };
    });
  } catch (err) {
    console.warn(`[Hunter] Error buscando en ${marketCfg.name}:`, err.message);
    throw err;
  }
}

const CONNECTOR_FETCHERS = {
  vtex: fetchVtexCandidates,
  algolia: fetchAlgoliaCandidates,
  homecenter: fetchHomecenterCandidates,
  scraper: fetchScraperCandidates
};

function enrichSearchTerms(query, input = {}) {
  const specs = input.specs || {};
  const variantSpecs = input.variantSpecs || {};
  let searchTerms = query;

  const categoryNorm = String(input.category || '').toLowerCase();
  const isLargeScreenCategory = /(televisor|tv|monitor|proyector)/i.test(categoryNorm) || /(televisor|smart\s*tv|uhd|qled|oled|monitor)/i.test(query);
  const inchSpec = specs.tamano_pantalla || specs.pulgadas || (isLargeScreenCategory ? specs.pantalla : null) || input.tamano_pantalla;
  if (inchSpec && isLargeScreenCategory && !/\b\d+\s*(pulgadas|pulg|"|'|cm)\b/i.test(query)) {
    const inchStr = String(inchSpec);
    const explicitMatch = inchStr.match(/(\d+(?:\.\d+)?)\s*(?:pulgadas|pulg|"|')/i) || inchStr.match(/^\s*(\d+)\s*$/);
    const parsedInches = explicitMatch ? Math.round(Number(explicitMatch[1])) : 0;
    if (parsedInches >= 18) {
      searchTerms = `${query} ${parsedInches} Pulgadas`;
    }
  }

  const colorSpec = input.color || variantSpecs.color || specs.color || specs.Color || '';
  if (colorSpec && !new RegExp(`\\b${String(colorSpec).trim().split(/\s+/)[0]}\\b`, 'i').test(searchTerms)) {
    searchTerms = `${searchTerms} ${String(colorSpec).trim()}`;
  }

  return { searchTerms, colorSpec, specs, variantSpecs };
}

function classifyDeterministic(query, marketplacesFound) {
  const normalizedText = `${query} ${marketplacesFound.map(m => m.name).join(' ')}`
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');

  const isElectro = ELECTRO_KEYWORDS.some(kw => normalizedText.includes(kw));
  const isTech = TECH_KEYWORDS.some(kw => normalizedText.includes(kw));
  const category = isElectro ? 'Electrodomésticos' : (isTech ? 'Tecnología' : 'Otros');
  const topMarketName = marketplacesFound.length > 0 ? marketplacesFound[0].name : query;

  return {
    isTechOrElectro: isElectro || isTech,
    category,
    name: topMarketName || query,
    brand: 'Genérica',
    giftRecommendation: null
  };
}

class HunterService {
  async runHunterSearch(node, state) {
    const query = state.input?.query || state.input?.name || state.input?.product_family_name || '';
    const isDiscoveryMode = node.config?.mode === 'discovery' || Boolean(state.input?.discoveryMode);
    const isLiveClusterMode = !isDiscoveryMode && (
      node.config?.clusterMode === true ||
      (state.input?.mode === 'live_realtime' && !state.input?.productId && state.input?.action !== 'update_existing')
    );
    const limitPerMarket = Number(node.config?.limitPerMarket || (isDiscoveryMode || isLiveClusterMode ? 6 : 3));
    const rawMarkets = state.input?.marketplaces || node.config?.marketplaces || ['exito', 'alkosto', 'mercadolibre'];

    const targetMarkets = Array.isArray(rawMarkets)
      ? rawMarkets
      : String(rawMarkets).split(',').map(m => m.trim().toLowerCase());

    const { searchTerms, colorSpec, specs, variantSpecs } = enrichSearchTerms(query, state.input);
    const hasVariants = Boolean(colorSpec) || Object.keys(variantSpecs).length > 0;
    const effectiveLimit = (hasVariants || isLiveClusterMode) ? Math.max(limitPerMarket, 6) : limitPerMarket;

    console.log(`[Hunter] Iniciando búsqueda multi-sitio en paralelo para: "${searchTerms}" (Original: "${query}")`, targetMarkets);

    const nodeCacheCfg = node.config?.cache || {};
    const nodeCacheTtlMs = Number(nodeCacheCfg.ttlMs || HUNTER_CACHE_TTL_MS);
    const shouldCacheHunter =
      nodeCacheCfg.enabled !== false &&
      !state.input?.bypassCache &&
      !state.input?.forceRefresh &&
      nodeCacheTtlMs > 0;

    const hunterCacheKey = shouldCacheHunter
      ? buildHunterCacheKey(state.input, {
          searchTerms,
          targetMarkets,
          isDiscoveryMode,
          limitPerMarket
        })
      : null;

    if (hunterCacheKey) {
      const cachedHunter = getValidCache(hunterResultCache, hunterCacheKey);
      if (cachedHunter?.data) {
        console.log(`[Hunter] ⚡ Cache HIT para "${searchTerms}" (${targetMarkets.join(', ')})`);
        const cloned = { ...cachedHunter.data, fromCache: true };
        if (Array.isArray(cachedHunter.storeDetails) && cachedHunter.storeDetails.length > 0) {
          state._lastNodeDetails = {
            ...(state._lastNodeDetails || {}),
            [node.id]: cachedHunter.storeDetails.map(sd => ({ ...sd, fromCache: true, responseTime: 0 }))
          };
        }
        state.output = cloned;
        return cloned;
      }

      const inFlightHunter = hunterResultInFlight.get(hunterCacheKey);
      if (inFlightHunter) {
        console.log(`[Hunter] ⏳ Dedup in-flight para "${searchTerms}" (${targetMarkets.join(', ')})`);
        const sharedBundle = await inFlightHunter;
        const sharedData = sharedBundle?.data || sharedBundle;
        const cloned = { ...sharedData, fromCache: true };
        if (Array.isArray(sharedBundle?.storeDetails) && sharedBundle.storeDetails.length > 0) {
          state._lastNodeDetails = {
            ...(state._lastNodeDetails || {}),
            [node.id]: sharedBundle.storeDetails.map(sd => ({ ...sd, fromCache: true }))
          };
        }
        state.output = cloned;
        return cloned;
      }
    }

    const executeHunterWork = async () => {
      const baseProductInfo = {
        name: searchTerms,
        price: toSafeNumber(state.input?.price || state.input?.currentPrice || 0),
        brand: state.input?.brand || '',
        category: state.input?.category || '',
        model: state.input?.model || state.input?.modelName || '',
        color: colorSpec || '',
        ram: state.input?.ram || variantSpecs.ram || specs.ram || specs.memoria_ram || specs.RAM || '',
        storage: state.input?.storage || variantSpecs.storage || specs.storage || specs.almacenamiento || specs.capacidad || '',
        variantSpecs,
        variantType: Array.isArray(state.input?.variantType) ? state.input.variantType : []
      };

      const storeDetails = [];

      const promises = targetMarkets.map(async (marketKey) => {
        const marketStart = Date.now();
        const marketCfg = await resolveMarketplace(marketKey);
        if (!marketCfg) {
          storeDetails.push({
            storeKey: marketKey,
            domainId: marketKey,
            marketplace: marketKey,
            connector: 'unknown',
            url: null,
            query: searchTerms,
            success: false,
            responseTime: Date.now() - marketStart,
            candidatesCount: 0,
            matchedCount: 0,
            minPrice: null,
            topTitle: null,
            error: 'Marketplace no configurado'
          });
          return null;
        }

        const key = marketCfg.hunterKey;
        const connectorType = marketCfg.connector || 'scraper';
        const fetcher = CONNECTOR_FETCHERS[connectorType] || fetchScraperCandidates;
        const limitForStore = (connectorType === 'vtex' || connectorType === 'algolia') ? effectiveLimit : limitPerMarket;
        const searchUrl = typeof marketCfg.searchUrl === 'function' ? marketCfg.searchUrl(searchTerms) : null;

        console.log(`[Hunter] Ejecutando búsqueda live para ${key} [${connectorType}/${marketCfg.source}] con término "${searchTerms}"...`);
        let candidates = [];
        let fetchError = null;
        try {
          candidates = await fetcher(marketCfg, searchTerms, query, limitForStore);
        } catch (err) {
          fetchError = err?.message || 'Error consultando marketplace';
          candidates = [];
        }

        const recordStoreDetail = (matchedList) => {
          const validPrices = (matchedList || [])
            .map(m => Number(m.currentPrice || 0))
            .filter(p => Number.isFinite(p) && p > 0);
          const minPrice = validPrices.length > 0 ? Math.min(...validPrices) : null;
          storeDetails.push({
            storeKey: key,
            domainId: marketCfg.domainId,
            marketplace: marketCfg.name,
            connector: connectorType,
            url: searchUrl,
            query: searchTerms,
            success: !fetchError,
            responseTime: Date.now() - marketStart,
            candidatesCount: candidates.length,
            matchedCount: Array.isArray(matchedList) ? matchedList.length : 0,
            minPrice,
            topTitle: (matchedList && matchedList[0]?.name) || candidates[0]?.name || null,
            ...(fetchError ? { error: fetchError } : {})
          });
        };

        if (!candidates.length) {
          recordStoreDetail([]);
          return null;
        }

        if (isDiscoveryMode) {
          // En modo discovery (hunter_first / live commerce), aplicamos el filtro central de HomologyMatcher
          // con un umbral mínimo real para descartar accesorios, dispositivos cruzados y falsos positivos
          // por palabras genéricas ("juego", "gama", "combo"), ordenando por mayor relevancia.
          const discoveryThreshold = Number(node.config?.homology?.discoveryThreshold) > 0
            ? Number(node.config.homology.discoveryThreshold)
            : 25;
          const validItems = candidates
            .map(c => {
              if (Number(c.currentPrice) <= 0) return null;
              const check = calculateHomologyScore(baseProductInfo, c, {
                threshold: discoveryThreshold,
                openSearchThreshold: discoveryThreshold
              });
              if (!check.isMatch) {
                console.log(`[Hunter/Discovery] 🚫 Descartado en ${key}: "${c.name}" (score=${check.score}, ${check.reasons[0]})`);
                return null;
              }
              return {
                ...c,
                success: true,
                storeKey: key,
                scrapedTitle: c.name,
                homologyScore: check.score,
                homologyReasons: check.reasons
              };
            })
            .filter(Boolean)
            .sort((a, b) => {
              const diff = (b.homologyScore || 0) - (a.homologyScore || 0);
              return diff !== 0 ? diff : (a.position || 999) - (b.position || 999);
            });
          recordStoreDetail(validItems);
          return validItems.length > 0 ? validItems : null;
        }

        if (isLiveClusterMode) {
          // En Search Live abierto, devolvemos todos los candidatos con precio válido de la tienda
          // para que ProductClusterMatcher los filtre y agrupe en productos similares limpios.
          const validItems = candidates
            .filter(c => Number(c.currentPrice) > 0)
            .map(c => ({ ...c, success: true, storeKey: key, scrapedTitle: c.name }));
          recordStoreDetail(validItems);
          return validItems.length > 0 ? validItems : null;
        }

        let bestCandidate = null;
        let highestScore = -1;

        const homologyOptions = node.config?.homology || {};
        for (const cand of candidates) {
          const homology = calculateHomologyScore(baseProductInfo, cand, homologyOptions);
          cand.homologyScore = homology.score;
          cand.isMatch = homology.isMatch;
          cand.homologyReasons = homology.reasons;

          if (homology.isMatch && homology.score > highestScore) {
            highestScore = homology.score;
            bestCandidate = cand;
          }
        }

        if (!bestCandidate) {
          console.log(`[Hunter] ⚠️ No se encontró producto homólogo válido en ${key} (Candidatos evaluados: ${candidates.length})`);
          recordStoreDetail([]);
          return null;
        }

        console.log(`[Hunter] ✅ Homólogo encontrado en ${key}: "${bestCandidate.name}" con score ${bestCandidate.homologyScore}%`);
        bestCandidate.success = true;
        bestCandidate.storeKey = key;
        bestCandidate.scrapedTitle = bestCandidate.name;
        recordStoreDetail([bestCandidate]);
        return bestCandidate;
      });

      const settled = await Promise.all(promises);
      const rawMarketplacesFound = (isDiscoveryMode || isLiveClusterMode)
        ? settled.filter(Boolean).flat()
        : settled.filter(Boolean);

      // Control estadístico y clustering de ofertas
      let marketplacesFound = rawMarketplacesFound;
      let productGroups = [];
      let discardedOutliers = [];
      let priceConsensus = null;
      let clusterStats = null;

      if (isLiveClusterMode && rawMarketplacesFound.length > 0) {
        const homologyOptions = node.config?.homology || {};
        const outlierCfg = node.config?.priceOutlier || {};
        const clustered = clusterHomologousOffers(rawMarketplacesFound, {
          queryBase: baseProductInfo,
          queryThreshold: homologyOptions.threshold || 60,
          openSearchThreshold: homologyOptions.openSearchThreshold || 50,
          clusterThreshold: homologyOptions.clusterThreshold || 65,
          maxGroups: Number(node.config?.maxGroups || 6),
          priceOutlier: outlierCfg
        });

        productGroups = clustered.groups;
        marketplacesFound = productGroups[0]?.offers || [];
        discardedOutliers = clustered.discarded;
        priceConsensus = productGroups[0]?.priceConsensus || null;
        clusterStats = clustered.stats;

        console.log(
          `[Hunter/Cluster] 🎯 "${searchTerms}": ${productGroups.length} producto(s) similares agrupados ` +
          `(${clustered.stats.eligibleCount} elegibles, ${clustered.stats.discardedCount} descartados)`
        );
      } else if (!isDiscoveryMode && rawMarketplacesFound.length > 0) {
        const outlierCfg = node.config?.priceOutlier || {};
        const filtered = filterPriceOutliers(rawMarketplacesFound, {
          ...outlierCfg,
          referencePrice: baseProductInfo.price
        });
        marketplacesFound = filtered.valid;
        discardedOutliers = filtered.discarded;
        priceConsensus = filtered.stats;

        if (discardedOutliers.length > 0) {
          for (const out of discardedOutliers) {
            console.warn(
              `[Hunter] 🚫 Outlier de precio descartado en ${out.marketplace || out.store}: ` +
              `$${Number(out.currentPrice || 0).toLocaleString('es-CO')} (${out.outlierReason})`
            );
          }
        }
      }

      const discoveryItems = marketplacesFound.map(m => ({
        marketplace: m.marketplace || m.store,
        title: m.name || m.title,
        brand: m.brand || '',
        currentPrice: m.currentPrice,
        originalPrice: m.originalPrice,
        discount: m.discount || 0,
        url: m.url,
        image: m.image || null
      }));

      const discoverySummary = discoveryItems.length > 0
        ? discoveryItems.slice(0, 20).map((it, idx) => {
            const safeTitle = String(it.title || '').replace(/"/g, "'").replace(/\s+/g, ' ').trim();
            return `${idx + 1}. [${it.marketplace}] ${safeTitle} | Precio: $${Number(it.currentPrice || 0).toLocaleString('es-CO')} COP | URL: ${it.url}`;
          }).join('\n')
        : 'No se encontraron ofertas activas en los marketplaces consultados de Colombia.';

      const classification = classifyDeterministic(query, marketplacesFound);

      const data = {
        success: true,
        foundCount: marketplacesFound.length,
        query,
        name: classification.name || query,
        brand: classification.brand || 'Genérica',
        category: classification.category || 'Tecnología',
        isTechOrElectro: Boolean(classification.isTechOrElectro),
        giftRecommendation: null,
        marketplacesFound,
        totalMarketsFound: marketplacesFound.length,
        ...(productGroups.length > 0 ? { productGroups } : {}),
        ...(clusterStats ? { clusterStats } : {}),
        ...(discardedOutliers.length > 0 ? { discardedOutliers } : {}),
        ...(priceConsensus ? { priceConsensus } : {}),
        discoveryItems,
        discoverySummary
      };

      return { data, storeDetails };
    };

    if (!hunterCacheKey) {
      const { data: outputResult, storeDetails } = await executeHunterWork();
      state._lastNodeDetails = { ...(state._lastNodeDetails || {}), [node.id]: storeDetails };
      state.output = outputResult;
      return outputResult;
    }

    const workPromise = executeHunterWork();
    hunterResultInFlight.set(hunterCacheKey, workPromise);
    try {
      const { data: outputResult, storeDetails } = await workPromise;
      setBoundedCache(hunterResultCache, hunterCacheKey, { data: outputResult, storeDetails }, nodeCacheTtlMs);
      state._lastNodeDetails = { ...(state._lastNodeDetails || {}), [node.id]: storeDetails };
      state.output = outputResult;
      return outputResult;
    } finally {
      hunterResultInFlight.delete(hunterCacheKey);
    }
  }

  async verifyVariants(node, state) {
    const sourceNodeId = node.config?.sourceNodeId || 'gemini_cataloger';
    const catalogData = state.nodes?.[sourceNodeId] || state.output || {};
    const family = catalogData.family || null;
    const proposedProducts = Array.isArray(catalogData.products) ? catalogData.products : [];
    const targetMarkets = node.config?.marketplaces || state.input?.marketplaces || [
      'alkosto', 'exito', 'mercadolibre', 'falabella', 'ktronix', 'homecenter'
    ];

    console.log(`[HunterVerify] Validando ${proposedProducts.length} variantes propuestas por Gemini en Colombia...`);

    const verifiedProducts = [];
    const discardedProducts = [];

    const BATCH_SIZE = Number(node.config?.batchSize || 3);
    for (let i = 0; i < proposedProducts.length; i += BATCH_SIZE) {
      const batch = proposedProducts.slice(i, i + BATCH_SIZE);
      const batchResults = await Promise.all(batch.map(async (prod) => {
        const subState = {
          input: {
            query: prod.name,
            name: prod.name,
            brand: prod.brand || family?.brand || '',
            category: prod.category || family?.category || '',
            model: prod.model || '',
            specs: prod.specs || {},
            variantSpecs: prod.variantSpecs || {},
            variantType: Array.isArray(prod.variantType) ? prod.variantType : [],
            marketplaces: targetMarkets
          },
          nodes: {}
        };

        try {
          const hunterRes = await this.runHunterSearch(
            { id: `${node.id}_check`, type: 'HUNTER_SCRAPING', config: { marketplaces: targetMarkets, limitPerMarket: 3 } },
            subState
          );
          const offers = (hunterRes?.marketplacesFound || []).map(o => ({
            marketplace: o.marketplace || o.store,
            title: o.name || o.title,
            currentPrice: o.currentPrice,
            originalPrice: o.originalPrice,
            discount: o.discount || 0,
            url: o.url,
            image: o.image || null,
            homologyScore: o.homologyScore || 0
          }));

          const firstImg = offers.find(o => o.image)?.image || null;
          return {
            product: {
              ...prod,
              image: prod.image || firstImg || undefined,
              availableInColombia: offers.length > 0,
              verifiedOffersCount: offers.length,
              verifiedOffers: offers
            },
            hasOffers: offers.length > 0
          };
        } catch (err) {
          console.warn(`[HunterVerify] Error verificando variante "${prod.name}":`, err.message);
          return {
            product: {
              ...prod,
              availableInColombia: false,
              verifiedOffersCount: 0,
              verifiedOffers: []
            },
            hasOffers: false
          };
        }
      }));

      for (const r of batchResults) {
        if (r.hasOffers) {
          verifiedProducts.push(r.product);
        } else {
          discardedProducts.push(r.product);
        }
      }
    }

    const result = {
      success: true,
      strategy: 'gemini_first',
      family,
      products: verifiedProducts,
      discardedProducts,
      stats: {
        proposedCount: proposedProducts.length,
        verifiedCount: verifiedProducts.length,
        discardedCount: discardedProducts.length
      }
    };

    state.output = result;
    return result;
  }
}

module.exports = new HunterService();
