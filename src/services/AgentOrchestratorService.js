// src/services/AgentOrchestratorService.js
/**
 * Orquestador puro del motor conversacional multi-agente.
 * Responsabilidades:
 * - Resolución declarativa del bot, `aiConfig` y `commerceProfile` (`BotConfigResolver`)
 * - Ciclo de vida de sesión, Human Takeover, persistencia y follow-ups (`SessionLifecycle`)
 * - Flujos deterministas pre-IA / modo sin IA enchufables (`FlowRegistry`)
 * - Clasificación de intención (`IntentRouter`) y despacho por registro (`IntentRegistry`)
 *
 * Toda la lógica de IA, carrito y handlers vive desacoplada en `src/services/orchestrator/`.
 * Ningún bot, proveedor IA ni método de pago está hardcodeado en este motor.
 */
const { v4: uuidv4 } = require('uuid');
const BotConfigResolver = require('./orchestrator/BotConfigResolver');
const SessionLifecycle = require('./orchestrator/SessionLifecycle');
const { tryExecutePreFlows } = require('./orchestrator/FlowRegistry');
const IntentRouter = require('./orchestrator/IntentRouter');
const { resolveIntentHandler } = require('./orchestrator/IntentRegistry');

class AgentOrchestratorService {
  /**
   * Procesa un mensaje de usuario a través del orquestador multi-agente.
   */
  static async processMessage({
    botId = 'agenty',
    sessionId = null,
    message,
    history = [],
    channel = 'web',
    mode = null,
    metadata = {},
    userContact = null
  }) {
    if (!message || String(message).trim() === '') {
      throw new Error('El mensaje no puede estar vacío');
    }

    const currentSessionId = sessionId || uuidv4();

    // 1. Resolver configuración declarativa del bot (DynamoDB + template + aiConfig + commerceProfile)
    const botConfig = await BotConfigResolver.resolve(botId);
    const { bot } = botConfig;

    // 2. Gestionar sesión en DynamoDB, hidratar historial y verificar Human Takeover
    const { session, conversationHistory, humanTakeoverResult } =
      await SessionLifecycle.loadAndRecordUserMessage({
        bot,
        botId: botConfig.botId,
        sessionId: currentSessionId,
        message,
        history,
        channel,
        metadata,
        userContact
      });

    if (humanTakeoverResult) {
      return humanTakeoverResult;
    }

    // 3. Flujos deterministas pre-IA enchufables (`order_flow`, `faq_flow`, etc.) según `aiConfig.mode`
    const preFlow = await tryExecutePreFlows({
      botConfig,
      bot,
      botId: botConfig.botId,
      session,
      sessionId: currentSessionId,
      message,
      history: conversationHistory,
      channel,
      mode,
      metadata,
      userContact
    });

    if (preFlow.handled) {
      return preFlow.response;
    }

    // 4. Router Agent: Guardrails declarativos + Atajos 0-tokens + Clasificador composicional
    const triageResult = await IntentRouter.routeIntent(
      message,
      conversationHistory,
      botConfig,
      mode,
      session
    );
    console.log(
      `[Orchestrator] Intención detectada: ${triageResult.intent} (Confianza: ${triageResult.confidence})`
    );

    // 5. Despacho al handler especializado desde IntentRegistry (sin cadena de if/else)
    const { effectiveIntent, handler } = resolveIntentHandler({
      intent: triageResult.intent,
      mode,
      botConfig
    });

    const result = await handler({
      botConfig,
      bot,
      botId: botConfig.botId,
      sessionId: currentSessionId,
      session,
      message,
      history: conversationHistory,
      channel,
      mode,
      userContact,
      triageResult,
      intent: effectiveIntent,
      entities: triageResult.entities || {}
    });

    let reply = result?.reply || '';
    const action = result?.action || null;
    const actionData = result?.actionData || null;
    let interactiveOptions = result?.interactiveOptions || null;

    // 6. Evaluar triggers declarativos de menús interactivos si el handler no adjuntó opciones
    if (!interactiveOptions && reply) {
      interactiveOptions = BotConfigResolver.evaluateInteractiveTriggers({
        botConfig,
        reply,
        session,
        conversationHistory,
        triageResult
      });
    }

    // 7. Normalizar negritas nativas (*texto*) cuando el canal es WhatsApp
    if (channel === 'whatsapp' && reply) {
      const WhatsAppService = require('./WhatsAppService');
      reply = WhatsAppService.formatForWhatsApp(reply);
    }

    // 8. Persistir respuesta del asistente y registrar seguimiento automático
    await SessionLifecycle.saveAssistantReply({
      botId: botConfig.botId,
      sessionId: currentSessionId,
      reply,
      action,
      actionData,
      interactiveOptions
    });

    await SessionLifecycle.trackFollowUp({
      bot,
      session,
      sessionId: currentSessionId,
      channel,
      userContact,
      intent: triageResult.intent,
      action,
      actionData,
      entities: triageResult.entities || {},
      message
    });

    // Telemetría de embudo conversacional también en bots con flujo clásico (sin bot.flow activo)
    const AnalyticsService = require('./AnalyticsService');
    AnalyticsService.trackBotFlowTurn({
      botId: botConfig.botId,
      sessionId: currentSessionId,
      channel,
      trace: [],
      action: action || '',
      intent: effectiveIntent || triageResult.intent || ''
    }).catch(() => {});

    return {
      sessionId: currentSessionId,
      botId: botConfig.botId,
      reply,
      intent: triageResult.intent,
      action,
      actionData,
      interactiveOptions,
      quickSuggestions: BotConfigResolver.getSuggestionsForIntent(botConfig, effectiveIntent, mode)
    };
  }
}

module.exports = AgentOrchestratorService;
