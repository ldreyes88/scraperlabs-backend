// scraperlab-backend/src/utils/vtex.js

/**
 * Helpers reutilizables para tiendas VTEX / FastStore en Colombia:
 * - exito.com, jumbocolombia.com (tiendasjumbo.co), tiendasmetro.co, olimpica.com, panamericana.com.co
 * - Selección de vendedor alineada con la tienda (prioriza vendedor propio sellerId="1" con stock)
 * - Extracción de opciones de pago (pay_options) desde PromotionTeasers / teasers
 * - Fast-path directo al Catalog API de VTEX (evita Cloudflare y Chromium en AWS Lambda)
 */

const VTEX_STORES = {
  'exito.com': {
    domainId: 'exito.com',
    name: 'Éxito',
    apiBases: [
      'https://exitocol.vtexcommercestable.com.br',
      'https://www.exito.com/io',
      'https://www.exito.com'
    ],
    publicHost: 'https://www.exito.com',
    preferFirstParty: true
  },
  'jumbocolombia.com': {
    domainId: 'jumbocolombia.com',
    name: 'Jumbo',
    apiBases: [
      'https://www.jumbocolombia.com',
      'https://jumbocolombiaio.vtexcommercestable.com.br'
    ],
    publicHost: 'https://www.jumbocolombia.com',
    preferFirstParty: true
  },
  'tiendasjumbo.co': {
    domainId: 'jumbocolombia.com',
    name: 'Jumbo',
    apiBases: [
      'https://www.jumbocolombia.com',
      'https://jumbocolombiaio.vtexcommercestable.com.br'
    ],
    publicHost: 'https://www.jumbocolombia.com',
    preferFirstParty: true
  },
  'jumbo.com.co': {
    domainId: 'jumbocolombia.com',
    name: 'Jumbo',
    apiBases: [
      'https://www.jumbocolombia.com',
      'https://jumbocolombiaio.vtexcommercestable.com.br'
    ],
    publicHost: 'https://www.jumbocolombia.com',
    preferFirstParty: true
  },
  'tiendasmetro.co': {
    domainId: 'tiendasmetro.co',
    name: 'Metro',
    apiBases: [
      'https://metrocolombiafood.vtexcommercestable.com.br',
      'https://www.tiendasmetro.co'
    ],
    publicHost: 'https://www.tiendasmetro.co',
    preferFirstParty: true
  },
  'olimpica.com': {
    domainId: 'olimpica.com',
    name: 'Olímpica',
    apiBases: [
      'https://www.olimpica.com',
      'https://olimpica.vtexcommercestable.com.br'
    ],
    publicHost: 'https://www.olimpica.com',
    preferFirstParty: true
  },
  'panamericana.com.co': {
    domainId: 'panamericana.com.co',
    name: 'Panamericana',
    apiBases: [
      'https://www.panamericana.com.co',
      'https://panamericana.vtexcommercestable.com.br'
    ],
    publicHost: 'https://www.panamericana.com.co',
    preferFirstParty: true
  }
};

function toSafeNumber(val, fallback = 0) {
  const n = Number(val);
  return Number.isFinite(n) ? n : fallback;
}

/**
 * Resuelve la configuración VTEX para un domainId o una URL.
 */
function getVtexStoreConfig(domainOrUrl = '') {
  if (!domainOrUrl) return null;
  const raw = String(domainOrUrl).toLowerCase().trim();

  if (VTEX_STORES[raw]) return VTEX_STORES[raw];

  try {
    const host = new URL(raw.startsWith('http') ? raw : `https://${raw}`).hostname.replace(/^www\./, '');
    if (VTEX_STORES[host]) return VTEX_STORES[host];
    for (const [key, cfg] of Object.entries(VTEX_STORES)) {
      if (host === key || host.endsWith(`.${key}`)) return cfg;
    }
  } catch (_) {}

  return null;
}

/**
 * Selecciona el vendedor principal que muestra la tienda VTEX.
 * Cuando el vendedor propio (sellerId === "1") tiene stock y precio válido,
 * se prioriza sobre vendedores terceros (3P marketplace).
 */
