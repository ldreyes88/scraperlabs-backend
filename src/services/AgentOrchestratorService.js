// src/services/AgentOrchestratorService.js
/**
 * Orquestador puro del motor conversacional multi-agente.
 * Responsabilidades:
 * - Resolución declarativa del bot y sus capabilities (`BotConfigResolver`)
 * - Ciclo de vida de sesión, Human Takeover, persistencia y follow-ups (`SessionLifecycle`)
 * - Flujo determinista 0-tokens para pedidos (`OrderFlowService`) y modo sin IA (`flowOnlyHandler`)
 * - Clasificación de intención (`IntentRouter`) y despacho por registro (`IntentRegistry`)
 *
 * Toda la lógica específica por intención/capacidad vive aislada en `src/services/orchestrator/`.
 * Nunca se hardcodean ramas por `botId` en este motor.
 */
const { v4: uuidv4 } = require('uuid');
const OrderFlowService = require('./OrderFlowService');
const BotConfigResolver = require('./orchestrator/BotConfigResolver');
const SessionLifecycle = require('./orchestrator/SessionLifecycle');
const IntentRouter = require('./orchestrator/IntentRouter');
const { resolveIntentHandler } = require('./orchestrator/IntentRegistry');
const { handleFlowOnly } = require('./orchestrator/handlers/flowOnlyHandler');

class AgentOrchestratorService {
  /**
   * Procesa un mensaje de usuario a través del orquestador multi-agente.
   */
  static async processMessage({
    botId = 'scrapy',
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

    // 1. Resolver configuración declarativa del bot (DynamoDB + template)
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

    // 3. Flujo híbrido determinista de pedidos (0ms / $0 tokens en botones y pasos guiados)
    if (BotConfigResolver.hasCapability(botConfig, 'catalog')) {
      try {
        const orderFlowRes = await OrderFlowService.tryHandle({
          message,
          bot,
          session,
          userContact,
          channel,
          sessionId: currentSessionId,
          interactiveReplyId: metadata?.interactiveReplyId || ''
        });

        if (orderFlowRes) {
          await SessionLifecycle.saveAssistantReply({
            botId: botConfig.botId,
            sessionId: currentSessionId,
            reply: orderFlowRes.reply,
            action: orderFlowRes.action,
            actionData: orderFlowRes.actionData,
            interactiveOptions: orderFlowRes.interactiveOptions || null
          });

          return {
            sessionId: currentSessionId,
            botId: botConfig.botId,
            reply: orderFlowRes.reply,
            intent: 'ORDER',
            action: orderFlowRes.action,
            actionData: orderFlowRes.actionData || null,
            interactiveOptions: orderFlowRes.interactiveOptions || null,
            quickSuggestions: bot.branding?.quickSuggestions || []
          };
        }
      } catch (flowErr) {
        console.warn('[Orchestrator] Advertencia en OrderFlowService (continuando con IA):', flowErr.message);
      }
    }

    // 4. Modo sin IA (Plan Starter / Flujos Básicos)
    if (bot.aiEnabled === false) {
      return handleFlowOnly({
        botConfig,
        sessionId: currentSessionId,
        message
      });
    }

    // 5. Router Agent: Guardrails + Atajos 0-tokens + Clasificador composicional por capabilities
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

    // 6. Despacho al handler especializado desde IntentRegistry (sin cadena de if/else)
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

    // 7. Evaluar triggers declarativos de menús interactivos si el handler no adjuntó opciones
    if (!interactiveOptions && reply) {
      interactiveOptions = BotConfigResolver.evaluateInteractiveTriggers({
        botConfig,
        reply,
        session,
        conversationHistory,
        triageResult
      });
    }

    // 8. Normalizar negritas nativas (*texto*) cuando el canal es WhatsApp
    if (channel === 'whatsapp' && reply) {
      const WhatsAppService = require('./WhatsAppService');
      reply = WhatsAppService.formatForWhatsApp(reply);
    }

    // 9. Persistir respuesta del asistente y registrar seguimiento automático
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
