// src/handlers/aiUsage.js
const AIUsageService = require('../services/AIUsageService');

/**
 * GET /api/ai-usage/summary
 * Retorna el consumo exacto de tokens y costos estimados de IA agrupado por:
 * - Cliente / Empresa (con usuarios asociados e inventario de bots/agentes/pipelines)
 * - Recurso (bot, agente, pipeline, entrenamiento, enriquecimiento)
 * - Modelo de IA utilizado y tendencia diaria
 */
exports.getUsageSummary = async (req, res, next) => {
  try {
    const { from, to, clientId, resourceType, model, refresh } = req.query;

    const summary = await AIUsageService.getUsageSummary({
      from,
      to,
      clientId,
      resourceType,
      model,
      tenant: req.tenant,
      forceRefresh: refresh === 'true' || refresh === '1'
    });

    res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    return res.json(summary);
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({
        success: false,
        message: error.message
      });
    }
    next(error);
  }
};
