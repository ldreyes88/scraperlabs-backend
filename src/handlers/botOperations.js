// src/handlers/botOperations.js
const BotRepository = require('../repositories/BotRepository');
const BotRecordRepository = require('../repositories/BotRecordRepository');
const BookingService = require('../services/BookingService');
const CatalogService = require('../services/CatalogService');
const AIService = require('../services/AIService');
const PaymentService = require('../services/PaymentService');
const AgentAIClient = require('../services/orchestrator/AgentAIClient');
const { sanitizePaymentConfig, mergePaymentConfig } = require('../utils/paymentConfigSanitizer');
const { nowColombiaISO } = require('../utils/time');
const { hasCapability } = require('../config/plans');
const { resolveAdminPanels } = require('../config/botTemplates');

const ensureBotAccess = async (req, botId) => {
  const bot = await BotRepository.getById(botId);
  if (!bot) {
    const err = new Error(`Bot ${botId} no encontrado`);
    err.statusCode = 404;
    throw err;
  }

  const tenant = req.tenant;
  if (tenant && !tenant.isAdmin && tenant.isEnterprise) {
    if (!tenant.clientIds.includes(bot.clientId)) {
      const err = new Error('No tienes permisos para administrar este bot');
      err.statusCode = 403;
      throw err;
    }
  }
  return bot;
};

/**
 * GET /api/bots/:botId/operations/config
 */
exports.getOperationsConfig = async (req, res, next) => {
  try {
    const { botId } = req.params;
    const bot = await ensureBotAccess(req, botId);

    const resolvedAiConfig = AgentAIClient.resolveAIConfig(bot);
    const planAllowsAI = !req.tenant || req.tenant.isAdmin || Boolean(req.tenant.aiEnabled);

    return res.json({
      success: true,
      data: {
        botId: bot.botId,
        clientId: bot.clientId || 'scraperlabs',
        name: bot.name,
        template: bot.template || 'services',
        capabilities: Array.isArray(bot.capabilities) ? bot.capabilities : [],
        aiEnabled: bot.aiEnabled !== false,
        planAllowsAI,
        adminPanels: resolveAdminPanels(bot),
        aiConfig: resolvedAiConfig,
        paymentConfig: sanitizePaymentConfig(bot.paymentConfig),
        leadConfig: bot.leadConfig || {
          requiredFields: ['name', 'project', 'email', 'phone'],
          notifyOnFields: ['email', 'targetUrl', 'projectSummary', 'company'],
          fieldLabels: {},
          maxLines: 6
        },
        liveCommerceConfig: bot.liveCommerceConfig || null,
        availableAIProviders: AIService.listProviders(),
        availablePaymentProviders: PaymentService.listProviders(),
        bookingConfig: bot.bookingConfig || {
          timezone: 'America/Bogota',
          slotIntervalMin: 30,
          services: [],
          staff: []
        },
        commerceConfig: bot.commerceConfig || {
          paymentMethods: ['contra_entrega', 'nequi'],
          nequiNumber: '',
          deliveryFee: 0,
          freeDeliveryMin: 0,
          deliveryEta: '',
          pickupAddress: '',
          restaurantMode: false,
          dispatchWhatsappNumber: '',
          businessHours: {
            enabled: false,
            openTime: '12:00',
            closeTime: '22:30',
            closedDays: []
          }
        },
        followUpConfig: bot.followUpConfig || {
          abandonedEnabled: false,
          abandonedHours: 12,
          abandonedMessage: '',
          reengagementEnabled: false,
          reengagementDays: 30,
          reengagementTemplateName: '',
          reengagementLanguage: 'es_CO'
        }
      }
    });
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({ success: false, message: error.message });
    }
    next(error);
  }
};

/**
 * PUT /api/bots/:botId/operations/config
 */
