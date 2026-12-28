// src/services/orchestrator/AgentAIClient.js
/**
 * Adaptador centralizado y declarativo del Módulo de IA para el Orquestador.
 *
 * Permite configurar desde DynamoDB (`bot.aiConfig`) sin tocar código:
 * - Modo de operación: `off` (sin IA) | `hybrid` (flujos 0-tokens + IA) | `full` (100% IA)
 * - Proveedor y modelo: Gemini, OpenAI, Anthropic Claude o AWS Bedrock/Ergo
 * - Fallback automático (fallbackProvider / fallbackModel)
 * - Parámetros globales y overrides por operación (`router`, `knowledge`, `catalog`, `booking`, `lead`, `gift_advisor`)
 * - Idioma, tono, instrucciones adicionales, ventana de historial y guardrails
 */
const AIService = require('../AIService');

const DEFAULT_OPERATION_PARAMS = {
  router: { temperature: 0.1, maxOutputTokens: 256, historyWindow: 4 },
  knowledge: { temperature: 0.6, maxOutputTokens: 768, historyWindow: 4 },
  lead: { temperature: 0.4, maxOutputTokens: 400, historyWindow: 5 },
  booking: { temperature: 0.35, maxOutputTokens: 550, historyWindow: 6 },
  catalog: { temperature: 0.35, maxOutputTokens: 550, historyWindow: 5 },
  gift_advisor: { temperature: 0.3, maxOutputTokens: 700, historyWindow: 4 }
};

