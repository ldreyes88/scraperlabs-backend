// src/services/orchestrator/FlowRegistry.js
/**
 * Registro declarativo de flujos pre-IA / deterministas (0 tokens).
 *
 * Permite enchufar o desactivar flujos guiados (`order_flow`, `faq_flow`, y futuros
 * como `booking_flow`) sin agregar `if` en `AgentOrchestratorService.js`.
 * Respeta `botConfig.aiConfig.mode` (`off` | `hybrid` | `full`).
 */
const OrderFlowService = require('../OrderFlowService');
const BookingFlowService = require('../BookingFlowService');
const ConversationalFlowEngine = require('./flow/ConversationalFlowEngine');
const SessionLifecycle = require('./SessionLifecycle');
const BotConfigResolver = require('./BotConfigResolver');
const { handleFlowOnly } = require('./handlers/flowOnlyHandler');

const REGISTERED_FLOWS = [];

function registerFlow({ id, priority = 50, shouldRun, execute }) {
  const existingIdx = REGISTERED_FLOWS.findIndex((f) => f.id === id);
  const entry = { id, priority, shouldRun, execute };
  if (existingIdx >= 0) {
    REGISTERED_FLOWS[existingIdx] = entry;
  } else {
    REGISTERED_FLOWS.push(entry);
  }
  REGISTERED_FLOWS.sort((a, b) => a.priority - b.priority);
}

// 0. Motor de Flujo Conversacional Declarativo por Nodos (`bot.flow.enabled === true` o borrador en simulador)
registerFlow({
  id: 'conversational_flow',
  priority: 5,
  shouldRun: ({ botConfig, metadata }) => {
    if (metadata?.useDraftFlow && botConfig?.draftFlow?.nodes?.length > 0) return true;
    return Boolean(botConfig?.flow?.enabled);
  },
  execute: async (ctx) => {
    const flowRes = await ConversationalFlowEngine.executeTurn(ctx);
    if (!flowRes) return null;

    await SessionLifecycle.saveAssistantReply({
      botId: ctx.botId,
      sessionId: ctx.sessionId,
      reply: flowRes.reply,
      action: flowRes.action,
      actionData: flowRes.actionData,
      interactiveOptions: flowRes.interactiveOptions || null
    });

    // Solo exponer flowTrace cuando el simulador/panel lo solicita o en modo diagnóstico
    if (!ctx.metadata?.includeTrace) {
      delete flowRes.flowTrace;
    }

    return flowRes;
  }
});

// 1. Flujo híbrido determinista de pedidos (0ms / $0 tokens en botones y pasos guiados)
registerFlow({
  id: 'order_flow',
  priority: 10,
  shouldRun: ({ botConfig }) => {
    if (!BotConfigResolver.hasCapability(botConfig, 'catalog')) return false;
    const orderFlowCfg = botConfig.commerceProfile?.orderFlow || {};
    if (!orderFlowCfg.enabled) return false;
    if (botConfig.aiConfig?.mode === 'full' && !orderFlowCfg.forceInFullAI) return false;
    return true;
  },
  execute: async ({ botConfig, session, sessionId, message, userContact, channel, metadata }) => {
    const { bot, botId } = botConfig;
    const orderFlowRes = await OrderFlowService.tryHandle({
      message,
      bot,
      botConfig,
      session,
      userContact,
      channel,
      sessionId,
      interactiveReplyId: metadata?.interactiveReplyId || ''
    });

    if (!orderFlowRes) return null;

    await SessionLifecycle.saveAssistantReply({
      botId,
      sessionId,
      reply: orderFlowRes.reply,
      action: orderFlowRes.action,
      actionData: orderFlowRes.actionData,
      interactiveOptions: orderFlowRes.interactiveOptions || null
    });

    return {
      sessionId,
      botId,
      reply: orderFlowRes.reply,
      intent: 'ORDER',
      action: orderFlowRes.action,
      actionData: orderFlowRes.actionData || null,
      interactiveOptions: orderFlowRes.interactiveOptions || null,
      quickSuggestions: BotConfigResolver.getSuggestionsForIntent(botConfig, 'ORDER')
    };
  }
});

// 2. Flujo híbrido determinista de citas (0ms / $0 tokens en pasos guiados; habilita citas en Plan Starter sin IA)
registerFlow({
  id: 'booking_flow',
  priority: 15,
  shouldRun: ({ botConfig }) => {
    if (!BotConfigResolver.hasCapability(botConfig, 'appointments')) return false;
    const bookingProfile = BookingFlowService.resolveProfile(botConfig.bot);
    if (!bookingProfile.enabled) return false;
    if (botConfig.aiConfig?.mode === 'full' && !bookingProfile.forceInFullAI) return false;
    return true;
  },
  execute: async ({ botConfig, session, sessionId, message, userContact, channel, metadata }) => {
    const { bot, botId } = botConfig;
    const bookingRes = await BookingFlowService.tryHandle({
      message,
      bot,
      session,
      userContact,
      channel,
      sessionId,
      interactiveReplyId: metadata?.interactiveReplyId || ''
    });

    if (!bookingRes) return null;

    await SessionLifecycle.saveAssistantReply({
      botId,
      sessionId,
      reply: bookingRes.reply,
      action: bookingRes.action,
      actionData: bookingRes.actionData,
      interactiveOptions: bookingRes.interactiveOptions || null
    });

    return {
      sessionId,
      botId,
      reply: bookingRes.reply,
      intent: 'BOOKING',
      action: bookingRes.action,
      actionData: bookingRes.actionData || null,
      interactiveOptions: bookingRes.interactiveOptions || null,
      quickSuggestions: BotConfigResolver.getSuggestionsForIntent(botConfig, 'BOOKING')
    };
  }
});

// 3. Flujo determinista sin IA (Plan Free / Starter con `aiConfig.mode === 'off'`)
registerFlow({
  id: 'faq_flow',
  priority: 90,
  shouldRun: ({ botConfig }) =>
    !botConfig.aiConfig?.enabled || botConfig.aiConfig?.mode === 'off',
  execute: async ({ botConfig, sessionId, message }) =>
    handleFlowOnly({ botConfig, sessionId, message })
});

async function tryExecutePreFlows(ctx) {
  for (const flow of REGISTERED_FLOWS) {
    if (!flow.shouldRun(ctx)) continue;
    try {
      const response = await flow.execute(ctx);
      if (response) {
        return { handled: true, flowId: flow.id, response };
      }
    } catch (err) {
      console.warn(`[FlowRegistry] Advertencia en flujo "${flow.id}" (continuando):`, err.message);
    }
  }
  return { handled: false, flowId: null, response: null };
}

module.exports = {
  REGISTERED_FLOWS,
  registerFlow,
  tryExecutePreFlows
};