exports.updateOperationsConfig = async (req, res, next) => {
  try {
    const { botId } = req.params;
    const existingBot = await ensureBotAccess(req, botId);

    const {
      template,
      capabilities,
      bookingConfig,
      commerceConfig,
      followUpConfig,
      aiConfig,
      paymentConfig,
      leadConfig,
      liveCommerceConfig,
      adminPanels
    } = req.body || {};
    const tenant = req.tenant;

    if (tenant && !tenant.isAdmin) {
      const allowedCaps = Array.isArray(tenant.allowedCapabilities) ? tenant.allowedCapabilities : [];
      const allowedTemplates = Array.isArray(tenant.allowedTemplates) ? tenant.allowedTemplates : ['services'];

      if (template !== undefined && !allowedTemplates.includes(template)) {
        return res.status(403).json({
          success: false,
          code: 'PLAN_CAPABILITY_RESTRICTED',
          message: `Tu plan (${tenant.planName || tenant.plan}) no incluye la plantilla "${template}". Mejora tu plan para habilitarla.`
        });
      }

      if (Array.isArray(capabilities)) {
        for (const cap of capabilities) {
          if (['appointments', 'catalog'].includes(cap) && !hasCapability(allowedCaps, cap)) {
            return res.status(403).json({
              success: false,
              code: 'PLAN_CAPABILITY_RESTRICTED',
              message: `Tu plan (${tenant.planName || tenant.plan}) no incluye el módulo "${cap === 'appointments' ? 'Agenda y Citas' : 'Catálogo y Pedidos'}". Mejora tu plan para activarlo.`
            });
          }
        }
      }

      if (
        followUpConfig &&
        (followUpConfig.abandonedEnabled || followUpConfig.reengagementEnabled) &&
        !hasCapability(allowedCaps, 'followups')
      ) {
        return res.status(403).json({
          success: false,
          code: 'PLAN_CAPABILITY_RESTRICTED',
          message: `Tu plan (${tenant.planName || tenant.plan}) no incluye seguimiento automático. Mejora al plan Negocio Pro o Empresa.`
        });
      }

      const maxItems = tenant.planLimits?.maxItems;
      if (
        maxItems !== undefined &&
        Array.isArray(bookingConfig?.services) &&
        bookingConfig.services.length > maxItems
      ) {
        return res.status(403).json({
          success: false,
          code: 'PLAN_LIMIT_REACHED',
          message: `Tu plan (${tenant.planName || tenant.plan}) permite máximo ${maxItems} productos o servicios. Mejora tu plan para agregar más.`
        });
      }
    }

    const updatePayload = {};
    if (template !== undefined) updatePayload.template = template;
    if (Array.isArray(capabilities)) updatePayload.capabilities = capabilities;
    if (bookingConfig !== undefined) updatePayload.bookingConfig = bookingConfig;
    if (commerceConfig !== undefined) updatePayload.commerceConfig = commerceConfig;
    if (followUpConfig !== undefined) updatePayload.followUpConfig = followUpConfig;
    if (leadConfig !== undefined) updatePayload.leadConfig = leadConfig;
    if (liveCommerceConfig !== undefined) updatePayload.liveCommerceConfig = liveCommerceConfig;

    // Solo el administrador puede cambiar las directivas de paneles avanzados (Motor IA / Pagos)
    if ((!tenant || tenant.isAdmin) && adminPanels && typeof adminPanels === 'object') {
      updatePayload.adminPanels = {
        aiEngine: Boolean(adminPanels.aiEngine),
        payments: Boolean(adminPanels.payments)
      };
    }

    const effectiveAdminPanels = resolveAdminPanels({
      ...existingBot,
      ...(updatePayload.adminPanels ? { adminPanels: updatePayload.adminPanels } : {})
    });
    const isAdminUser = !tenant || Boolean(tenant.isAdmin);

    if (aiConfig !== undefined && (isAdminUser || effectiveAdminPanels.aiEngine)) {
      const planAllowsAI = !tenant || tenant.isAdmin || Boolean(tenant.aiEnabled);
      const nextAiConfig = planAllowsAI
        ? { ...aiConfig }
        : { ...aiConfig, enabled: false, mode: 'off' };
      const isOff = nextAiConfig.enabled === false || nextAiConfig.mode === 'off';
      nextAiConfig.enabled = !isOff;
      nextAiConfig.mode = isOff ? 'off' : (['hybrid', 'full'].includes(nextAiConfig.mode) ? nextAiConfig.mode : 'hybrid');
      updatePayload.aiConfig = nextAiConfig;
      updatePayload.aiEnabled = !isOff;
      if (nextAiConfig.guardrails?.restrictedReply !== undefined) {
        updatePayload.restrictedReply = nextAiConfig.guardrails.restrictedReply;
      }
      if (nextAiConfig.guardrails?.hideArchitecture !== undefined) {
        updatePayload.hideArchitecture = Boolean(nextAiConfig.guardrails.hideArchitecture);
      }
      if (nextAiConfig.guardrails?.restrictOffTopic !== undefined) {
        updatePayload.restrictOffTopic = Boolean(nextAiConfig.guardrails.restrictOffTopic);
      }
    }

    if (paymentConfig !== undefined && (isAdminUser || effectiveAdminPanels.payments)) {
      updatePayload.paymentConfig = mergePaymentConfig(existingBot.paymentConfig, paymentConfig);
    }

    const updated = await BotRepository.update(botId, updatePayload);

    return res.json({
      success: true,
      message: 'Configuración operativa del bot actualizada',
      data: {
        botId: updated.botId,
        template: updated.template,
        capabilities: updated.capabilities || [],
        aiEnabled: updated.aiEnabled !== false,
        adminPanels: resolveAdminPanels(updated),
        aiConfig: AgentAIClient.resolveAIConfig(updated),
        paymentConfig: sanitizePaymentConfig(updated.paymentConfig),
        bookingConfig: updated.bookingConfig,
        commerceConfig: updated.commerceConfig,
        followUpConfig: updated.followUpConfig
      }
    });
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({ success: false, message: error.message });
    }
    next(error);
  }
};

