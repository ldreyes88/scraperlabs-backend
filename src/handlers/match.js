/**
 * src/handlers/match.js
 * Endpoints centralizados del motor de homología y clustering de productos.
 * Fuente única de verdad compartida por Hunter, Generar IA, Procesar IA y Search Live.
 */

const { calculateHomologyScore } = require('../utils/HomologyMatcher');
const { clusterHomologousOffers, evaluateCandidates } = require('../utils/ProductClusterMatcher');
const { filterPriceOutliers } = require('../utils/PriceOutlierFilter');

/**
 * POST /api/match/evaluate
 * Evalúa un producto base contra un candidato único o una lista de candidatos.
 * Body:
 *  - base: { name, price, brand, category, model, color, ram, storage, variantSpecs }
 *  - candidate?: { name/title, price, brand, ... }
 *  - candidates?: Array<Object>
 *  - options?: { threshold, openSearchThreshold }
 */
const evaluate = async (req, res, next) => {
  try {
    const { base, candidate, candidates, options = {} } = req.body || {};

    if (!base || typeof base !== 'object' || !base.name) {
      return res.status(400).json({
        success: false,
        error: 'Se requiere el objeto "base" con al menos la propiedad "name".'
      });
    }

    if (Array.isArray(candidates)) {
      const evaluation = evaluateCandidates(base, candidates, options);
      return res.json({
        success: true,
        data: evaluation
      });
    }

    if (candidate && typeof candidate === 'object') {
      const result = calculateHomologyScore(base, candidate, options);
      return res.json({
        success: true,
        data: result
      });
    }

    return res.status(400).json({
      success: false,
      error: 'Debes enviar "candidate" (objeto) o "candidates" (arreglo).'
    });
  } catch (error) {
    next(error);
  }
};

/**
 * POST /api/match/cluster
 * Agrupa ofertas multi-tienda en productos homólogos (productos similares),
 * filtrando accesorios, dispositivos cruzados y outliers de precio.
 * Body:
 *  - offers: Array<Object>
 *  - queryBase?: { name, brand, category, price, variantSpecs }
 *  - options?: { queryThreshold, openSearchThreshold, clusterThreshold, maxGroups, priceOutlier }
 */
const cluster = async (req, res, next) => {
  try {
    const { offers, queryBase = null, options = {} } = req.body || {};

    if (!Array.isArray(offers)) {
      return res.status(400).json({
        success: false,
        error: 'Se requiere "offers" como un arreglo de ofertas.'
      });
    }

    const result = clusterHomologousOffers(offers, {
      ...options,
      queryBase
    });

    return res.json({
      success: true,
      data: result
    });
  } catch (error) {
    next(error);
  }
};

/**
 * POST /api/match/outliers
 * Aplica el filtro estadístico de outliers de precio (mediana, referencia o brecha en pares).
 */
const outliers = async (req, res, next) => {
  try {
    const { items, options = {} } = req.body || {};

    if (!Array.isArray(items)) {
      return res.status(400).json({
        success: false,
        error: 'Se requiere "items" como un arreglo de ofertas.'
      });
    }

    const result = filterPriceOutliers(items, options);
    return res.json({
      success: true,
      data: result
    });
  } catch (error) {
    next(error);
  }
};

module.exports = {
  evaluate,
  cluster,
  outliers
};
