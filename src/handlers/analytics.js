const AnalyticsService = require('../services/AnalyticsService');
const BotRepository = require('../repositories/BotRepository');

// POST /api/analytics/track (Endpoint universal de telemetría multi-tenant)
exports.trackEvent = async (req, res) => {
  try {
    const siteId = req.headers['x-site-id'] || req.body?.siteId || 'scraperlabs';
    const ip = (req.headers['x-forwarded-for'] || req.ip || '').toString().split(',')[0].trim();
    const userAgent = req.headers['user-agent'] || '';
    const rawReferrer = req.body?.referrer || req.headers['referer'] || req.headers['referrer'] || '';
    const referrer = typeof rawReferrer === 'string' ? rawReferrer.trim() : '';

    const {
      eventType = 'page_view',
      page = '/',
      visitorId = '',
      searchQuery = '',
      productId = '',
      productName = '',
      utm = {},
      clickIds = {},
      marketplaces = [],
      marketplace = '',
      isGift = false,
      ruleApplied = '',
      latencyMs = 0,
      productPrice = 0,
      recipient = '',
      budgetCOP = 0,
      metadata = {}
    } = req.body || {};

    const result = await AnalyticsService.trackEvent({
      siteId,
      eventType,
      page,
      visitorId,
      ip,
      referrer,
      userAgent,
      searchQuery,
      productId,
      productName,
      utm,
      clickIds,
      marketplaces,
      marketplace,
      isGift,
      ruleApplied,
      latencyMs,
      productPrice,
      recipient,
      budgetCOP,
      metadata
    });

    return res.status(200).json(result);
  } catch (error) {
    // Si falla telemetría no rompemos la navegación del cliente
    console.error('[AnalyticsHandler] trackEvent error:', error.message);
    return res.status(200).json({ ok: false, error: 'track_skipped' });
  }
};

// GET /api/analytics/dashboard (Dashboard optimizado multi-tenant con selector de sitio)
exports.getDashboardSummary = async (req, res, next) => {
  try {
    const { from, to, limit, siteId } = req.query;
    const summary = await AnalyticsService.getDashboardSummary({
      siteId: siteId || req.headers['x-site-id'] || 'scraperlabs',
      from,
      to,
      limit: limit ? parseInt(limit, 10) : undefined,
      tenant: req.tenant
    });

    res.set('Cache-Control', 'public, max-age=120, s-maxage=180');
    return res.json(summary);
  } catch (error) {
    next(error);
  }
};

// GET /api/analytics/summary (Métricas filtradas por día/rango para /admin/analytics)
exports.getDailySummary = async (req, res, next) => {
  try {
    const { from, to, siteId } = req.query;
    const summary = await AnalyticsService.getDailyAnalyticsSummary({
      siteId: siteId || req.headers['x-site-id'] || 'scraperlabs',
      from,
      to
    });

    res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.set('Pragma', 'no-cache');
    res.set('Expires', '0');
    return res.json(summary);
  } catch (error) {
    if (error.statusCode === 400) {
      return res.status(400).json({ error: error.message });
    }
    next(error);
  }
};

// GET /api/analytics/growth (Consolidados mensuales permanentes + LTV multi-tenant)
exports.getGrowth = async (req, res, next) => {
  try {
    const { months, siteId } = req.query;
    const growth = await AnalyticsService.getGrowthSummary({
      siteId: siteId || req.headers['x-site-id'] || 'scraperlabs',
      months
    });

    res.set('Cache-Control', 'public, max-age=300, s-maxage=600');
    return res.json(growth);
  } catch (error) {
    next(error);
  }
};

// GET /api/analytics/bot-flow?botId=...&from=YYYY-MM-DD&to=YYYY-MM-DD
exports.getBotFlowAnalytics = async (req, res, next) => {
  try {
    const { botId, from, to } = req.query;
    if (!botId) {
      return res.status(400).json({ success: false, message: 'El parámetro botId es requerido' });
    }

    const bot = await BotRepository.getById(botId);
    if (!bot) {
      return res.status(404).json({ success: false, message: `Bot ${botId} no encontrado` });
    }

    const tenant = req.tenant;
    if (tenant && !tenant.isAdmin) {
      const allowedClients = Array.isArray(tenant.clientIds) ? tenant.clientIds : [];
      const hasAccess =
        allowedClients.includes(bot.clientId) ||
        (tenant.userId && bot.ownerUserId && bot.ownerUserId === tenant.userId);
      if (!hasAccess) {
        return res.status(403).json({
          success: false,
          message: 'No tienes permisos para ver la analítica de este bot'
        });
      }
    }

    const data = await AnalyticsService.getBotFlowAnalytics({ botId, from, to });
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
    return res.json(data);
  } catch (error) {
    if (error.statusCode === 400) {
      return res.status(400).json({ success: false, message: error.message });
    }
    next(error);
  }
};
