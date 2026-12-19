// src/strategies/email/BaseEmailStrategy.js
/**
 * Clase base para estrategias de envío de correo (AWS SES, Resend, etc.).
 * Mantiene un contrato unificado para cambiar de proveedor sin tocar lógica de negocio.
 */
class BaseEmailStrategy {
  constructor(providerName) {
    this.providerName = providerName;
  }

  /**
   * Indica si el proveedor tiene las credenciales/entorno necesarios para enviar correos.
   */
  isConfigured() {
    return false;
  }

  /**
   * Envía un correo electrónico individual.
   * @param {Object} params
   * @param {string} params.from - Remitente (ej: "Oferty Alertas <alertas@mail.oferty.com>")
   * @param {string|string[]} params.to - Destinatario(s)
   * @param {string} params.subject - Asunto
   * @param {string} [params.html] - Cuerpo HTML
   * @param {string} [params.text] - Cuerpo en texto plano (recomendado para entregabilidad)
   * @param {string} [params.replyTo] - Dirección de respuesta
   * @param {Object} [params.headers] - Headers adicionales (ej: List-Unsubscribe)
   * @param {string} [params.configurationSet] - Configuration Set (AWS SES)
   * @param {Object} [params.tags] - Etiquetas clave-valor para métricas por marca/campaña
   * @returns {Promise<{success: boolean, provider: string, messageId: string, raw?: any}>}
   */
  async sendEmail(_params) {
    throw new Error(`sendEmail() no implementado en ${this.providerName}`);
  }
}

module.exports = BaseEmailStrategy;
