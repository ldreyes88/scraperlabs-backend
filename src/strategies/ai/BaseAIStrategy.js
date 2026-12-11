// src/strategies/ai/BaseAIStrategy.js

/**
 * Clase base abstracta para proveedores de IA (Gemini, OpenAI, Anthropic, AWS Bedrock/Ergo).
 * Garantiza una interfaz normalizada de respuesta y métricas exactas de tokens/caché.
 */
class BaseAIStrategy {
  constructor(providerName) {
    this.providerName = providerName;
  }

  isConfigured() {
    return false;
  }

  supportsModel(_modelName) {
    return false;
  }

  normalizeModelName(modelName) {
    return String(modelName || '').trim();
  }

  /**
   * Ejecuta una llamada al proveedor y retorna:
   * {
   *   text: string,
   *   provider: string,
   *   model: string,
   *   usage: { promptTokens, cachedTokens, candidatesTokens, totalTokens }
   * }
   */
  async invoke(_params) {
    throw new Error(`invoke() debe ser implementado por ${this.constructor.name}`);
  }
}

module.exports = BaseAIStrategy;
