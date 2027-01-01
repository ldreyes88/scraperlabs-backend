// src/services/orchestrator/flow/nodes/triggerNode.js
/**
 * Nodo CHANNEL_TRIGGER: punto de entrada del flujo (WhatsApp / Web).
 */
async function handleChannelTrigger({ node, channel }) {
  const allowedChannels = Array.isArray(node.config?.channels) ? node.config.channels : [];
  if (allowedChannels.length > 0 && !allowedChannels.includes(channel)) {
    return null;
  }

  return {
    status: 'CONTINUE',
    nextNodeId: node.next || null,
    varsPatch: {
      channel
    },
    traceDetail: `Canal: ${channel}`
  };
}

module.exports = { handleChannelTrigger };