function selectVtexSeller(sellers = [], options = {}) {
  if (!Array.isArray(sellers) || sellers.length === 0) return null;

  const { preferFirstParty = true } = options;

  const hasValidOffer = (s) => {
    const co = s?.commertialOffer || {};
    const price = toSafeNumber(co.Price ?? co.price ?? co.spotPrice, 0);
    const qty = toSafeNumber(co.AvailableQuantity ?? co.availableQuantity, 0);
    return price > 0 && qty > 0;
  };

  const hasPrice = (s) => {
    const co = s?.commertialOffer || {};
    return toSafeNumber(co.Price ?? co.price ?? co.spotPrice, 0) > 0;
  };

  if (preferFirstParty) {
    const firstParty = sellers.find(
      (s) => String(s?.sellerId) === '1' && hasValidOffer(s)
    );
    if (firstParty) return firstParty;
  }

  const defaultSeller = sellers.find((s) => s?.sellerDefault && hasValidOffer(s));
  if (defaultSeller) return defaultSeller;

  const availableSeller = sellers.find(hasValidOffer);
  if (availableSeller) return availableSeller;

  return sellers.find(hasPrice) || sellers[0];
}

function getTeaserParams(section) {
  if (!section || typeof section !== 'object') return [];
  const rawParams =
    section.parameters ||
    section.Parameters ||
    section['<Parameters>k__BackingField'] ||
    [];
  if (!Array.isArray(rawParams)) return [];

  return rawParams.map((p) => ({
    name: String(p?.name ?? p?.Name ?? p?.['<Name>k__BackingField'] ?? '').trim(),
    value: String(p?.value ?? p?.Value ?? p?.['<Value>k__BackingField'] ?? '').trim()
  }));
}

function classifyVtexPaymentMethod(teaserName = '', conditionParams = []) {
  const lowerName = String(teaserName).toLowerCase();
  const paymentMethodParam = conditionParams.find(
    (p) => p.name.toLowerCase() === 'paymentmethodid'
  );
  const binsParam = conditionParams.find(
    (p) => p.name.toLowerCase() === 'restrictionsbins'
  );
  const pmId = paymentMethodParam?.value || '';

  if (lowerName.includes('crediexito') || pmId === '1050') {
    return { id: 'crediexito', name: 'CrediÉxito', badge: 'CrediÉxito' };
  }
  if (lowerName.includes('addi') || pmId === '102') {
    return { id: 'addi', name: 'Addi', badge: 'Addi' };
  }
  if (lowerName.includes('cencosud') || lowerName.includes('scotiabank')) {
    return { id: 'tarjeta_cencosud', name: 'Tarjeta Cencosud', badge: 'Cencosud' };
  }
  if (lowerName.includes('olimpica') || lowerName.includes('serfinanza')) {
    return { id: 'tarjeta_olimpica', name: 'Tarjeta Olímpica', badge: 'Tarjeta Olímpica' };
  }
  if (
    /exito1|tarjeta[_-]?exito|tuya|carulla/.test(lowerName) ||
    Boolean(binsParam?.value)
  ) {
    return { id: 'tarjeta_exito', name: 'Tarjeta Éxito', badge: 'Tarjeta Éxito' };
  }
  if (lowerName.includes('sistecredito')) {
    return { id: 'sistecredito', name: 'Sistecrédito', badge: 'Sistecrédito' };
  }
  if (lowerName.includes('bancolombia')) {
    return { id: 'bancolombia', name: 'Bancolombia', badge: 'Bancolombia' };
  }
  if (lowerName.includes('davivienda')) {
    return { id: 'davivienda', name: 'Davivienda', badge: 'Davivienda' };
  }
  if (lowerName.includes('nequi')) {
    return { id: 'nequi', name: 'Nequi', badge: 'Nequi' };
  }
  if (/(^|[_-])pse([_-]|$)/.test(lowerName)) {
    return { id: 'pse', name: 'PSE', badge: 'PSE' };
  }
  if (pmId) {
    const rawLabel = teaserName.split('_')[0] || `Medio ${pmId}`;
    const label = rawLabel.charAt(0).toUpperCase() + rawLabel.slice(1);
    return { id: `pago_${pmId}`, name: label, badge: label };
  }

  return null;
}

/**
 * Extrae opciones de pago (pay_options) desde commertialOffer de VTEX.
 */
