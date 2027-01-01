// src/services/orchestrator/flow/nodes/greetingNode.js
/**
 * Nodo GREETING: saludo inicial configurable con botones rápidos.
 * Si `onlyFirstMessage` está activo y el cliente ya fue saludado (o ya tiene historial),
 * salta directo al siguiente nodo (`router`) sin repetir el saludo.
 */
const TemplateEngine = require('../../../pipeline/TemplateEngine');

const SIMPLE_GREETING_RE =
  /^((hola|holi|holaa+|buenas|buen dia|buen día|buenos dias|buenos días|buenas tardes|buenas noches|hey|hi|hello|saludos|que tal|qué tal)[\s,!?.¡¿]*){1,3}$/i;

function buildTemplateState({ bot, channel, userContact, flowState, message }) {
  const firstName = userContact?.name ? String(userContact.name).trim().split(/\s+/)[0] : '';
  return {
    bot: { name: bot?.name || bot?.botId || 'Asistente', botId: bot?.botId || '' },
    channel,
    message,
    user: {
      name: userContact?.name || '',
      firstName,
      phone: userContact?.phone || ''
    },
    vars: flowState?.vars || {}
  };
}

async function handleGreeting({
  node,
  flowState,
  isResuming,
  bot,
  channel,
  message,
  history = [],
  userContact
}) {
  const cfg = node.config || {};
  const onlyFirst = cfg.onlyFirstMessage !== false;

  // Si estamos reanudando porque el turno anterior envió el saludo, delegamos el mensaje actual al siguiente nodo
  if (isResuming) {
    return {
      status: 'CONTINUE',
      nextNodeId: node.next || null,
      traceDetail: 'Respuesta tras saludo -> continúa'
    };
  }

  // Si ya fue saludado (o ya hay historial) y no es un saludo limpio, avanzar al siguiente nodo sin repetir bienvenida
  const isCleanGreeting = SIMPLE_GREETING_RE.test(String(message || '').trim());
  if (onlyFirst && (flowState.greeted || (Array.isArray(history) && history.length > 0)) && !isCleanGreeting) {
    return {
      status: 'CONTINUE',
      nextNodeId: node.next || null,
      traceDetail: 'Ya saludado -> salta a decisión'
    };
  }

  // Si el usuario escribió directamente una consulta sustancial en el primer mensaje (no un saludo corto),
  // marcamos greeted y dejamos que el router responda directo para no hacerlo repetir
  if (!isCleanGreeting && String(message || '').trim().length > 18 && cfg.skipIfSubstantiveFirstMessage !== false) {
    return {
      status: 'CONTINUE',
      markGreeted: true,
      nextNodeId: node.next || null,
      traceDetail: 'Primer mensaje con consulta directa -> salta a decisión'
    };
  }

  const tplState = buildTemplateState({ bot, channel, userContact, flowState, message });
  const rawMsg =
    cfg.message ||
    bot?.branding?.welcomeMessage ||
    `¡Hola! Soy *${bot?.name || 'tu asistente'}* 👋 ¿En qué te puedo ayudar hoy?`;
  const reply = String(TemplateEngine.resolveTemplate(rawMsg, tplState));

  const buttons = Array.isArray(cfg.buttons) ? cfg.buttons.filter((b) => b && b.title) : [];
  const interactiveOptions =
    buttons.length > 0
      ? {
          type: buttons.length <= 3 ? 'buttons' : 'list',
          buttonLabel: 'Ver opciones',
          sectionTitle: String(bot?.name || 'Opciones').slice(0, 24),
          items: buttons.slice(0, 10).map((b, idx) => ({
            id: b.targetNode ? `flow:goto:${b.targetNode}` : b.id || `greet_btn_${idx}`,
            title: String(b.title).slice(0, buttons.length <= 3 ? 20 : 24),
            ...(b.description ? { description: String(b.description).slice(0, 60) } : {}),
            value: b.value || b.title
          }))
        }
      : null;

  return {
    status: 'WAIT_INPUT',
    resumeNodeId: node.next || node.id,
    markGreeted: true,
    intent: 'GREETING',
    action: 'FLOW_GREETING',
    reply,
    interactiveOptions,
    traceDetail: `Saludo enviado (${buttons.length} botones)`
  };
}

module.exports = { handleGreeting };
