// src/services/orchestrator/flow/nodes/sendMessageNode.js
/**
 * Nodo SEND_MESSAGE: envía un mensaje determinista (0 tokens IA) con texto,
 * enlace/imagen/PDF opcional (`mediaUrl`) y botones opcionales.
 * - Si `waitForInput: true`, pausa esperando respuesta en `node.next || node.id`.
 * - Si `waitForInput: false` (default), continúa al siguiente nodo en el mismo turno.
 */
const TemplateEngine = require('../../../pipeline/TemplateEngine');

async function handleSendMessage({ node, flowState, isResuming, bot, channel, message, userContact }) {
  if (isResuming) {
    return {
      status: 'CONTINUE',
      nextNodeId: node.next || null,
      traceDetail: 'Continúa tras mensaje informativo'
    };
  }

  const cfg = node.config || {};
  const tplState = {
    bot: { name: bot?.name || bot?.botId || 'Asistente', botId: bot?.botId || '' },
    channel,
    message,
    user: userContact || {},
    vars: flowState?.vars || {}
  };

  const textPart = cfg.message ? String(TemplateEngine.resolveTemplate(cfg.message, tplState)).trim() : '';
  const mediaUrl = cfg.mediaUrl ? String(TemplateEngine.resolveTemplate(cfg.mediaUrl, tplState)).trim() : '';
  const mediaLabel = cfg.mediaLabel ? String(cfg.mediaLabel).trim() : 'Ver recurso';

  const parts = [];
  if (textPart) parts.push(textPart);
  if (mediaUrl) {
    parts.push(`📎 *${mediaLabel}:* ${mediaUrl}`);
  }

  const reply = parts.join('\n\n').trim();
  const waitForInput = Boolean(cfg.waitForInput);

  return {
    status: waitForInput ? 'WAIT_INPUT' : 'CONTINUE',
    nextNodeId: node.next || null,
    resumeNodeId: node.next || node.id,
    action: 'FLOW_SEND_MESSAGE',
    ...(mediaUrl ? { actionData: { mediaUrl, mediaLabel } } : {}),
    ...(reply ? { reply } : {}),
    traceDetail: mediaUrl ? 'Mensaje + recurso enviado' : 'Mensaje enviado (0 tokens)'
  };
}

module.exports = { handleSendMessage };
