// src/services/orchestrator/flow/nodes/routerNode.js
/**
 * Nodo ROUTER: determina a qué rama del flujo ir.
 * 1. Evalúa reglas deterministas por botón o palabras clave (0 tokens / 0 ms).
 * 2. Si `useAI` está activo y el bot tiene IA habilitada, usa `IntentRouter.routeIntent`
 *    y compara contra las intenciones configuradas en `rules[]`.
 * 3. Si nada coincide, cae a `config.defaultNext` (usualmente `rag_loop`).
 */
const IntentRouter = require('../../IntentRouter');

const normalize = (str = '') =>
  String(str || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();

async function handleRouter({
  node,
  flow,
  botConfig,
  session,
  message,
  history = [],
  mode = null,
  metadata = {}
}) {
  const cfg = node.config || {};
  const rules = Array.isArray(cfg.rules) ? cfg.rules : [];
  const defaultNext = cfg.defaultNext || node.next || null;
  const replyId = String(metadata?.interactiveReplyId || '').trim();
  const normMsg = normalize(message);

  // 0. Botones de módulos nativos (`ord:*` o `bk:*`) van directo a su ACTION_MODULE correspondiente
  if (replyId.startsWith('ord:')) {
    const orderNode = (flow.nodes || []).find((n) => n.type === 'ACTION_MODULE' && n.config?.module === 'order');
    if (orderNode) {
      return {
        status: 'CONTINUE',
        nextNodeId: orderNode.id,
        intent: 'ORDER',
        traceDetail: 'Botón nativo de pedido -> acción pedido'
      };
    }
  }
  if (replyId.startsWith('bk:')) {
    const bookingNode = (flow.nodes || []).find((n) => n.type === 'ACTION_MODULE' && n.config?.module === 'booking');
    if (bookingNode) {
      return {
        status: 'CONTINUE',
        nextNodeId: bookingNode.id,
        intent: 'BOOKING',
        traceDetail: 'Botón nativo de cita -> acción citas'
      };
    }
  }

  // 1. Reglas deterministas por keywords (0 tokens)
  for (const rule of rules) {
    if (!rule || !rule.next) continue;
    const keywords = Array.isArray(rule.keywords) ? rule.keywords : [];
    const matchedKw = keywords.find((kw) => {
      const nkw = normalize(kw);
      return nkw && normMsg.includes(nkw);
    });
    if (matchedKw) {
      return {
        status: 'CONTINUE',
        nextNodeId: rule.next,
        intent: Array.isArray(rule.intents) && rule.intents[0] ? rule.intents[0] : 'RULE_MATCH',
        varsPatch: {
          lastIntent: Array.isArray(rule.intents) && rule.intents[0] ? rule.intents[0] : 'RULE_MATCH',
          matchedRule: rule.id || rule.label || matchedKw
        },
        traceDetail: `Regla "${rule.label || matchedKw}" (0 tokens)`
      };
    }
  }

  // 2. Clasificación con IA (si el nodo y el bot permiten IA)
  const canUseAI = cfg.useAI !== false && botConfig?.aiConfig?.enabled && botConfig?.aiConfig?.mode !== 'off';
  if (canUseAI) {
    try {
      const triage = await IntentRouter.routeIntent(message, history, botConfig, mode, session);
      const detectedIntent = triage?.intent || 'INFO';

      // Si es restringido, respondemos de inmediato con el guardrail configurado
      if (detectedIntent === 'RESTRICTED') {
        return {
          status: 'WAIT_INPUT',
          resumeNodeId: node.id,
          intent: 'RESTRICTED',
          action: 'RESTRICTED_TOPIC',
          reply: botConfig.restrictedReply,
          traceDetail: 'Guardrail de seguridad activado'
        };
      }

      const matchedRule = rules.find(
        (r) => r && r.next && Array.isArray(r.intents) && r.intents.includes(detectedIntent)
      );

      if (matchedRule) {
        return {
          status: 'CONTINUE',
          nextNodeId: matchedRule.next,
          intent: detectedIntent,
          varsPatch: {
            lastIntent: detectedIntent,
            lastEntities: triage?.entities || {}
          },
          traceDetail: `IA detectó ${detectedIntent} -> ${matchedRule.label || matchedRule.next}`
        };
      }

      return {
        status: 'CONTINUE',
        nextNodeId: defaultNext,
        intent: detectedIntent,
        varsPatch: {
          lastIntent: detectedIntent,
          lastEntities: triage?.entities || {}
        },
        traceDetail: `IA detectó ${detectedIntent} -> ruta por defecto`
      };
    } catch (err) {
      console.warn('[RouterNode] Falló clasificación IA, usando ruta por defecto:', err.message);
    }
  }

  return {
    status: 'CONTINUE',
    nextNodeId: defaultNext,
    intent: 'INFO',
    traceDetail: 'Ruta por defecto'
  };
}

module.exports = { handleRouter };
