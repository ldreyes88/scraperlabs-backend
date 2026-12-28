// src/strategies/payment/BoldStrategy.js
/**
 * Estrategia Bold (Colombia).
 * - API de Links de Pago (`https://integrations.api.bold.co/online/link/v1`)
 * - Autenticación vía `Authorization: x-api-key <llave_de_identidad>`
 * - Webhooks (`SALE_APPROVED`, `SALE_REJECTED`, `VOID_APPROVED`) con verificación HMAC-SHA256
 */
const crypto = require('crypto');
const BasePaymentStrategy = require('./BasePaymentStrategy');

const BOLD_EVENT_STATUS_MAP = {
  SALE_APPROVED: 'approved',
  SALE_REJECTED: 'declined',
  VOID_APPROVED: 'refunded',
  VOID_REJECTED: 'approved',
  PAYMENT_LINK_EXPIRED: 'expired'
};

const BOLD_LINK_STATUS_MAP = {
  PAID: 'approved',
  ACTIVE: 'pending',
  PROCESSING: 'pending',
  EXPIRED: 'expired',
  CANCELLED: 'declined'
};

class BoldStrategy extends BasePaymentStrategy {
  constructor() {
    super('bold');
  }

  _resolveCredentials(config = {}) {
    const apiKey = config.apiKey || process.env.BOLD_API_KEY || '';
    const webhookSecret = config.webhookSecret || process.env.BOLD_WEBHOOK_SECRET || '';
    const baseUrl = config.baseUrl || 'https://integrations.api.bold.co';
    return { apiKey, webhookSecret, baseUrl };
  }

  isConfigured(config = {}) {
    const { apiKey } = this._resolveCredentials(config);
    return Boolean(apiKey && apiKey.trim().length > 8);
  }

  async createPaymentLink(intent, config = {}) {
    const { apiKey, baseUrl } = this._resolveCredentials(config);
    if (!apiKey) {
      throw new Error('Bold no configurado: falta apiKey (llave de identidad x-api-key)');
    }

    const totalAmount = Math.round(Number(intent.amount || 0));
    const payload = {
      amount_type: 'CLOSE',
      amount: {
        currency: String(intent.currency || 'COP').toUpperCase(),
        total_amount: totalAmount,
        tip_amount: 0
      },
      description: String(intent.description || `Pago ${intent.referenceId || intent.paymentId}`).slice(0, 100),
      reference: String(intent.paymentId)
    };

    if (Array.isArray(config.paymentMethods) && config.paymentMethods.length > 0) {
      payload.payment_methods = config.paymentMethods;
    }
    if (intent.redirectUrl || config.redirectUrl) {
      payload.callback_url = intent.redirectUrl || config.redirectUrl;
    }
    if (intent.expiresAt) {
      const expMs = new Date(intent.expiresAt).getTime();
      if (Number.isFinite(expMs)) {
        payload.expiration_date = expMs * 1_000_000; // Bold usa nanosegundos Unix
      }
    }

    const res = await fetch(`${baseUrl}/online/link/v1`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `x-api-key ${apiKey}`
      },
      body: JSON.stringify(payload)
    });

    const json = await res.json().catch(() => ({}));
    const data = json?.payload || json?.data || json;
    if (!res.ok || !data?.payment_link) {
      throw new Error(`Error creando link de pago en Bold: ${JSON.stringify(json?.errors || json || res.status)}`);
    }

    return {
      provider: this.providerName,
      providerRef: data.payment_link,
      paymentUrl: data.url || `https://checkout.bold.co/payment/${data.payment_link}`,
      status: 'pending',
      rawResponse: data
    };
  }

  async getPaymentStatus(paymentLinkId, config = {}) {
    const { apiKey, baseUrl } = this._resolveCredentials(config);
    if (!apiKey) {
      throw new Error('Bold no configurado: falta apiKey');
    }

    const res = await fetch(`${baseUrl}/online/link/v1/${encodeURIComponent(paymentLinkId)}`, {
      headers: { Authorization: `x-api-key ${apiKey}` }
    });
    const json = await res.json().catch(() => ({}));
    const data = json?.payload || json?.data || json;
    if (!res.ok || !data) {
      throw new Error(`No se pudo consultar link ${paymentLinkId} en Bold (HTTP ${res.status})`);
    }

    return {
      provider: this.providerName,
      providerRef: data.payment_link || paymentLinkId,
      status: BOLD_LINK_STATUS_MAP[String(data.status || '').toUpperCase()] || 'pending',
      amount: data.total ? Number(data.total) : null,
      currency: data.currency || 'COP',
      rawResponse: data
    };
  }

  /**
   * Verificación HMAC-SHA256 oficial de Bold (`x-bold-signature` sobre base64(rawBody)).
   */
  verifyWebhook({ headers = {}, rawBody = '', body = {}, config = {} }) {
    const { webhookSecret } = this._resolveCredentials(config);
    if (!webhookSecret) {
      return { valid: false, reason: 'Falta webhookSecret de Bold para validar firma del webhook' };
    }

    const receivedSig =
      headers['x-bold-signature'] ||
      headers['X-Bold-Signature'] ||
      '';

    if (!receivedSig) {
      return { valid: false, reason: 'Cabecera x-bold-signature ausente en webhook Bold' };
    }

    const raw = rawBody || JSON.stringify(body || {});
    const encodedBody = Buffer.from(raw, 'utf8').toString('base64');
    const computed = crypto.createHmac('sha256', webhookSecret).update(encodedBody).digest('hex');

    const a = Buffer.from(computed.toLowerCase(), 'utf8');
    const b = Buffer.from(String(receivedSig).toLowerCase(), 'utf8');
    const valid = a.length === b.length && crypto.timingSafeEqual(a, b);

    return valid ? { valid: true } : { valid: false, reason: 'Firma HMAC-SHA256 inválida en webhook Bold' };
  }

  parseWebhookEvent({ body = {} }) {
    const eventType = String(body.type || '').toUpperCase();
    const status = BOLD_EVENT_STATUS_MAP[eventType] || 'pending';
    const data = body.data || {};
    const metadata = data.metadata || {};

    return {
      provider: this.providerName,
      providerEventId: String(body.id || `${eventType}_${body.subject || Date.now()}`),
      providerRef: data.payment_link || metadata.reference || body.subject || '',
      transactionId: body.subject || data.payment_id || null,
      reference: metadata.reference || data.reference || data.payment_link || null,
      status,
      amount: data.amount?.total !== undefined ? Number(data.amount.total) : null,
      currency: data.amount?.currency || 'COP',
      paymentMethodType: data.payment_method || null,
      rawEvent: body
    };
  }
}

module.exports = new BoldStrategy();
