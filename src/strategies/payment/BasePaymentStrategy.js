// src/strategies/payment/BasePaymentStrategy.js
/**
 * Contrato base agnóstico para pasarelas y métodos de pago.
 * Cada estrategia implementa la comunicación con un proveedor concreto
 * (Wompi, Bold, MercadoPago, Stripe, ManualTransfer) devolviendo objetos normalizados.
 */
class BasePaymentStrategy {
  constructor(providerName) {
    this.providerName = providerName;
  }

  /**
   * Indica si el proveedor cuenta con credenciales válidas (por tenant o por env global).
   */
  isConfigured(_config = {}) {
    return false;
  }

  /**
   * Crea un link de pago / intención de cobro en el proveedor.
   * Debe retornar:
   * {
   *   provider: string,
   *   providerRef: string,
   *   paymentUrl: string | null,
   *   status: 'pending' | 'approved' | 'declined' | 'expired',
   *   instructions?: string,
   *   rawResponse?: object
   * }
   */
  async createPaymentLink(_intent, _config = {}) {
    throw new Error(`createPaymentLink no implementado en ${this.providerName}`);
  }

  /**
   * Consulta el estado actualizado de un pago directamente en el proveedor.
   */
  async getPaymentStatus(_providerRef, _config = {}) {
    throw new Error(`getPaymentStatus no implementado en ${this.providerName}`);
  }

  /**
   * Verifica la firma criptográfica del webhook entrante.
   * Devuelve `{ valid: boolean, reason?: string }`.
   */
  verifyWebhook(_params = {}) {
    return { valid: false, reason: 'verifyWebhook no implementado' };
  }

  /**
   * Parsea un webhook crudo del proveedor en un evento normalizado:
   * {
   *   provider: string,
   *   providerEventId: string,
   *   providerRef: string,
   *   reference: string | null,
   *   status: 'pending' | 'approved' | 'declined' | 'expired' | 'refunded',
   *   amount: number | null,
   *   currency: string | null,
   *   paymentMethodType: string | null,
   *   rawEvent: object
   * }
   */
  parseWebhookEvent(_params = {}) {
    throw new Error(`parseWebhookEvent no implementado en ${this.providerName}`);
  }
}

module.exports = BasePaymentStrategy;