class AgentAIClient {
  /**
   * Normaliza `bot.aiConfig` combinando defaults, plantilla y configuración de DynamoDB.
   * Mantiene 100% retrocompatibilidad con `bot.aiEnabled`, `bot.hideArchitecture`,
   * `bot.restrictOffTopic` y `bot.restrictedReply`.
   */
  static resolveAIConfig(bot = {}, template = {}) {
    const raw = bot?.aiConfig || {};
    const tplAi = template?.aiDefaults || {};
    const rawGuardrails = raw.guardrails || {};
    const tplGuardrails = tplAi.guardrails || {};

    const explicitlyDisabled =
      bot?.aiEnabled === false ||
      raw.enabled === false ||
      String(raw.mode || '').toLowerCase() === 'off';

    const requestedMode = String(raw.mode || tplAi.mode || 'hybrid').toLowerCase();
    const mode = explicitlyDisabled
      ? 'off'
      : ['hybrid', 'full'].includes(requestedMode)
      ? requestedMode
      : 'hybrid';

    const enabled = mode !== 'off';

    const defaultModel =
      raw.model ||
      tplAi.model ||
      process.env.DEFAULT_AI_MODEL ||
      'gemini-flash-lite-latest';

    const mergedOperations = {};
    const opNames = new Set([
      ...Object.keys(DEFAULT_OPERATION_PARAMS),
      ...Object.keys(tplAi.operations || {}),
      ...Object.keys(raw.operations || {})
    ]);

    for (const op of opNames) {
      mergedOperations[op] = {
        ...(DEFAULT_OPERATION_PARAMS[op] || {}),
        ...(tplAi.operations?.[op] || {}),
        ...(raw.operations?.[op] || {})
      };
    }

    const hideArchitecture =
      rawGuardrails.hideArchitecture !== undefined
        ? Boolean(rawGuardrails.hideArchitecture)
        : bot?.hideArchitecture !== undefined
        ? bot.hideArchitecture !== false
        : tplGuardrails.hideArchitecture !== undefined
        ? Boolean(tplGuardrails.hideArchitecture)
        : true;

    const restrictOffTopic =
      rawGuardrails.restrictOffTopic !== undefined
        ? Boolean(rawGuardrails.restrictOffTopic)
        : bot?.restrictOffTopic !== undefined
        ? bot.restrictOffTopic !== false
        : tplGuardrails.restrictOffTopic !== undefined
        ? Boolean(tplGuardrails.restrictOffTopic)
        : true;

    const allowEscalationOnFrustration =
      rawGuardrails.allowEscalationOnFrustration !== undefined
        ? Boolean(rawGuardrails.allowEscalationOnFrustration)
        : tplGuardrails.allowEscalationOnFrustration !== undefined
        ? Boolean(tplGuardrails.allowEscalationOnFrustration)
        : true;

    const extraBlockedPatterns = [
      ...(Array.isArray(tplGuardrails.extraBlockedPatterns) ? tplGuardrails.extraBlockedPatterns : []),
      ...(Array.isArray(rawGuardrails.extraBlockedPatterns) ? rawGuardrails.extraBlockedPatterns : []),
      ...(Array.isArray(rawGuardrails.blockedPatterns) ? rawGuardrails.blockedPatterns : [])
    ]
      .map((p) => String(p || '').toLowerCase().trim())
      .filter(Boolean);

    const extraEscalationPatterns = [
      ...(Array.isArray(tplGuardrails.extraEscalationPatterns) ? tplGuardrails.extraEscalationPatterns : []),
      ...(Array.isArray(rawGuardrails.extraEscalationPatterns) ? rawGuardrails.extraEscalationPatterns : []),
      ...(Array.isArray(rawGuardrails.escalationPatterns) ? rawGuardrails.escalationPatterns : [])
    ]
      .map((p) => String(p || '').toLowerCase().trim())
      .filter(Boolean);

    const restrictedReply =
      String(rawGuardrails.restrictedReply || bot?.restrictedReply || '').trim();

    return {
      enabled,
      mode,
      provider: raw.provider || tplAi.provider || null,
      model: defaultModel,
      fallbackProvider: raw.fallbackProvider || tplAi.fallbackProvider || null,
      fallbackModel: raw.fallbackModel || tplAi.fallbackModel || process.env.AI_FALLBACK_MODEL || null,
      temperature:
        raw.temperature !== undefined
          ? Number(raw.temperature)
          : tplAi.temperature !== undefined
          ? Number(tplAi.temperature)
          : 0.45,
      maxOutputTokens:
        raw.maxOutputTokens !== undefined
          ? Number(raw.maxOutputTokens)
          : tplAi.maxOutputTokens !== undefined
          ? Number(tplAi.maxOutputTokens)
          : 600,
      historyWindow:
        raw.historyWindow !== undefined
          ? Math.max(1, Number(raw.historyWindow) || 5)
          : tplAi.historyWindow !== undefined
          ? Math.max(1, Number(tplAi.historyWindow) || 5)
          : 5,
      language: raw.language || tplAi.language || 'es-CO',
      tone: String(raw.tone || tplAi.tone || '').trim(),
      customInstructions: String(raw.customInstructions || '').trim(),
      operations: mergedOperations,
      guardrails: {
        hideArchitecture,
        restrictOffTopic,
        allowEscalationOnFrustration,
        extraBlockedPatterns,
        extraEscalationPatterns,
        restrictedReply
      }
    };
  }

  /**
   * Resuelve los parámetros efectivos para una operación concreta (`router`, `knowledge`, `catalog`, etc.).
   */
  static getOperationConfig(botConfig, operation = 'knowledge', overrides = {}) {
    const ai = botConfig?.aiConfig || this.resolveAIConfig(botConfig?.bot, botConfig?.template);
    const op = ai.operations?.[operation] || {};

    const provider = overrides.provider || op.provider || ai.provider || undefined;
    const model = overrides.model || op.model || ai.model || 'gemini-flash-lite-latest';
    const fallbackProvider = overrides.fallbackProvider || op.fallbackProvider || ai.fallbackProvider || undefined;
    const fallbackModel = overrides.fallbackModel || op.fallbackModel || ai.fallbackModel || undefined;
    const temperature =
      overrides.temperature !== undefined
        ? overrides.temperature
        : op.temperature !== undefined
        ? op.temperature
        : ai.temperature;
    const maxOutputTokens =
      overrides.maxOutputTokens !== undefined
        ? overrides.maxOutputTokens
        : op.maxOutputTokens !== undefined
        ? op.maxOutputTokens
        : ai.maxOutputTokens;
    const historyWindow =
      overrides.historyWindow !== undefined
        ? overrides.historyWindow
        : op.historyWindow !== undefined
        ? op.historyWindow
        : ai.historyWindow;

    return {
      provider,
      model,
      fallbackProvider,
      fallbackModel,
      temperature,
      maxOutputTokens,
      historyWindow,
      language: ai.language,
      tone: ai.tone,
      customInstructions: ai.customInstructions
    };
  }

