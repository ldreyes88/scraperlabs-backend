// src/services/PaymentService.js
/**
 * Servicio central y 100% agnóstico de Pagos.
 *
 * Principios de diseño:
 * - NO importa ni conoce dominios específicos (`CatalogService`, `BookingService`, `UserService`, `WhatsAppService`).
 * - Opera sobre referencias polimórficas (`referenceType`, `referenceId`, `tenantId`, `callbackUrl`).
 * - Delega la integración de cada pasarela a `PaymentStrategyFactory` (`manual`, `wompi`, `bold`, etc.).
 * - Garantiza idempotencia estricta de webhooks vía `PaymentRepository.claimWebhookEvent`.
 * - Notifica cambios de estado emitiendo eventos normalizados (`payment.approved`, `payment.declined`,
 *   `payment.expired`, `payment.refunded`) en `DomainEventBus`.
 */
const { v4: uuidv4 } = require('uuid');
const PaymentStrategyFactory = require('../strategies/payment/PaymentStrategyFactory');
const PaymentRepository = require('../repositories/PaymentRepository');
const DomainEventBus = require('./events/DomainEventBus');

class PaymentService {
  static listProviders() {
    return PaymentStrategyFactory.listProviders();
  }

  /**
   * Crea una intención de pago / link de cobro agnóstico.
   */
  static async createPaymentIntent({
    tenantId,
    botId = null,
    provider = 'manual',
    paymentConfig = {},
    referenceType = 'generic',
    referenceId = null,
    amount,
    currency = 'COP',
    title = '',
    description = '',
    customer = {},
    redirectUrl = null,
    expiresAt = null,
    callbackUrl = null,
    callbackSecret = null,
    metadata = {}
  }) {
    const numericAmount = Number(amount);
    if (!Number.isFinite(numericAmount) || numericAmount <= 0) {
      throw new Error('El monto (amount) debe ser un número mayor a 0');
    }
    if (!tenantId) {
      throw new Error('tenantId es requerido para crear una intención de pago');
    }

    const paymentId = `PAY-${uuidv4().slice(0, 10).toUpperCase()}`;
    const strategy = PaymentStrategyFactory.resolve(provider);
    const providerCfg = paymentConfig?.[strategy.providerName] || paymentConfig || {};

    const intentPayload = {
      paymentId,
      tenantId,
      botId,
      provider: strategy.providerName,
      referenceType,
      referenceId: referenceId || paymentId,
      amount: numericAmount,
      currency: String(currency || 'COP').toUpperCase(),
      title: title || `Pago ${referenceId || paymentId}`,
      description: description || `Cobro referencia ${referenceId || paymentId}`,
      customer: {
        name: customer?.name || '',
        email: customer?.email || '',
        phone: customer?.phone || ''
      },
      redirectUrl: redirectUrl || providerCfg.redirectUrl || null,
      expiresAt: expiresAt || null,
      callbackUrl: callbackUrl || providerCfg.callbackUrl || null,
      callbackSecret: callbackSecret || providerCfg.callbackSecret || null,
      metadata
    };

    const gatewayRes = await strategy.createPaymentLink(intentPayload, providerCfg);

    const saved = await PaymentRepository.createIntent({
      ...intentPayload,
      provider: gatewayRes.provider || strategy.providerName,
      providerRef: gatewayRes.providerRef || paymentId,
      paymentUrl: gatewayRes.paymentUrl || null,
      instructions: gatewayRes.instructions || null,
      status: gatewayRes.status || 'pending',
      rawCreateResponse: gatewayRes.rawResponse || null
    });

    await DomainEventBus.emit('payment.created', {
      paymentId: saved.paymentId,
      tenantId: saved.tenantId,
      botId: saved.botId,
      provider: saved.provider,
      referenceType: saved.referenceType,
      referenceId: saved.referenceId,
      amount: saved.amount,
      currency: saved.currency,
      paymentUrl: saved.paymentUrl,
      status: saved.status,
      metadata: saved.metadata
    });

    return saved;
  }