function extractVtexPayOptions(commertialOffer = {}, currentPriceOverride = null) {
  const options = {};
  if (!commertialOffer || typeof commertialOffer !== 'object') return options;

  const teasers =
    commertialOffer.teasers ||
    commertialOffer.PromotionTeasers ||
    commertialOffer.Teasers ||
    [];

  if (!Array.isArray(teasers) || teasers.length === 0) return options;

  const currentPrice = toSafeNumber(
    currentPriceOverride ?? commertialOffer.Price ?? commertialOffer.price ?? commertialOffer.spotPrice,
    0
  );
  const listPrice = toSafeNumber(
    commertialOffer.PriceWithoutDiscount ??
      commertialOffer.ListPrice ??
      commertialOffer.listPrice,
    currentPrice
  );

  if (currentPrice <= 0 && listPrice <= 0) return options;

  for (const teaser of teasers) {
    if (!teaser || typeof teaser !== 'object') continue;

    const teaserName =
      teaser.name ||
      teaser.Name ||
      teaser['<Name>k__BackingField'] ||
      '';

    const conditionParams = getTeaserParams(
      teaser.conditions || teaser.Conditions || teaser['<Conditions>k__BackingField']
    );
    const effectParams = getTeaserParams(
      teaser.effects || teaser.Effects || teaser['<Effects>k__BackingField']
    );

    const paymentMeta = classifyVtexPaymentMethod(teaserName, conditionParams);
    if (!paymentMeta) continue;

    let computedPrice = 0;

    const tableDiscountParam = effectParams.find(
      (p) => p.name.toLowerCase() === 'promotionalpricetableitemsdiscount'
    );
    if (tableDiscountParam) {
      const discountVal = parseFloat(tableDiscountParam.value);
      const base = listPrice > 0 ? listPrice : currentPrice;
      if (Number.isFinite(discountVal) && discountVal > 0 && base > discountVal) {
        computedPrice = Math.round(base - discountVal);
      }
    }

    if (computedPrice <= 0) {
      const nominalParam = effectParams.find(
        (p) => p.name.toLowerCase() === 'nominaldiscount'
      );
      if (nominalParam) {
        const discountVal = parseFloat(nominalParam.value);
        if (Number.isFinite(discountVal) && discountVal > 0 && currentPrice > discountVal) {
          computedPrice = Math.round(currentPrice - discountVal);
        }
      }
    }

    if (computedPrice <= 0) {
      const pctParam = effectParams.find(
        (p) => p.name.toLowerCase() === 'percentualdiscount'
      );
      if (pctParam) {
        const pctVal = parseFloat(pctParam.value);
        if (Number.isFinite(pctVal) && pctVal > 0 && pctVal < 100 && currentPrice > 0) {
          computedPrice = Math.round(currentPrice * (1 - pctVal / 100));
        }
      }
    }

    if (computedPrice > 0 && (currentPrice <= 0 || computedPrice < currentPrice)) {
      const existing = options[paymentMeta.id];
      if (!existing || computedPrice < existing.price) {
        options[paymentMeta.id] = {
          id: paymentMeta.id,
          name: paymentMeta.name,
          price: computedPrice,
          badge: paymentMeta.badge
        };
      }
    }
  }

  return options;
}

/**
 * Normaliza un producto crudo del Catalog API de VTEX al formato estándar de ScraperLabs.
 */
function normalizeVtexProduct(product, storeCfg, options = {}) {
  if (!product || typeof product !== 'object') return null;

  const { skuId = null, originalUrl = null } = options;
  const items = Array.isArray(product.items) ? product.items : [];
  const targetItem = (skuId && items.find((i) => String(i.itemId) === String(skuId))) || items[0];
  if (!targetItem) return null;

  const sellers = Array.isArray(targetItem.sellers) ? targetItem.sellers : [];
  const selectedSeller = selectVtexSeller(sellers, { preferFirstParty: storeCfg.preferFirstParty !== false });
  const co = selectedSeller?.commertialOffer || {};

  const currentPrice = toSafeNumber(co.Price ?? co.spotPrice, 0);
  const originalPrice = toSafeNumber(co.ListPrice ?? co.PriceWithoutDiscount, currentPrice);
  const finalOriginal = originalPrice >= currentPrice ? originalPrice : currentPrice;
  const discount = (finalOriginal > currentPrice && finalOriginal > 0)
    ? Math.round(((finalOriginal - currentPrice) / finalOriginal) * 100)
    : 0;

  const rawPayOptions = extractVtexPayOptions(co, currentPrice);
  const pay_options = {};
  for (const [optKey, opt] of Object.entries(rawPayOptions)) {
    const optDiscount = (currentPrice > 0 && currentPrice > opt.price)
      ? Math.round((1 - (opt.price / currentPrice)) * 100)
      : 0;
    pay_options[optKey] = {
      id: opt.id || optKey,
      name: opt.name || optKey,
      price: opt.price,
      currency: 'COP',
      discount_percentage: optDiscount,
      badge: opt.badge || null
    };
  }

  const productUrl = originalUrl || (product.linkText
    ? `${storeCfg.publicHost}/${product.linkText}/p`
    : (product.link || '').replace(/https?:\/\/[^/]+/, storeCfg.publicHost));

  const availableQty = toSafeNumber(co.AvailableQuantity ?? co.availableQuantity, 0);
  const inStock = availableQty > 0 && currentPrice > 0;

  return {
    title: product.productName || targetItem.nameComplete || targetItem.name || '',
    brand: product.brand || '',
    currentPrice,
    originalPrice: finalOriginal,
    discount,
    image: targetItem.images?.[0]?.imageUrl || '',
    seller: selectedSeller?.sellerName || storeCfg.name,
    pay_options,
    url: productUrl,
    inStock,
    availability: inStock ? 'Disponible' : 'Producto agotado'
  };
}