/**
 * GET /api/bots/:botId/appointments?date=YYYY-MM-DD&staffId=...
 */
exports.listAppointments = async (req, res, next) => {
  try {
    const { botId } = req.params;
    await ensureBotAccess(req, botId);

    const date = req.query.date || nowColombiaISO().slice(0, 10);
    const staffId = req.query.staffId || null;

    const items = await BotRecordRepository.listAppointmentsByDate(botId, date, staffId);
    return res.json({ success: true, data: items, date });
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({ success: false, message: error.message });
    }
    next(error);
  }
};

/**
 * GET /api/bots/:botId/appointments/availability?date=YYYY-MM-DD&staffId=...&serviceId=...
 */
exports.getAvailability = async (req, res, next) => {
  try {
    const { botId } = req.params;
    const bot = await ensureBotAccess(req, botId);

    const date = req.query.date || nowColombiaISO().slice(0, 10);
    const availability = await BookingService.getAvailableSlots(bot, date, {
      staffId: req.query.staffId || null,
      serviceId: req.query.serviceId || null
    });

    return res.json({ success: true, data: availability });
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({ success: false, message: error.message });
    }
    next(error);
  }
};

/**
 * POST /api/bots/:botId/appointments
 */
exports.createAppointment = async (req, res, next) => {
  try {
    const { botId } = req.params;
    const bot = await ensureBotAccess(req, botId);

    const created = await BookingService.bookAppointment(bot, {
      ...req.body,
      channel: req.body?.channel || 'admin'
    });

    return res.status(201).json({
      success: true,
      message: 'Cita registrada exitosamente',
      data: created
    });
  } catch (error) {
    if (error.statusCode || error.code === 'SLOT_UNAVAILABLE' || error.code === 'SLOT_CONFLICT') {
      return res.status(error.statusCode || 409).json({
        success: false,
        message: error.message,
        alternatives: error.alternatives || []
      });
    }
    next(error);
  }
};

/**
 * PUT /api/bots/:botId/appointments/status
 */
