/**
 * src/utils/ProductClusterMatcher.js
 *
 * Motor central de agrupación (clustering) de ofertas multi-tienda en productos homólogos.
 * Construido sobre HomologyMatcher + PriceOutlierFilter como fuente única de verdad:
 * - Filtra accesorios, dispositivos cruzados y ruido respecto a la búsqueda base.
 * - Agrupa únicamente ofertas que corresponden al mismo producto/variante y rango de precio coherente.
 * - Permite devolver múltiples productos similares (cada uno con su comparador limpio de tiendas).
 */

const { calculateHomologyScore, extractAttributes, extractColors } = require('./HomologyMatcher');
const { filterPriceOutliers, isPriceCompatiblePair } = require('./PriceOutlierFilter');

function toSafePrice(item) {
  const n = Number(item?.currentPrice ?? item?.price ?? item?.originalPrice ?? 0);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function getStoreKey(item) {
  return String(item?.storeKey || item?.marketplace || item?.marketplaceName || item?.store || 'unknown')
    .toLowerCase()
    .trim();
}

function getItemTitle(item) {
  return String(item?.name || item?.title || item?.productName || '').trim();
}

/**
 * Construye el objeto "base" a partir de una oferta representante para evaluar homología contra otra oferta.
 */
function buildAnchorFromOffer(offer = {}, fallbackCategory = '') {
  const title = getItemTitle(offer);
  const attrs = extractAttributes(title);
  const colors = extractColors(title);

  return {
    name: title,
    price: toSafePrice(offer),
    brand: offer.brand || offer.brandName || '',
    category: offer.category || fallbackCategory || '',
    model: offer.model || '',
    color: offer.color || colors[0] || '',
    storage: offer.storage || attrs.storage || '',
    ram: offer.ram || attrs.ram || '',
    variantSpecs: offer.variantSpecs || {}
  };
}

/**
 * Evalúa si una oferta es homóloga al representante de un grupo existente.
 * Exige compatibilidad de precio (evita mezclar accesorios/cuotas) y homología mutua suficiente.
 */
function evaluateOfferAgainstCluster(anchorOffer, candidateOffer, options = {}) {
  const pairThreshold = Number.isFinite(Number(options.clusterThreshold)) && Number(options.clusterThreshold) > 0
    ? Number(options.clusterThreshold)
    : 65;
  const pairMinRatio = Number.isFinite(Number(options.pairMinRatio)) && Number(options.pairMinRatio) > 0
    ? Number(options.pairMinRatio)
    : 0.35;

  const anchorPrice = toSafePrice(anchorOffer);
  const candPrice = toSafePrice(candidateOffer);
  const priceCheck = isPriceCompatiblePair(anchorPrice, candPrice, { pairMinRatio });
  if (!priceCheck.compatible) {
    return {
      isMatch: false,
      score: 0,
      reasons: [priceCheck.reason]
    };
  }

  const anchorBase = buildAnchorFromOffer(anchorOffer, options.category);
  const forward = calculateHomologyScore(anchorBase, candidateOffer, {
    threshold: pairThreshold,
    openSearchThreshold: pairThreshold
  });

  if (!forward.isMatch) {
    return forward;
  }

  // Verificación simétrica rápida para evitar falsos positivos asimétricos
  // (ej. título muy corto vs título con variante distinta)
  const candBase = buildAnchorFromOffer(candidateOffer, options.category);
  const reverse = calculateHomologyScore(candBase, anchorOffer, {
    threshold: Math.max(50, pairThreshold - 10),
    openSearchThreshold: Math.max(50, pairThreshold - 10)
  });

  if (!reverse.isMatch) {
    return {
      isMatch: false,
      score: Math.min(forward.score, reverse.score),
      reasons: [`Descartado en validación simétrica: ${reverse.reasons.join('; ')}`]
    };
  }

  return {
    isMatch: true,
    score: Math.round((forward.score + reverse.score) / 2),
    reasons: forward.reasons
  };
}

/**
 * Agrupa una lista de ofertas multi-tienda en productos homólogos (productos similares).
 *
 * @param {Array<Object>} rawOffers - Ofertas crudas de 1 o varias tiendas
 * @param {Object} [options]
 * @param {Object} [options.queryBase] - Producto/query base { name, brand, category, price, variantSpecs... }
 * @param {number} [options.queryThreshold=50] - Umbral contra la query base (búsqueda abierta)
 * @param {number} [options.clusterThreshold=65] - Umbral de homología entre dos ofertas del mismo grupo
 * @param {number} [options.maxGroups=6] - Máximo de productos similares a devolver
 * @param {Object} [options.priceOutlier] - Configuración de PriceOutlierFilter
 * @returns {{ groups: Array<Object>, discarded: Array<Object>, stats: Object }}
 */
function clusterHomologousOffers(rawOffers = [], options = {}) {
  const offers = Array.isArray(rawOffers) ? rawOffers : [];
  const queryBase = options.queryBase || null;
  const maxGroups = Number.isFinite(Number(options.maxGroups)) && Number(options.maxGroups) > 0
    ? Math.floor(Number(options.maxGroups))
    : 6;
  const outlierCfg = options.priceOutlier || {};

  const eligible = [];
  const discarded = [];

  // 1. Filtrar ofertas contra la query base (descarta accesorios, "para <producto>", dispositivos cruzados)
  for (const offer of offers) {
    const price = toSafePrice(offer);
    if (price <= 0) {
      discarded.push({ ...offer, discardReason: 'Precio inválido o cero' });
      continue;
    }

    if (queryBase && queryBase.name) {
      const qEval = calculateHomologyScore(queryBase, offer, {
        threshold: options.queryThreshold || 60,
        openSearchThreshold: options.openSearchThreshold || 50
      });

      if (!qEval.isMatch) {
        discarded.push({
          ...offer,
          homologyScore: qEval.score,
          discardReason: qEval.reasons.join('; ')
        });
        continue;
      }

      eligible.push({
        ...offer,
        homologyScore: qEval.score,
        homologyReasons: qEval.reasons
      });
    } else {
      eligible.push({ ...offer });
    }
  }

  // Ordenar por mejor score contra la query y luego por posición original en tienda
  eligible.sort((a, b) => {
    const scoreDiff = (b.homologyScore || 0) - (a.homologyScore || 0);
    if (scoreDiff !== 0) return scoreDiff;
    return (a.position || 999) - (b.position || 999);
  });

  // 2. Clustering greedy por homología mutua + compatibilidad de precio
  const clusters = [];

  for (const offer of eligible) {
    const storeKey = getStoreKey(offer);
    let bestCluster = null;
    let bestClusterScore = -1;

    for (const cluster of clusters) {
      // Máximo 1 oferta por tienda en un mismo grupo (evita duplicados internos de la misma tienda)
      if (cluster.stores.has(storeKey)) continue;

      const evalRes = evaluateOfferAgainstCluster(cluster.anchor, offer, {
        clusterThreshold: options.clusterThreshold || 65,
        pairMinRatio: outlierCfg.pairMinRatio || 0.35,
        category: queryBase?.category || ''
      });

      if (evalRes.isMatch && evalRes.score > bestClusterScore) {
        bestClusterScore = evalRes.score;
        bestCluster = cluster;
      }
    }

    if (bestCluster) {
      bestCluster.offers.push({ ...offer, clusterMatchScore: bestClusterScore });
      bestCluster.stores.add(storeKey);
    } else {
      clusters.push({
        anchor: offer,
        offers: [{ ...offer, clusterMatchScore: 100 }],
        stores: new Set([storeKey])
      });
    }
  }

  // 3. Limpiar cada grupo con PriceOutlierFilter y construir salida normalizada
  const finalizedGroups = [];

  for (const cluster of clusters) {
    const filtered = filterPriceOutliers(cluster.offers, {
      ...outlierCfg,
      referencePrice: Number(queryBase?.price || 0)
    });

    if (filtered.discarded.length > 0) {
      for (const out of filtered.discarded) {
        discarded.push({
          ...out,
          discardReason: out.outlierReason || 'Outlier de precio en grupo'
        });
      }
    }

    const validOffers = filtered.valid;
    if (validOffers.length === 0) continue;

    // Ordenar ofertas dentro del grupo por precio ascendente
    validOffers.sort((a, b) => toSafePrice(a) - toSafePrice(b));

    const bestOffer = validOffers[0];
    // Elegir representante con título más informativo (preferir anchor si sigue válido)
    const representative = validOffers.find(o => o === cluster.anchor) || bestOffer;
    const avgQueryScore = Math.round(
      validOffers.reduce((acc, o) => acc + (o.homologyScore || 0), 0) / validOffers.length
    );

    finalizedGroups.push({
      name: getItemTitle(representative),
      brand: representative.brand || representative.brandName || queryBase?.brand || '',
      image: representative.image || validOffers.find(o => o.image)?.image || null,
      bestPrice: toSafePrice(bestOffer),
      bestMarketplace: bestOffer.marketplace || bestOffer.marketplaceName || bestOffer.store || '',
      storesCount: validOffers.length,
      avgQueryScore,
      priceConsensus: filtered.stats,
      offers: validOffers
    });
  }

  // 4. Ordenar productos similares: más tiendas comparables primero, luego mayor relevancia, luego menor precio
  finalizedGroups.sort((a, b) => {
    if (b.storesCount !== a.storesCount) return b.storesCount - a.storesCount;
    if (b.avgQueryScore !== a.avgQueryScore) return b.avgQueryScore - a.avgQueryScore;
    return a.bestPrice - b.bestPrice;
  });

  const limitedGroups = finalizedGroups.slice(0, maxGroups);

  return {
    groups: limitedGroups,
    discarded,
    stats: {
      totalEvaluated: offers.length,
      eligibleCount: eligible.length,
      discardedCount: discarded.length,
      totalGroupsFound: finalizedGroups.length,
      returnedGroupsCount: limitedGroups.length
    }
  };
}

/**
 * Evalúa un objeto base contra uno o múltiples candidatos usando HomologyMatcher.
 * Útil para unificación de candidatos (Procesar IA) y validación puntual.
 */
function evaluateCandidates(base = {}, candidates = [], options = {}) {
  const list = Array.isArray(candidates) ? candidates : [];
  const results = list.map((candidate, index) => {
    const evalRes = calculateHomologyScore(base, candidate, options);
    return {
      index,
      id: candidate.id || candidate.objectID || null,
      name: getItemTitle(candidate),
      score: evalRes.score,
      isMatch: evalRes.isMatch,
      reasons: evalRes.reasons
    };
  });

  const matches = results
    .filter(r => r.isMatch)
    .sort((a, b) => b.score - a.score);

  return {
    bestMatch: matches[0] || null,
    matches,
    results,
    stats: {
      totalEvaluated: results.length,
      matchedCount: matches.length,
      rejectedCount: results.length - matches.length
    }
  };
}

module.exports = {
  clusterHomologousOffers,
  evaluateOfferAgainstCluster,
  evaluateCandidates,
  buildAnchorFromOffer
};
