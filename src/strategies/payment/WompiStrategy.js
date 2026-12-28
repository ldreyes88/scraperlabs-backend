// src/strategies/payment/WompiStrategy.js
/**
 * Estrategia Wompi (Bancolombia — Colombia).
 * - Links de pago de uso único vía `POST /v1/payment_links` (Nequi, Bancolombia, PSE, tarjetas, Daviplata)
 * - Soporte sandbox (`prv_test_*`) y producción (`prv_prod_*`) por tenant o variables de entorno
 * - Verificación criptográfica oficial SHA-256 (`X-Event-Checksum`) en webhooks `transaction.updated`
 */
const crypto = require('crypto');
const BasePaymentStrategy = require('./BasePaymentStrategy');

const WOMPI_STATUS_MAP = {
  APPROVED: 'approved',
  PENDING: 'pending',
  DECLINED: 'declined',
  VOIDED: 'refunded',
  ERROR: 'declined'
};

function getNestedValue(obj, dottedPath) {
  return String(dottedPath || '')
    .split('.')
    .reduce((acc, part) => (acc && acc[part] !== undefined ? acc[part] : ''), obj);
}

class WompiStrategy extends BasePaymentStrategy {
  constructor() {
    super('wompi');
  }

  _resolveCredentials(config = {}) {
    const privateKey = config.privateKey || process.env.WOMPI_PRIVATE_KEY || '';
    const publicKey = config.publicKey || process.env.WOMPI_PUBLIC_KEY || '';
    const eventsSecret = config.eventsSecret || process.env.WOMPI_EVENTS_SECRET || '';
    const isSandbox =
      config.mode === 'sandbox' ||
      (!config.mode && (privateKey.startsWith('prv_test_') || !privateKey.startsWith('prv_prod_')));
    const baseUrl = isSandbox ? 'https://sandbox.wompi.co/v1' : 'https://production.wompi.co/v1';

    return { privateKey, publicKey, eventsSecret, isSandbox, baseUrl };
  }

  isConfigured(config = {}) {
    const { privateKey } = this._resolveCredentials(config);
    return Boolean(privateKey && privateKey.trim().length > 8);
  }

  async createPaymentLink(intent, config = {}) {
    const { privateKey, baseUrl, isSandbox } = this._resolveCredentials(config);
    if (!privateKey) {
      throw new Error('Wompi no configurado: falta privateKey (prv_test_* o prv_prod_*)');
    }

    const amountInCents = Math.round(Number(intent.amount || 0) * 100);
    if (amountInCents < 150000 && (intent.currency || 'COP').toUpperCase() === 'COP') {
      // Wompi exige mínimo $1.500 COP (150000 centavos) en links de pago
      throw new Error('El monto mínimo para generar un link de pago en Wompi es $1.500 COP');
    }

    const payload = {
      name: String(intent.title || `Pago ${intent.referenceId || intent.paymentId}`).slice(0, 100),
      description: String(intent.description || `Referencia ${intent.paymentId}`).slice(0, 250),
      single_use: true,
      collect_shipping: Boolean(config.collectShipping),
      currency: String(intent.currency || 'COP').toUpperCase(),
      amount_in_cents: amountInCents,
      sku: String(intent.paymentId).slice(0, 36)
    };

    if (intent.redirectUrl || config.redirectUrl) {
      payload.redirect_url = intent.redirectUrl || config.redirectUrl;
    }
    if (intent.expiresAt) {
      payload.expires_at = intent.expiresAt;
    }

    const res = await fetch(`${baseUrl}/payment_links`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${privateKey}`
      },
      body: JSON.stringify(payload)
    });

    const json = await res.json().catch(() => ({}));
    if (!res.ok || !json?.data?.id) {
      const errDetail = json?.error?.reason || json?.error?.messages || `HTTP ${res.status}`;
      throw new Error(`Error creando link de pago en Wompi: ${typeof errDetail === 'string' ? errDetail : JSON.stringify(errDetail)}`);
    }

    const linkId = json.data.id;
    const checkoutHost = isSandbox ? 'https://checkout.wompi.co' : 'https://checkout.wompi.co';
    return {
      provider: this.providerName,
      providerRef: linkId,
      paymentUrl: `${checkoutHost}/l/${linkId}`,
      status: 'pending',
      rawResponse: json.data
    };
  }

  async getPaymentStatus(transactionId, config = {}) {
    const { privateKey, baseUrl } = this._resolveCredentials(config);
    const res = await fetch(`${baseUrl}/transactions/${encodeURIComponent(transactionId)}`, {
      headers: privateKey ? { Authorization: `Bearer ${privateKey}` } : {}
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok || !json?.data) {
      throw new Error(`No se pudo consultar transacción ${transactionId} en Wompi (HTTP ${res.status})`);
    }
    const tx = json.data;
    return {
      provider: this.providerName,
      providerRef: tx.id,
      status: WOMPI_STATUS_MAP[String(tx.status || '').toUpperCase()] || 'pending',
      amount: tx.amount_in_cents ? Number(tx.amount_in_cents) / 100 : null,
      currency: tx.currency || null,
      paymentMethodType: tx.payment_method_type || null,
      rawResponse: tx
    };
  }

  /**
   * Verificación oficial de firma Wompi:
   * SHA256(concat(values(signature.properties)) + timestamp + eventsSecret) === checksum
   */
  verifyWebhook({ headers = {}, body = {}, config = {} }) {
    const { eventsSecret } = this._resolveCredentials(config);
    if (!eventsSecret) {
      return { valid: false, reason: 'Falta eventsSecret de Wompi para validar firma del webhook' };
    }

    const receivedChecksum =
      headers['x-event-checksum'] ||
      headers['X-Event-Checksum'] ||
      body?.signature?.checksum ||
      '';

    const properties = Array.isArray(body?.signature?.properties) ? body.signature.properties : [];
    const timestamp = body?.timestamp;

    if (!receivedChecksum || properties.length === 0 || timestamp === undefined) {
      return { valid: false, reason: 'Payload de webhook Wompi sin signature.properties, timestamp o checksum' };
    }

    const concatenated =
      properties.map((prop) => String(getNestedValue(body.data || {}, prop))).join('') +
      String(timestamp) +
      String(eventsSecret);

    const computed = crypto.createHash('sha256').update(concatenated).digest('hex');

    const a = Buffer.from(computed.toLowerCase(), 'utf8');
    const b = Buffer.from(String(receivedChecksum).toLowerCase(), 'utf8');
    const valid = a.length === b.length && crypto.timingSafeEqual(a, b);

    return valid ? { valid: true } : { valid: false, reason: 'Checksum SHA-256 inválido en webhook Wompi' };
  }

  parseWebhookEvent({ body = {} }) {
    const tx = body?.data?.transaction || {};
    const statusRaw = String(tx.status || '').toUpperCase();
    const status = WOMPI_STATUS_MAP[statusRaw] || 'pending';

    return {
      provider: this.providerName,
      providerEventId: `${body.event || 'tx'}_${tx.id || 'unknown'}_${statusRaw}_${body.timestamp || Date.now()}`,
      providerRef: tx.payment_link_id || tx.id || '',
      transactionId: tx.id || null,
      reference: tx.reference || tx.payment_link_id || null,
      status,
      amount: tx.amount_in_cents ? Number(tx.amount_in_cents) / 100 : null,
      currency: tx.currency || 'COP',
      paymentMethodType: tx.payment_method_type || null,
      rawEvent: body
    };
  }
}

module.exports = new WompiStrategy();
