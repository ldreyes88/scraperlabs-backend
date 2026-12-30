// src/handlers/payments.js
/**
 * Controladores HTTP del Módulo Agnóstico de Pagos (`/api/payments/*`).
 * Soporta cualquier consumidor (`bot_order`, `bot_appointment`, `plan_upgrade`, externos con `callbackUrl`)
 * y webhooks multi-tenant con verificación criptográfica por proveedor (`wompi`, `bold`, etc.).
 */
const PaymentService = require('../services/PaymentService');
const BotRepository = require('../repositories/BotRepository');
const { normalizePlanId, getPlanConfig } = require('../config/plans');
const { registerBotPaymentListeners } = require('../services/orchestrator/paymentListeners');

// Asegurar que los listeners de dominio estén conectados en Lambda cold start
registerBotPaymentListeners();

const canAccessTenant = (tenant, targetTenantId) => {
  if (!tenant || tenant.isAdmin) return true;
  if (!targetTenantId) return false;
  return Array.isArray(tenant.clientIds) && tenant.clientIds.includes(targetTenantId);
};

/**
 * Listar estrategias de pago registradas y si tienen credenciales globales activas
 */
exports.listProviders = async (_req, res, next) => {
  try {
    return res.json({
      success: true,
      data: PaymentService.listProviders()
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Crear una intención / link de pago agnóstico
 */
exports.createIntent = async (req, res, next) => {
  try {
    const {
      tenantId: requestedTenantId,
      botId = null,
      provider: requestedProvider,
      referenceType = 'generic',
      referenceId = null,
      amount,
      currency = 'COP',
      title,
      description,
      customer,
      redirectUrl,
      expiresAt,
      callbackUrl,
      callbackSecret,
      metadata = {}
    } = req.body || {};

    let bot = null;
    if (botId) {
      bot = await BotRepository.getById(botId).catch(() => null);
    }

    const tenantId =
      requestedTenantId ||
      bot?.clientId ||
      req.tenant?.defaultClientId ||
      (req.tenant?.isAdmin ? 'scraperlabs' : null);

    if (!tenantId) {
      return res.status(400).json({ success: false, message: 'tenantId es requerido' });
    }

    if (!canAccessTenant(req.tenant, tenantId)) {
      return res.status(403).json({
        success: false,
        message: 'No tienes permisos para crear pagos en este tenant'
      });
    }

    const paymentConfig = bot?.paymentConfig || {};
    const provider = requestedProvider || paymentConfig.provider || 'manual';

    const intent = await PaymentService.createPaymentIntent({
      tenantId,
      botId,
      provider,
      paymentConfig,
      referenceType,
      referenceId,
      amount,
      currency,
      title,
      description,
      customer,
      redirectUrl,
      expiresAt,
      callbackUrl,
      callbackSecret,
      metadata
    });

    return res.status(201).json({
      success: true,
      data: intent
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Consultar un pago por `paymentId`
 */
exports.getPayment = async (req, res, next) => {
  try {
    const { paymentId } = req.params;
    const payment = await PaymentService.getPayment(paymentId);
    if (!payment) {
      return res.status(404).json({ success: false, message: `Pago ${paymentId} no encontrado` });
    }
    if (!canAccessTenant(req.tenant, payment.tenantId)) {
      return res.status(403).json({ success: false, message: 'Sin permisos para ver este pago' });
    }
    return res.json({ success: true, data: payment });
  } catch (error) {
    next(error);
  }
};

/**
 * Listar pagos por tenant
 */
exports.listPayments = async (req, res, next) => {
  try {
    const { tenantId: qTenantId, referenceType, limit = 50 } = req.query;
    const tenantId =
      qTenantId ||
      req.tenant?.defaultClientId ||
      (req.tenant?.isAdmin ? 'scraperlabs' : null);

    if (!tenantId) {
      return res.json({ success: true, data: [], total: 0 });
    }
    if (!canAccessTenant(req.tenant, tenantId)) {
      return res.status(403).json({ success: false, message: 'Sin permisos para listar pagos de este tenant' });
    }

    const items = await PaymentService.listPaymentsByTenant(tenantId, {
      limit: parseInt(limit, 10) || 50,
      referenceType: referenceType || null
    });

    return res.json({ success: true, data: items, total: items.length });
  } catch (error) {
    next(error);
  }
};

/**
 * Aprobar manualmente un pago (Nequi, Daviplata, Bre-B, transferencia o contra entrega)
 */
exports.approveManual = async (req, res, next) => {
  try {
    const { paymentId } = req.params;
    const existing = await PaymentService.getPayment(paymentId);
    if (!existing) {
      return res.status(404).json({ success: false, message: `Pago ${paymentId} no encontrado` });
    }
    if (!canAccessTenant(req.tenant, existing.tenantId)) {
      return res.status(403).json({ success: false, message: 'Sin permisos para aprobar este pago' });
    }

    const approvedBy = req.user?.email || req.user?.name || 'admin';
    const result = await PaymentService.approveManualPayment({
      paymentId,
      approvedBy,
      notes: req.body?.notes || ''
    });

    return res.json({
      success: true,
      data: result.payment,
      alreadyApproved: result.alreadyApproved
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Checkout agnóstico para pago de planes SaaS (`POST /api/payments/plan-checkout`).
 * Calcula el precio oficial en el servidor desde `plans.js` (nunca confía en montos del cliente)
 * y genera el link/referencia de pago con Wompi, Bold o Manual. Al aprobarse el webhook,
 * el listener `plan_upgrade` activa el plan y aprovisiona la empresa automáticamente.
 */
function resolvePaymentOriginChannel(req, explicitChannel) {
  const raw = String(
    explicitChannel ||
      req.body?.originChannel ||
      req.body?.channel ||
      ''
  )
    .trim()
    .toLowerCase();
  if (raw) {
    if (raw.includes('agenty')) return 'agentylabs-web';
    if (raw.includes('scraper')) return 'scraperlabs-web';
    return raw;
  }

  const siteId = String(req.headers?.['x-site-id'] || '')
    .trim()
    .toLowerCase();
  if (siteId === 'agentylabs') return 'agentylabs-web';
  if (siteId === 'scraperlabs') return 'scraperlabs-web';

  const origin = String(
    req.headers?.origin || req.headers?.referer || ''
  ).toLowerCase();
  if (origin.includes('agentylabs.com.co') || origin.includes('localhost:3006')) {
    return 'agentylabs-web';
  }
  return 'scraperlabs-web';
}

exports.createPlanCheckout = async (req, res, next) => {
  try {
    const userId = req.user?.userId;
    const userEmail = req.user?.email || '';
    const userName = req.user?.name || userEmail;
    const {
      plan,
      provider: requestedProvider,
      redirectUrl = null,
      billingCycle = 'monthly',
      originChannel: bodyOriginChannel,
      channel
    } = req.body || {};
    const originChannel = resolvePaymentOriginChannel(req, bodyOriginChannel || channel);
    const defaultRedirectBase =
      originChannel === 'agentylabs-web'
        ? 'https://agentylabs.com.co'
        : 'https://scraperlabs.com.co';

    if (!userId) {
      return res.status(401).json({ success: false, message: 'Sesión de usuario requerida' });
    }

    const validPlanId = normalizePlanId(plan);
    if (!validPlanId || validPlanId === 'free') {
      return res.status(400).json({
        success: false,
        message: 'Plan de pago inválido. Planes de pago válidos: basic_flows, starter, pro, enterprise'
      });
    }

    const planConfig = getPlanConfig(validPlanId);
    const amount = Number(planConfig.priceCop) || 0;
    if (amount <= 0) {
      return res.status(400).json({ success: false, message: `El plan ${planConfig.name} no requiere pago` });
    }

    // Selección automática de pasarela de plataforma: explícita > PLATFORM_PAYMENT_PROVIDER > Wompi/Bold configurada > manual
    const available = PaymentService.listProviders();
    const configuredOnline = available.find((p) => p.supportsWebhooks && p.configured)?.provider;
    const provider =
      requestedProvider ||
      process.env.PLATFORM_PAYMENT_PROVIDER ||
      configuredOnline ||
      'manual';

    const intent = await PaymentService.createPaymentIntent({
      tenantId: 'scraperlabs_platform',
      provider,
      referenceType: 'plan_upgrade',
      referenceId: `${userId}:${planConfig.id}`,
      amount,
      currency: 'COP',
      title: `Plan ${planConfig.name} (${billingCycle})`,
      description: `Suscripción ${planConfig.name} para ${userEmail || userId} (${originChannel})`,
      customer: {
        name: userName,
        email: userEmail
      },
      redirectUrl:
        redirectUrl ||
        (originChannel === 'agentylabs-web'
          ? `${defaultRedirectBase}/admin/profile?payment=return&plan=${planConfig.id}`
          : process.env.PLATFORM_PAYMENT_REDIRECT_URL ||
            `${defaultRedirectBase}/admin/profile?payment=return&plan=${planConfig.id}`),
      metadata: {
        userId,
        userEmail,
        planId: planConfig.id,
        planName: planConfig.name,
        billingCycle,
        originChannel
      }
    });

    return res.status(201).json({
      success: true,
      data: {
        paymentId: intent.paymentId,
        provider: intent.provider,
        status: intent.status,
        amount: intent.amount,
        currency: intent.currency,
        paymentUrl: intent.paymentUrl || null,
        instructions: intent.instructions || null,
        plan: planConfig.id,
        planName: planConfig.name,
        originChannel
      }
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Webhook público unificado para pasarelas (`/api/payments/webhook/:provider` o `/:provider/:botId`).
 * Valida la firma criptográfica del proveedor usando las credenciales del bot/tenant o env global.
 */
exports.handleWebhook = async (req, res, next) => {
  try {
    const { provider, botId } = req.params;
    let paymentConfig = {};

    if (botId) {
      const bot = await BotRepository.getById(botId).catch(() => null);
      if (bot?.paymentConfig) {
        paymentConfig = bot.paymentConfig;
      }
    }

    const result = await PaymentService.handleWebhook({
      provider,
      headers: req.headers || {},
      rawBody: req.rawBody || '',
      body: req.body || {},
      paymentConfig
    });

    return res.status(200).json({
      success: true,
      data: result
    });
  } catch (error) {
    if (error.statusCode === 401) {
      return res.status(401).json({ success: false, message: error.message });
    }
    next(error);
  }
};
