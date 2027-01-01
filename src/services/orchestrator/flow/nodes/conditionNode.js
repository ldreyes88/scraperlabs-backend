// src/services/orchestrator/flow/nodes/conditionNode.js
/**
 * Nodo CONDITION: evalúa reglas condicionales sin código reutilizando `TemplateEngine`.
 */
const TemplateEngine = require('../../../pipeline/TemplateEngine');

async function handleCondition({ node, flowState, bot, channel, message, userContact }) {
  const cfg = node.config || {};
  const state = {
    channel,
    message,
    bot: { name: bot?.name || '', botId: bot?.botId || '' },
    user: userContact || {},
    vars: flowState?.vars || {}
  };

  if (Array.isArray(node.branches) && node.branches.length > 0) {
    const target = TemplateEngine.evaluateBranches(node.branches, state);
    if (target) {
      return {
        status: 'CONTINUE',
        nextNodeId: target,
        traceDetail: `Branch coincidió -> ${target}`
      };
    }
  }

  const passed = TemplateEngine.evaluateConditionRule(cfg, state);
  const nextNodeId = passed ? node.onTrue || node.next || null : node.onFalse || node.next || null;

  return {
    status: 'CONTINUE',
    nextNodeId,
    traceDetail: `Condición = ${passed ? 'TRUE' : 'FALSE'} -> ${nextNodeId || 'FIN'}`
  };
}

module.exports = { handleCondition };
