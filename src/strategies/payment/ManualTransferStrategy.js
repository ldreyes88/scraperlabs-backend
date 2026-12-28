// src/strategies/payment/ManualTransferStrategy.js
/**
 * Estrategia de pago manual ($0 comisión): Nequi, Daviplata, Bre-B, transferencia bancaria o contra entrega.
 * Genera una referencia trazable + instrucciones claras y permite aprobación manual desde el panel
 * disparando exactamente los mismos eventos (`payment.approved`) que una pasarela online.
 */
const BasePaymentStrategy = require('./BasePaymentStrategy');

class ManualTransferStrategy extends BasePaymentStrategy {
  constructor() {
    super('manual');
  }

  isConfigured() {
    return true;
  }

  async createPaymentLink(intent, config = {}) {
    const ref = intent.paymentId;
    const instructions =
      config.instructions ||
      intent.metadata?.paymentInstructions ||
      'Realiza la transferencia o pago acordado y comparte tu comprobante por este chat para confirmar.';

    return {
      provider: this.providerName,
      providerRef: ref,
      paymentUrl: null,
      status: 'pending',
      instructions,
      rawResponse: { mode: 'manual', reference: ref }
    };
  }

  async getPaymentStatus(providerRef) {
    return {
      provider: this.providerName,
      providerRef,
      status: 'pending'
    };
  }

  verifyWebhook() {
    return { valid: false, reason: 'ManualTransferStrategy no recibe webhooks externos; usar approveManualPayment' };
  }

  parseWebhookEvent() {
    throw new Error('ManualTransferStrategy no procesa webhooks externos');
  }
}

module.exports = new ManualTransferStrategy();