exports.updateAppointmentStatus = async (req, res, next) => {
  try {
    const { botId } = req.params;
    await ensureBotAccess(req, botId);

    const { date, sk, status } = req.body || {};
    if (!date || !sk || !status) {
      return res.status(400).json({ success: false, message: 'date, sk y status son obligatorios' });
    }

    const updated = await BotRecordRepository.updateAppointmentStatus(botId, date, sk, status);
    return res.json({ success: true, data: updated });
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({ success: false, message: error.message });
    }
    next(error);
  }
};

/**
 * DELETE /api/bots/:botId/appointments
 */
exports.deleteAppointment = async (req, res, next) => {
  try {
    const { botId } = req.params;
    await ensureBotAccess(req, botId);

    const { date, sk } = req.query;
    if (!date || !sk) {
      return res.status(400).json({ success: false, message: 'date y sk son obligatorios' });
    }

    await BotRecordRepository.deleteAppointment(botId, date, sk);
    return res.json({ success: true, message: 'Registro eliminado' });
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({ success: false, message: error.message });
    }
    next(error);
  }
};

/**
 * GET /api/bots/:botId/products
 */
exports.listProducts = async (req, res, next) => {
  try {
    const { botId } = req.params;
    await ensureBotAccess(req, botId);

    const products = await BotRecordRepository.listProducts(botId);
    return res.json({ success: true, data: products, total: products.length });
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({ success: false, message: error.message });
    }
    next(error);
  }
};

/**
 * POST /api/bots/:botId/products (acepta objeto individual o { products: [...] } para carga masiva)
 */
exports.upsertProducts = async (req, res, next) => {
  try {
    const { botId } = req.params;
    await ensureBotAccess(req, botId);

    const tenant = req.tenant;
    const maxItems = tenant && !tenant.isAdmin ? tenant.planLimits?.maxItems : null;

    if (Array.isArray(req.body?.products)) {
      if (maxItems !== null && maxItems !== undefined) {
        const existing = await BotRecordRepository.listProducts(botId);
        const existingSkus = new Set(existing.map((p) => String(p.sku || '').toUpperCase()));
        const newCount = req.body.products.filter(
          (p) => !p.sku || !existingSkus.has(String(p.sku).toUpperCase())
        ).length;
        if (existing.length + newCount > maxItems) {
          return res.status(403).json({
            success: false,
            code: 'PLAN_LIMIT_REACHED',
            message: `Tu plan (${tenant.planName || tenant.plan}) permite máximo ${maxItems} productos. Actualmente tienes ${existing.length}. Mejora tu plan para cargar más productos.`
          });
        }
      }
      const saved = await BotRecordRepository.bulkUpsertProducts(botId, req.body.products);
      return res.status(201).json({
        success: true,
        message: `${saved.length} producto(s) guardados exitosamente`,
        data: saved
      });
    }

    if (!req.body?.name) {
      return res.status(400).json({ success: false, message: 'El nombre del producto es requerido' });
    }

    if (maxItems !== null && maxItems !== undefined) {
      const existing = await BotRecordRepository.listProducts(botId);
      const isUpdate = req.body?.sku && existing.some((p) => String(p.sku) === String(req.body.sku));
      if (!isUpdate && existing.length >= maxItems) {
        return res.status(403).json({
          success: false,
          code: 'PLAN_LIMIT_REACHED',
          message: `Alcanzaste el límite de ${maxItems} productos de tu plan (${tenant.planName || tenant.plan}). Mejora tu plan para agregar más.`
        });
      }
    }

    const saved = await BotRecordRepository.upsertProduct(botId, req.body);
    return res.status(201).json({
      success: true,
      message: 'Producto guardado exitosamente',
      data: saved
    });
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({ success: false, message: error.message });
    }
    next(error);
  }
};

/**
 * PUT /api/bots/:botId/products/:sku
 */
exports.updateProduct = async (req, res, next) => {
  try {
    const { botId, sku } = req.params;
    await ensureBotAccess(req, botId);

    const saved = await BotRecordRepository.upsertProduct(botId, { ...req.body, sku });
    return res.json({ success: true, data: saved });
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({ success: false, message: error.message });
    }
    next(error);
  }
};

