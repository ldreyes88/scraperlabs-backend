// src/services/orchestrator/flow/nodes/ragAnswerNode.js
/**
 * Nodo RAG_ANSWER: responde dudas con `ScraperLab-BotKnowledge` + IA (o FAQs si la IA está apagada),
 * añade botones CTA configurables hacia la acción objetivo (reservar/comprar/cotizar)
 * y vuelve a pausar esperando la siguiente respuesta en `node.next` (normalmente `router`).
 */
const { handleKnowledge } = require('../../handlers/knowledgeHandler');
const { handleFlowOnly } = require('../../handlers/flowOnlyHandler');

async function handleRagAnswer({
  node,
  botConfig,
  bot,
  botId,
  sessionId,
  session,
  message,
  history = [],
  channel = 'web',
  userContact,
  isResuming
}) {
  if (isResuming) {
    return {
      status: 'CONTINUE',
      nextNodeId: node.next || null,
      traceDetail: 'Siguiente turno tras RAG -> vuelve al Router'
    };
  }

  const cfg = node.config || {};
  const aiEnabled = botConfig?.aiConfig?.enabled && botConfig?.aiConfig?.mode !== 'off';

  let res;
  if (aiEnabled) {
    const goalHint = cfg.goalHint ? String(cfg.goalHint).trim() : '';
    const enrichedBotConfig = goalHint
      ? {
          ...botConfig,
          bot: {
            ...bot,
            systemPrompt: `${bot.systemPrompt || ''}\n\nOBJETIVO DE ESTE PASO DEL FLUJO: ${goalHint}`.trim()
          }
        }
      : botConfig;

    res = await handleKnowledge({
      botConfig: enrichedBotConfig,
      bot: enrichedBotConfig.bot,
      botId,
      sessionId,
      session,
      message,
      history,
      channel,
      userContact,
      intent: 'INFO'
    });
  } else {
    res = await handleFlowOnly({
      botConfig,
      sessionId,
      message
    });
  }

  const ctaButtons = Array.isArray(cfg.ctaButtons) ? cfg.ctaButtons.filter((b) => b && b.title) : [];
  const interactiveOptions =
    res?.interactiveOptions ||
    (ctaButtons.length > 0
      ? {
          type: ctaButtons.length <= 3 ? 'buttons' : 'list',
          buttonLabel: 'Siguiente paso',
          sectionTitle: 'Continuar',
          items: ctaButtons.slice(0, 10).map((b, idx) => ({
            id: b.targetNode ? `flow:goto:${b.targetNode}` : b.id || `rag_cta_${idx}`,
            title: String(b.title).slice(0, ctaButtons.length <= 3 ? 20 : 24),
            value: b.value || b.title
          }))
        }
      : null);

  return {
    status: 'WAIT_INPUT',
    resumeNodeId: node.next || node.id,
    intent: 'INFO',
    action: res?.action || 'FLOW_RAG_ANSWER',
    actionData: res?.actionData || null,
    reply: res?.reply || '',
    interactiveOptions,
    traceDetail: aiEnabled ? 'RAG + IA (itera hacia Router)' : 'FAQs 0-tokens (itera hacia Router)'
  };
}

module.exports = { handleRagAnswer };
