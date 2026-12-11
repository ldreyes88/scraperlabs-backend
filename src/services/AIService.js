// src/services/AIService.js
const AIStrategyFactory = require('../strategies/ai/AIStrategyFactory');
const AIUsageService = require('./AIUsageService');

class AIService {
  /**
   * Invoca cualquier proveedor de IA soportado (Gemini, OpenAI, Anthropic, AWS Bedrock/Ergo)
   * aplicando de forma centralizada:
   * - systemInstruction separado (Prompt Caching nativo en todos los proveedores)
   * - Fallback automático a modelo secundario si el principal falla (503/cuota/red)
   * - Registro exacto de tokens (input, cached, output) y costo USD en AIUsageService
   */
  async generateContent(prompt, modelName = 'gemini-flash-lite-latest', config = {}, telemetryContext = null) {
    const telemetry = telemetryContext || config?.telemetry || null;
    const requestedModel = modelName?.trim() || process.env.DEFAULT_AI_MODEL || 'gemini-flash-lite-latest';
    const strategy = AIStrategyFactory.resolve(requestedModel, config?.provider);
    const systemInstruction = config?.systemInstruction || '';

    let result;
    try {
      result = await strategy.invoke({
        prompt,
        systemInstruction,
        model: requestedModel,
        config
      });
    } catch (primaryError) {
      const fallbackModel = config?.fallbackModel || process.env.AI_FALLBACK_MODEL || '';
      if (fallbackModel && fallbackModel.trim() !== requestedModel) {
        console.warn(
          `[AIService] Falló ${strategy.providerName}/${requestedModel} (${primaryError.message}). Intentando fallback con ${fallbackModel}...`
        );
        const fallbackStrategy = AIStrategyFactory.resolve(fallbackModel, config?.fallbackProvider);
        result = await fallbackStrategy.invoke({
          prompt,
          systemInstruction,
          model: fallbackModel,
          config
        });
      } else {
        console.error(`[AIService] Error calling ${strategy.providerName} (${requestedModel}):`, primaryError.message);
        throw primaryError;
      }
    }

    // Registro exacto de telemetría de tokens y caché en AIUsageService
    const usage = result?.usage || {};
    const promptTokens = Number(usage.promptTokens || 0);
    const cachedTokens = Number(usage.cachedTokens || 0);
    const candidatesTokens = Number(usage.candidatesTokens || 0);
    const totalTokens = Number(usage.totalTokens || (promptTokens + candidatesTokens));

    if (totalTokens > 0 || promptTokens > 0 || candidatesTokens > 0) {
      await AIUsageService.recordUsage({
        clientId: telemetry?.clientId || 'scraperlabs',
        userId: telemetry?.userId || 'system',
        userEmail: telemetry?.userEmail || '',
        resourceType: telemetry?.resourceType || 'bot',
        resourceId: telemetry?.resourceId || 'general',
        resourceName: telemetry?.resourceName || telemetry?.resourceId || 'General',
        operation: telemetry?.operation || 'generate_content',
        provider: result.provider || strategy.providerName,
        model: result.model || requestedModel,
        promptTokens,
        cachedTokens,
        candidatesTokens,
        totalTokens
      }).catch(() => {});
    }

    return result.text;
  }

  async generateJSON(prompt, modelName = 'gemini-flash-lite-latest', config = {}, telemetryContext = null) {
    const jsonConfig = {
      temperature: 0.4,
      ...config,
      responseMimeType: 'application/json'
    };

    const response = await this.generateContent(prompt, modelName, jsonConfig, telemetryContext);

    try {
      // Limpiar bloques Markdown o texto envolvente si algún modelo lo agrega
      let cleaned = String(response || '').replace(/```(?:json)?|```/gi, '').trim();
      if (!cleaned.startsWith('{') && !cleaned.startsWith('[')) {
        const firstBrace = cleaned.indexOf('{');
        const lastBrace = cleaned.lastIndexOf('}');
        if (firstBrace !== -1 && lastBrace > firstBrace) {
          cleaned = cleaned.slice(firstBrace, lastBrace + 1);
        }
      }
      return JSON.parse(cleaned);
    } catch (error) {
      console.error('[AIService] Error parsing JSON response:', response);
      throw new Error('La respuesta de la IA no es un JSON válido');
    }
  }

  listProviders() {
    return AIStrategyFactory.listProviders();
  }
}

module.exports = new AIService();
