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

  _tryParseJson(rawText) {
    let cleaned = String(rawText || '').replace(/```(?:json)?|```/gi, '').trim();
    if (!cleaned.startsWith('{') && !cleaned.startsWith('[')) {
      const firstBrace = cleaned.indexOf('{');
      const lastBrace = cleaned.lastIndexOf('}');
      if (firstBrace !== -1 && lastBrace > firstBrace) {
        cleaned = cleaned.slice(firstBrace, lastBrace + 1);
      }
    }
    try {
      return JSON.parse(cleaned);
    } catch (_e1) {
      // Reparación básica: quitar comas colgantes antes de } o ] y caracteres de control invisibles
      const repaired = cleaned
        .replace(/,\s*([}\]])/g, '$1')
        .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');
      return JSON.parse(repaired);
    }
  }

  async generateJSON(prompt, modelName = 'gemini-flash-lite-latest', config = {}, telemetryContext = null) {
    const jsonConfig = {
      temperature: 0.15,
      maxOutputTokens: 8192,
      ...config,
      responseMimeType: 'application/json'
    };

    const response = await this.generateContent(prompt, modelName, jsonConfig, telemetryContext);

    try {
      return this._tryParseJson(response);
    } catch (firstErr) {
      console.warn(`[AIService] Primer intento de JSON inválido con ${modelName}. Reintentando con gemini-2.5-flash...`);
      const retryModel = modelName === 'gemini-2.5-flash' ? 'gemini-2.5-flash' : 'gemini-2.5-flash';
      const retryPrompt = `${prompt}\n\nIMPORTANTE: Tu respuesta anterior no fue un JSON válido. Devuelve EXCLUSIVAMENTE un objeto JSON estricto, bien cerrado y con todas las comillas internas escapadas (\\").`;
      try {
        const retryResponse = await this.generateContent(
          retryPrompt,
          retryModel,
          { ...jsonConfig, temperature: 0.1, maxOutputTokens: 8192 },
          telemetryContext
        );
        return this._tryParseJson(retryResponse);
      } catch (retryErr) {
        console.error('[AIService] Error parsing JSON response tras reintento:', retryErr.message);
        throw new Error('La respuesta de la IA no es un JSON válido');
      }
    }
  }

  listProviders() {
    return AIStrategyFactory.listProviders();
  }
}

module.exports = new AIService();
