// scraperlab-backend/src/utils/vtex.js

/**
 * Helpers reutilizables para tiendas VTEX / FastStore (ej: exito.com)
 * - Selección de vendedor alineada con la tienda (prioriza vendedor propio sellerId="1" con stock)
 * - Extracción de opciones de pago (pay_options) desde PromotionTeasers / teasers
 */

function toSafeNumber(val, fallback = 0) {
  const n = Number(val);
  return Number.isFinite(n) ? n : fallback;
}

/**
 * Selecciona el vendedor principal que muestra la tienda VTEX (ej: exito.com).
 * En exito.com (FastStore), cuando el vendedor propio (sellerId === "1", "exito")
 * tiene stock y precio válido, la página de producto lo muestra como vendedor
 * predeterminado por encima de vendedores terceros (3P marketplace), aunque la API
 * pública de catálogo VTEX a veces ordene primero al vendedor 3P más barato.
 *
 * @param {Array} sellers - Arreglo de vendedores VTEX
 * @param {Object} options - { preferFirstParty: boolean }
 * @returns {Object|null}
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

  // 1. Priorizar vendedor propio (sellerId === "1") si tiene stock y precio
  if (preferFirstParty) {
    const firstParty = sellers.find(
      (s) => String(s?.sellerId) === '1' && hasValidOffer(s)
    );
    if (firstParty) return firstParty;
  }

  // 2. Vendedor marcado como sellerDefault con stock y precio
  const defaultSeller = sellers.find((s) => s?.sellerDefault && hasValidOffer(s));
  if (defaultSeller) return defaultSeller;

  // 3. Primer vendedor con stock y precio
  const availableSeller = sellers.find(hasValidOffer);
  if (availableSeller) return availableSeller;

  // 4. Fallback: cualquier vendedor con precio > 0 o el primero de la lista
  return sellers.find(hasPrice) || sellers[0];
}

/**
 * Normaliza los parámetros de un teaser VTEX (soporta camelCase FastStore,
 * PascalCase Catalog API y formato k__BackingField).
 */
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

/**
 * Clasifica un teaser VTEX en una opción de pago normalizada (id, name, badge).
 */
function classifyVtexPaymentMethod(teaserName = '', conditionParams = []) {
  const lowerName = String(teaserName).toLowerCase();
  const paymentMethodParam = conditionParams.find(
    (p) => p.name.toLowerCase() === 'paymentmethodid'
  );
  const binsParam = conditionParams.find(
    (p) => p.name.toLowerCase() === 'restrictionsbins'
  );
  const pmId = paymentMethodParam?.value || '';

  // 1. CrediÉxito (PaymentMethodId 1050 o nombre crediexito)
  if (lowerName.includes('crediexito') || pmId === '1050') {
    return { id: 'crediexito', name: 'CrediÉxito', badge: 'CrediÉxito' };
  }

  // 2. Addi (PaymentMethodId 102 o nombre addi)
  if (lowerName.includes('addi') || pmId === '102') {
    return { id: 'addi', name: 'Addi', badge: 'Addi' };
  }

  // 3. Tarjeta Éxito / Carulla / Tuya (exito1, tarjeta_exito, RestrictionsBins)
  if (
    /exito1|tarjeta[_-]?exito|tuya|carulla/.test(lowerName) ||
    Boolean(binsParam?.value)
  ) {
    return { id: 'tarjeta_exito', name: 'Tarjeta Éxito', badge: 'Tarjeta Éxito' };
  }

  // 4. Otros medios conocidos en Colombia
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

  // 5. Fallback genérico si tiene PaymentMethodId explícito
  if (pmId) {
    const rawLabel = teaserName.split('_')[0] || `Medio ${pmId}`;
    const label = rawLabel.charAt(0).toUpperCase() + rawLabel.slice(1);
    return { id: `pago_${pmId}`, name: label, badge: label };
  }

  return null;
}

/**
 * Extrae opciones de pago (pay_options) a partir del objeto commertialOffer de VTEX.
 * Soporta descuentos por tabla promocional (PromotionalPriceTableItemsDiscount),
 * descuentos nominales (NominalDiscount) y descuentos porcentuales (PercentualDiscount).
 *
 * @param {Object} commertialOffer - Objeto commertialOffer de un vendedor VTEX
 * @param {number|null} currentPriceOverride - Precio actual de referencia opcional
 * @returns {Object} Mapa { [id]: { id, name, price, badge } }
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

    // 1. PromotionalPriceTableItemsDiscount: descuento sobre PriceWithoutDiscount / ListPrice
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

    // 2. NominalDiscount: descuento fijo sobre el precio actual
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

    // 3. PercentualDiscount: descuento porcentual sobre el precio actual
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

    // Solo incluir si el precio calculado es válido y menor al precio estándar actual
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
 * Obtiene los datos completos de un producto de exito.com directamente desde
 * el endpoint público de catálogo VTEX (sin pasar por Cloudflare ni Chromium).
 *
 * @param {string} url - URL de detalle en exito.com (ej: https://www.exito.com/.../p)
 * @returns {Promise<Object|null>}
 */
async function fetchExitoProductByUrl(url) {
  try {
    const parsed = new URL(url);
    const pathname = parsed.pathname.replace(/\/+$/, '');
    if (!pathname.endsWith('/p')) return null;

    const skuId = parsed.searchParams.get('skuId');
    const apiUrl = `https://exitocol.vtexcommercestable.com.br/api/catalog_system/pub/products/search${pathname}`;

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

      if (!res.ok) return null;
      const data = await res.json();
      if (!Array.isArray(data) || data.length === 0) return null;

      const product = data[0];
      const items = Array.isArray(product.items) ? product.items : [];
      const targetItem = (skuId && items.find((i) => String(i.itemId) === String(skuId))) || items[0];
      if (!targetItem) return null;

      const sellers = Array.isArray(targetItem.sellers) ? targetItem.sellers : [];
      const selectedSeller = selectVtexSeller(sellers, { preferFirstParty: true });
      const co = selectedSeller?.commertialOffer || {};

      const currentPrice = toSafeNumber(co.Price ?? co.spotPrice, 0);
      const originalPrice = toSafeNumber(co.ListPrice ?? co.PriceWithoutDiscount, currentPrice);
      if (currentPrice <= 0) return null;

      const pay_options = extractVtexPayOptions(co, currentPrice);
      const image = targetItem.images?.[0]?.imageUrl || '';

      return {
        title: product.productName || targetItem.nameComplete || targetItem.name || '',
        currentPrice,
        originalPrice: originalPrice >= currentPrice ? originalPrice : currentPrice,
        image,
        seller: selectedSeller?.sellerName || 'exito',
        pay_options,
        url
      };
    } finally {
      clearTimeout(timeoutId);
    }
  } catch (err) {
    console.warn(`[VTEX] Fallback directo falló para ${url}:`, err.message);
    return null;
  }
}

module.exports = {
  selectVtexSeller,
  extractVtexPayOptions,
  fetchExitoProductByUrl
};
