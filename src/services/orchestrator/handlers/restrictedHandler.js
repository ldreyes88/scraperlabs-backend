// src/services/orchestrator/handlers/restrictedHandler.js
/**
 * Handler de guardrail estricto para consultas fuera de dominio,
 * intentos de jailbreak o consultas de arquitectura interna.
 */
async function handleRestricted({ botConfig }) {
  return {
    reply: botConfig.restrictedReply,
    action: 'RESTRICTED_QUERY',
    actionData: { reason: 'restricted_or_off_topic' },
    interactiveOptions: null
  };
}

module.exports = { handleRestricted };
