// src/utils/PriceOutlierFilter.js
/**
 * Filtro estadístico de outliers de precio para comparaciones multi-tienda.
 *
 * Descarta ofertas cuyo precio se desvía drásticamente respecto al consenso
 * (mediana) del resto de comparaciones o respecto a un precio de referencia,
 * protegiendo contra falsas bajas extremas (cuotas mensuales/quincenales,
 * accesorios mal emparejados, errores de selector) y precios inflados por error.
 */

const DEFAULT_MIN_RATIO = 0.40; // Descarta precios >60% por debajo de la mediana/referencia
const DEFAULT_MAX_RATIO = 2.50; // Descarta precios >150% por encima de la mediana/referencia
const DEFAULT_MIN_SAMPLES = 3;  // Mínimo de comparaciones con precio válido para calcular mediana robusta
const DEFAULT_PAIR_MIN_RATIO = 0.35; // Protección para pares de 2 tiendas sin referencia (descarta brechas >65%)

function toPositiveNumber(val) {
  const n = Number(val);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/**
 * Calcula la mediana de un arreglo de números positivos.
 * La mediana tiene un breakdown point del 50%, por lo que un outlier extremo
 * (ej. $229.789 entre tiendas de ~$3.265.900) no distorsiona el consenso.
 */
function computeMedian(values = []) {
  const sorted = values
    .map(toPositiveNumber)
    .filter((v) => v > 0)
    .sort((a, b) => a - b);

  if (sorted.length === 0) return 0;
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[mid]
    : (sorted[mid - 1] + sorted[mid]) / 2;
}

/**
 * Evalúa si un precio individual es un outlier respecto a un precio de consenso/referencia.
 *
 * @param {number} price - Precio a evaluar
 * @param {number} anchorPrice - Mediana de comparaciones o precio de referencia
 * @param {object} [options]
 * @param {number} [options.minRatio=0.40] - Relación mínima aceptable (price / anchorPrice)
 * @param {number} [options.maxRatio=2.50] - Relación máxima aceptable (price / anchorPrice)
 * @returns {{ isOutlier: boolean, direction: 'low'|'high'|null, ratio: number|null, reason: string|null }}
 */
function evaluatePriceAgainstAnchor(price, anchorPrice, options = {}) {
  const p = toPositiveNumber(price);
  const anchor = toPositiveNumber(anchorPrice);
  const minRatio = Number.isFinite(Number(options.minRatio)) && Number(options.minRatio) > 0
    ? Number(options.minRatio)
    : DEFAULT_MIN_RATIO;
  const maxRatio = Number.isFinite(Number(options.maxRatio)) && Number(options.maxRatio) > 1
    ? Number(options.maxRatio)
    : DEFAULT_MAX_RATIO;

  if (p <= 0 || anchor <= 0) {
    return { isOutlier: false, direction: null, ratio: null, reason: null };
  }

  const ratio = p / anchor;
  if (ratio < minRatio) {
    const dropPct = Math.round((1 - ratio) * 100);
    return {
      isOutlier: true,
      direction: 'low',
      ratio: Number(ratio.toFixed(4)),
      reason: `Precio outlier bajo (-${dropPct}% vs consenso $${Math.round(anchor).toLocaleString('es-CO')}; mínimo permitido ${Math.round(minRatio * 100)}%)`
    };
  }

  if (ratio > maxRatio) {
    const incPct = Math.round((ratio - 1) * 100);
    return {
      isOutlier: true,
      direction: 'high',
      ratio: Number(ratio.toFixed(4)),
      reason: `Precio outlier alto (+${incPct}% vs consenso $${Math.round(anchor).toLocaleString('es-CO')}; máximo permitido ${Math.round(maxRatio * 100)}%)`
    };
  }

  return {
    isOutlier: false,
    direction: null,
    ratio: Number(ratio.toFixed(4)),
    reason: null
  };
}

/**
 * Evalúa si dos precios de un par de tiendas son compatibles entre sí (sin precio de referencia).
 * Protege comparaciones de 2 tiendas (ej. Plan Free) contra accesorios o cuotas mezcladas.
 */
function isPriceCompatiblePair(priceA, priceB, options = {}) {
  const a = toPositiveNumber(priceA);
  const b = toPositiveNumber(priceB);
  const pairMinRatio = Number.isFinite(Number(options.pairMinRatio)) && Number(options.pairMinRatio) > 0
    ? Number(options.pairMinRatio)
    : DEFAULT_PAIR_MIN_RATIO;

  if (a <= 0 || b <= 0) {
    return { compatible: true, ratio: null, reason: null };
  }

  const low = Math.min(a, b);
  const high = Math.max(a, b);
  const ratio = low / high;

  if (ratio < pairMinRatio) {
    const dropPct = Math.round((1 - ratio) * 100);
    return {
      compatible: false,
      ratio: Number(ratio.toFixed(4)),
      reason: `Brecha extrema de precio entre pares (-${dropPct}%: $${Math.round(low).toLocaleString('es-CO')} vs $${Math.round(high).toLocaleString('es-CO')}; mínimo ${Math.round(pairMinRatio * 100)}%)`
    };
  }

  return { compatible: true, ratio: Number(ratio.toFixed(4)), reason: null };
}

/**
 * Filtra outliers de precio en una colección de ofertas comparables de un mismo producto.
 *
 * @param {Array<object>} items - Ofertas encontradas (cada una con currentPrice o price)
 * @param {object} [options]
 * @param {boolean} [options.enabled=true] - Permite deshabilitar el filtro declarativamente
 * @param {number} [options.minRatio=0.40] - Umbral inferior respecto al consenso
 * @param {number} [options.maxRatio=2.50] - Umbral superior respecto al consenso
 * @param {number} [options.minSamples=3] - Mínimo de ofertas para usar mediana entre pares
 * @param {number} [options.referencePrice=0] - Precio de referencia externo (fallback si hay < minSamples)
 * @param {function} [options.priceExtractor] - Función para leer el precio de cada item
 * @returns {{ valid: Array<object>, discarded: Array<object>, stats: object }}
 */
function filterPriceOutliers(items = [], options = {}) {
  const list = Array.isArray(items) ? items : [];
  const enabled = options.enabled !== false;
  const minRatio = Number.isFinite(Number(options.minRatio)) && Number(options.minRatio) > 0
    ? Number(options.minRatio)
    : DEFAULT_MIN_RATIO;
  const maxRatio = Number.isFinite(Number(options.maxRatio)) && Number(options.maxRatio) > 1
    ? Number(options.maxRatio)
    : DEFAULT_MAX_RATIO;
  const minSamples = Number.isFinite(Number(options.minSamples)) && Number(options.minSamples) >= 2
    ? Math.floor(Number(options.minSamples))
    : DEFAULT_MIN_SAMPLES;
  const referencePrice = toPositiveNumber(options.referencePrice);
  const extractPrice = typeof options.priceExtractor === 'function'
    ? options.priceExtractor
    : (item) => toPositiveNumber(item?.currentPrice ?? item?.price ?? item?.prices?.current);

  if (!enabled || list.length === 0) {
    return {
      valid: [...list],
      discarded: [],
      stats: {
        applied: false,
        anchorType: null,
        consensusPrice: 0,
        median: 0,
        referencePrice,
        totalEvaluated: list.length,
        keptCount: list.length,
        discardedCount: 0,
        minRatio,
        maxRatio,
        minSamples
      }
    };
  }

  const pricedValues = list.map(extractPrice).filter((p) => p > 0);
  const median = computeMedian(pricedValues);
  const pairMinRatio = Number.isFinite(Number(options.pairMinRatio)) && Number(options.pairMinRatio) > 0
    ? Number(options.pairMinRatio)
    : DEFAULT_PAIR_MIN_RATIO;
  const dropExtremeLowInPair = options.dropExtremeLowInPair !== false;

  let anchorPrice = 0;
  let anchorType = null;

  if (pricedValues.length >= minSamples && median > 0) {
    anchorPrice = median;
    anchorType = 'peer_median';
  } else if (referencePrice > 0) {
    anchorPrice = referencePrice;
    anchorType = 'reference_price';
  } else if (pricedValues.length === 2 && dropExtremeLowInPair) {
    const pairCheck = isPriceCompatiblePair(pricedValues[0], pricedValues[1], { pairMinRatio });
    if (!pairCheck.compatible) {
      // En un par con brecha extrema (>65% de diferencia, ej. $39.900 vs $1.469.010),
      // el precio más alto actúa como ancla para descartar el falso positivo (accesorio o cuota).
      anchorPrice = Math.max(pricedValues[0], pricedValues[1]);
      anchorType = 'pair_gap_guard';
    }
  }

  if (anchorPrice <= 0) {
    return {
      valid: [...list],
      discarded: [],
      stats: {
        applied: false,
        anchorType: null,
        consensusPrice: 0,
        median,
        referencePrice,
        totalEvaluated: list.length,
        keptCount: list.length,
        discardedCount: 0,
        minRatio,
        maxRatio,
        minSamples
      }
    };
  }

  const valid = [];
  const discarded = [];

  for (const item of list) {
    const price = extractPrice(item);
    const check = evaluatePriceAgainstAnchor(price, anchorPrice, { minRatio, maxRatio });
    if (check.isOutlier) {
      discarded.push({
        ...item,
        outlierDirection: check.direction,
        outlierRatio: check.ratio,
        outlierReason: check.reason,
        consensusPrice: Math.round(anchorPrice)
      });
    } else {
      valid.push(item);
    }
  }

  return {
    valid,
    discarded,
    stats: {
      applied: true,
      anchorType,
      consensusPrice: Math.round(anchorPrice),
      median: Math.round(median),
      referencePrice: Math.round(referencePrice),
      totalEvaluated: list.length,
      keptCount: valid.length,
      discardedCount: discarded.length,
      minRatio,
      maxRatio,
      minSamples
    }
  };
}

module.exports = {
  DEFAULT_MIN_RATIO,
  DEFAULT_MAX_RATIO,
  DEFAULT_MIN_SAMPLES,
  DEFAULT_PAIR_MIN_RATIO,
  computeMedian,
  evaluatePriceAgainstAnchor,
  isPriceCompatiblePair,
  filterPriceOutliers
};