  /**
   * Procesa un webhook entrante de cualquier pasarela soportada con:
   * 1. Validación criptográfica de firma
   * 2. Parseo normalizado
   * 3. Idempotencia atómica en DynamoDB (`claimWebhookEvent`)
   * 4. Actualización de estado + emisión en `DomainEventBus` (y `callbackUrl` si aplica)
   */
  static async handleWebhook({ provider, headers = {}, rawBody = '', body = {}, paymentConfig = {} }) {
    const strategy = PaymentStrategyFactory.resolve(provider);
    const providerCfg = paymentConfig?.[strategy.providerName] || paymentConfig || {};

    const verification = strategy.verifyWebhook({
      headers,
      rawBody,
      body,
      config: providerCfg
    });
    if (!verification.valid) {
      const err = new Error(verification.reason || `Firma inválida para webhook de ${strategy.providerName}`);
      err.statusCode = 401;
      throw err;
    }

    const parsed = strategy.parseWebhookEvent({ headers, body });

    // Lock atómico para evitar reprocesamiento por reintentos de la pasarela
    const claimed = await PaymentRepository.claimWebhookEvent(
      strategy.providerName,
      parsed.providerEventId,
      {
        providerRef: parsed.providerRef,
        status: parsed.status
      }
    );
    if (!claimed) {
      return {
        received: true,
        duplicate: true,
        provider: strategy.providerName,
        providerEventId: parsed.providerEventId
      };
    }

    // Ubicar la intención de pago en el ledger (por reference === paymentId o puntero externo)
    let intent = null;
    if (parsed.reference && String(parsed.reference).startsWith('PAY-')) {
      intent = await PaymentRepository.getById(parsed.reference);
    }
    if (!intent && parsed.providerRef) {
      intent = await PaymentRepository.findByProviderRef(strategy.providerName, parsed.providerRef);
    }

    if (!intent) {
      console.warn(
        `[PaymentService] Webhook ${strategy.providerName} (${parsed.providerEventId}) sin intención local para ref=${parsed.providerRef}`
      );
      return {
        received: true,
        matched: false,
        provider: strategy.providerName,
        providerEventId: parsed.providerEventId,
        status: parsed.status
      };
    }

    const previousStatus = intent.status;
    const updated = await PaymentRepository.updateStatus(intent.paymentId, {
      status: parsed.status,
      transactionId: parsed.transactionId,
      paymentMethodType: parsed.paymentMethodType,
      rawEvent: parsed.rawEvent
    });

    if (previousStatus !== parsed.status && ['approved', 'declined', 'expired', 'refunded'].includes(parsed.status)) {
      await DomainEventBus.emit(`payment.${parsed.status}`, {
        paymentId: updated.paymentId,
        tenantId: updated.tenantId,
        botId: updated.botId,
        provider: updated.provider,
        providerRef: updated.providerRef,
        transactionId: updated.transactionId,
        paymentMethodType: updated.paymentMethodType,
        referenceType: updated.referenceType,
        referenceId: updated.referenceId,
        amount: updated.amount,
        currency: updated.currency,
        status: updated.status,
        callbackUrl: updated.callbackUrl,
        callbackSecret: updated.callbackSecret,
        metadata: updated.metadata
      });
    }

    return {
      received: true,
      matched: true,
      duplicate: false,
      paymentId: updated.paymentId,
      previousStatus,
      status: updated.status
    };
  }

  /**
   * Aprueba manualmente un pago (`ManualTransferStrategy`: Nequi, Daviplata, Bre-B, efectivo)
   * emitiendo el mismo evento `payment.approved` que una pasarela online.
   */
  static async approveManualPayment({ paymentId, approvedBy = 'admin', notes = '' }) {
    const existing = await PaymentRepository.getById(paymentId);
    if (!existing) {
      const err = new Error(`Pago ${paymentId} no encontrado`);
      err.statusCode = 404;
      throw err;
    }
    if (existing.status === 'approved') {
      return { payment: existing, alreadyApproved: true };
    }

    const updated = await PaymentRepository.updateStatus(paymentId, {
      status: 'approved',
      approvedBy,
      notes: notes || 'Aprobado manualmente'
    });

    await DomainEventBus.emit('payment.approved', {
      paymentId: updated.paymentId,
      tenantId: updated.tenantId,
      botId: updated.botId,
      provider: updated.provider,
      referenceType: updated.referenceType,
      referenceId: updated.referenceId,
      amount: updated.amount,
      currency: updated.currency,
      status: 'approved',
      approvedBy,
      callbackUrl: updated.callbackUrl,
      callbackSecret: updated.callbackSecret,
      metadata: updated.metadata
    });

    return { payment: updated, alreadyApproved: false };
  }

  static async getPayment(paymentId) {
    return PaymentRepository.getById(paymentId);
  }

  static async listPaymentsByTenant(tenantId, options = {}) {
    return PaymentRepository.listByTenant(tenantId, options);
  }
}

module.exports = PaymentService;