/**
 * DELETE /api/bots/:botId/products/:sku
 */
exports.deleteProduct = async (req, res, next) => {
  try {
    const { botId, sku } = req.params;
    await ensureBotAccess(req, botId);

    await BotRecordRepository.deleteProduct(botId, sku);
    return res.json({ success: true, message: `Producto ${sku} eliminado` });
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({ success: false, message: error.message });
    }
    next(error);
  }
};

/**
 * GET /api/bots/:botId/orders
 */
exports.listOrders = async (req, res, next) => {
  try {
    const { botId } = req.params;
    await ensureBotAccess(req, botId);

    const limit = parseInt(req.query.limit, 10) || 50;
    const orders = await BotRecordRepository.listOrders(botId, limit);
    return res.json({ success: true, data: orders, total: orders.length });
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({ success: false, message: error.message });
    }
    next(error);
  }
};

/**
 * POST /api/bots/:botId/orders
 */
exports.createOrder = async (req, res, next) => {
  try {
    const { botId } = req.params;
    const bot = await ensureBotAccess(req, botId);

    const order = await CatalogService.createOrderWithStockDeduction(bot, {
      ...req.body,
      channel: req.body?.channel || 'admin'
    });

    return res.status(201).json({
      success: true,
      message: 'Pedido registrado y stock actualizado',
      data: order
    });
  } catch (error) {
    if (error.statusCode || error.code === 'INSUFFICIENT_STOCK') {
      return res.status(error.statusCode || 409).json({ success: false, message: error.message });
    }
    next(error);
  }
};

/**
 * PUT /api/bots/:botId/orders/status
 */
exports.updateOrderStatus = async (req, res, next) => {
  try {
    const { botId } = req.params;
    const bot = await ensureBotAccess(req, botId);

    const { sk, status, notifyCustomer } = req.body || {};
    if (!sk || !status) {
      return res.status(400).json({ success: false, message: 'sk y status son obligatorios' });
    }

    const updated = await CatalogService.updateOrderStatus(botId, sk, status, {
      bot,
      notifyCustomer: notifyCustomer !== false
    });
    return res.json({ success: true, data: updated });
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({ success: false, message: error.message });
    }
    next(error);
  }
};

/**
 * GET /api/bots/:botId/followups
 */
exports.listFollowUps = async (req, res, next) => {
  try {
    const { botId } = req.params;
    await ensureBotAccess(req, botId);

    const limit = Math.min(200, Math.max(1, parseInt(req.query.limit, 10) || 100));
    const items = await BotRecordRepository.listFollowUpsByBot(botId, limit);
    const summary = {
      total: items.length,
      pending: items.filter((i) => i.status === 'pending').length,
      sent: items.filter((i) => i.status === 'sent').length,
      skipped: items.filter((i) => String(i.status || '').startsWith('skipped')).length,
      failed: items.filter((i) => i.status === 'failed').length,
      cancelled: items.filter((i) => i.status === 'cancelled').length
    };
    return res.json({ success: true, data: items, summary });
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({ success: false, message: error.message });
    }
    next(error);
  }
};

/**
 * DELETE /api/bots/:botId/followups
 * Cancela un seguimiento pendiente (lo retira de FOLLOWUP#PENDING y deja registro como cancelled).
 */
exports.cancelFollowUp = async (req, res, next) => {
  try {
    const { botId } = req.params;
    await ensureBotAccess(req, botId);

    const sk = req.body?.sk || req.query?.sk;
    if (!sk) {
      return res.status(400).json({ success: false, message: 'El parámetro sk es obligatorio' });
    }

    const updated = await BotRecordRepository.markFollowUpDone(botId, sk, 'cancelled', {
      note: 'Cancelado manualmente desde panel admin'
    });
    return res.json({ success: true, message: 'Seguimiento cancelado', data: updated });
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({ success: false, message: error.message });
    }
    next(error);
  }
};