  static buildStyleDirectives(botConfig) {
    const ai = botConfig?.aiConfig || {};
    const lines = [];
    if (ai.tone) {
      lines.push(`- Tono configurado: ${ai.tone}.`);
    }
    if (ai.language && ai.language !== 'es-CO') {
      lines.push(`- Idioma principal de respuesta: ${ai.language}.`);
    }
    if (ai.customInstructions) {
      lines.push(`- Directrices adicionales del negocio: ${ai.customInstructions}`);
    }
    return lines.length > 0 ? `\n\nDIRECTRICES DE ESTILO DEL BOT:\n${lines.join('\n')}` : '';
  }

  static _buildTelemetry(botConfig, operation, userId = 'system', resourceType = 'bot') {
    const bot = botConfig?.bot || {};
    return {
      clientId: bot.clientId || 'scraperlabs',
      userId: userId || 'system',
      resourceType,
      resourceId: bot.botId || 'bot',
      resourceName: bot.name || bot.botId || 'Bot',
      operation
    };
  }

  static async generateText({
    botConfig,
    operation = 'knowledge',
    prompt,
    systemInstruction = '',
    userId = 'system',
    resourceType = 'bot',
    overrides = {}
  }) {
    const opCfg = this.getOperationConfig(botConfig, operation, overrides);
    const config = {
      ...(opCfg.provider ? { provider: opCfg.provider } : {}),
      ...(opCfg.fallbackProvider ? { fallbackProvider: opCfg.fallbackProvider } : {}),
      ...(opCfg.fallbackModel ? { fallbackModel: opCfg.fallbackModel } : {}),
      ...(systemInstruction ? { systemInstruction } : {}),
      temperature: opCfg.temperature,
      max_output_tokens: opCfg.maxOutputTokens,
      maxOutputTokens: opCfg.maxOutputTokens
    };

    const reply = await AIService.generateContent(
      prompt,
      opCfg.model,
      config,
      this._buildTelemetry(botConfig, operation, userId, resourceType)
    );
    return String(reply || '').trim();
  }

  static async generateJSON({
    botConfig,
    operation = 'router',
    prompt,
    systemInstruction = '',
    userId = 'system',
    resourceType = 'agent',
    overrides = {}
  }) {
    const opCfg = this.getOperationConfig(botConfig, operation, overrides);
    const config = {
      ...(opCfg.provider ? { provider: opCfg.provider } : {}),
      ...(opCfg.fallbackProvider ? { fallbackProvider: opCfg.fallbackProvider } : {}),
      ...(opCfg.fallbackModel ? { fallbackModel: opCfg.fallbackModel } : {}),
      ...(systemInstruction ? { systemInstruction } : {}),
      temperature: opCfg.temperature,
      max_output_tokens: opCfg.maxOutputTokens,
      maxOutputTokens: opCfg.maxOutputTokens
    };

    return AIService.generateJSON(
      prompt,
      opCfg.model,
      config,
      this._buildTelemetry(botConfig, operation, userId, resourceType)
    );
  }

  static listProviders() {
    return AIService.listProviders();
  }
}

module.exports = AgentAIClient;