/**
 * Obtiene un producto por su URL de detalle (/p) directamente desde el Catalog API de VTEX.
 */
async function fetchVtexProductByUrl(url) {
  const storeCfg = getVtexStoreConfig(url);
  if (!storeCfg) return null;

  try {
    const parsed = new URL(url);
    const pathname = parsed.pathname.replace(/\/+$/, '');
    if (!pathname.endsWith('/p')) return null;

    const skuId = parsed.searchParams.get('skuId');

    for (const apiBase of storeCfg.apiBases) {
      const apiUrl = `${apiBase}/api/catalog_system/pub/products/search${pathname}`;
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 12000);

      try {
        const res = await fetch(apiUrl, {
          signal: controller.signal,
          redirect: 'follow',
          headers: {
            'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
            'Accept': 'application/json'
          }
        });

        if (!res.ok) continue;
        const ct = res.headers.get('content-type') || '';
        if (!ct.includes('json')) continue;

        const data = await res.json();
        if (!Array.isArray(data) || data.length === 0) continue;

        const normalized = normalizeVtexProduct(data[0], storeCfg, { skuId, originalUrl: url });
        if (normalized && (normalized.currentPrice > 0 || normalized.inStock === false)) {
          return normalized;
        }
      } catch (_) {
        // Intentar siguiente host VTEX
      } finally {
        clearTimeout(timeoutId);
      }
    }
    return null;
  } catch (err) {
    console.warn(`[VTEX] Fallback directo falló para ${url}:`, err.message);
    return null;
  }
}

/**
 * Busca productos en una tienda VTEX directamente por Catalog API (< 200ms).
 */
async function searchVtexProducts(domainOrUrl, query, limit = 5) {
  const storeCfg = getVtexStoreConfig(domainOrUrl);
  if (!storeCfg || !query) return [];

  const maxTo = Math.max(0, Math.min(Number(limit) || 5, 20) - 1);

  for (const apiBase of storeCfg.apiBases) {
    const apiUrl = `${apiBase}/api/catalog_system/pub/products/search?ft=${encodeURIComponent(query)}&_from=0&_to=${maxTo}`;
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 12000);

    try {
      const res = await fetch(apiUrl, {
        signal: controller.signal,
        redirect: 'follow',
        headers: {
          'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
          'Accept': 'application/json'
        }
      });

      if (!res.ok) continue;
      const ct = res.headers.get('content-type') || '';
      if (!ct.includes('json')) continue;

      const data = await res.json();
      if (!Array.isArray(data) || data.length === 0) continue;

      return data
        .slice(0, Number(limit) || 5)
        .map((p) => normalizeVtexProduct(p, storeCfg))
        .filter((p) => p && p.currentPrice > 0);
    } catch (_) {
      // Intentar siguiente host VTEX
    } finally {
      clearTimeout(timeoutId);
    }
  }

  return [];
}

module.exports = {
  VTEX_STORES,
  getVtexStoreConfig,
  selectVtexSeller,
  extractVtexPayOptions,
  fetchVtexProductByUrl,
  fetchExitoProductByUrl: fetchVtexProductByUrl,
  searchVtexProducts
};
