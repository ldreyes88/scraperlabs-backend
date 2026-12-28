// src/services/orchestrator/IntentRegistry.js
/**
 * Registro central de handlers por intención del orquestador de agentes.
 * Mismo patrón desacoplado que `src/services/pipeline/NodeRegistry.js`:
 * permite agregar nuevas intenciones o capacidades sin engrosar `AgentOrchestratorService.js`.
 */
const BotConfigResolver = require('./BotConfigResolver');
const { handleRestricted } = require('./handlers/restrictedHandler');
const { handleWhatsAppHandoff } = require('./handlers/whatsappHandoffHandler');
const { handleBooking } = require('./handlers/bookingHandler');
const { handleCatalog } = require('./handlers/catalogHandler');
const { handleLead } = require('./handlers/leadHandler');
const { handleKnowledge } = require('./handlers/knowledgeHandler');
const { handleLiveProductSearch, handleGiftAdvisor } = require('./handlers/liveCommerceHandler');

const INTENT_HANDLERS = {
  RESTRICTED: handleRestricted,
  WHATSAPP: handleWhatsAppHandoff,
  GIFT_ADVICE: handleGiftAdvisor,
  PRODUCT: handleLiveProductSearch,
  BOOKING: handleBooking,
  CATALOG: handleCatalog,
  ORDER: handleCatalog,
  LEAD: handleLead,
  INFO: handleKnowledge,
  OFERTY_INFO: handleKnowledge,
  GREETING: handleKnowledge
};

/**
 * Capacidad requerida para ejecutar ciertos handlers especializados.
 * Si el bot no declara esa capability, cae automáticamente a `handleKnowledge`.
 */
const INTENT_CAPABILITY_REQUIREMENTS = {
  PRODUCT: 'live_price_compare',
  GIFT_ADVICE: 'gift_advisor',
  BOOKING: 'appointments',
  CATALOG: 'catalog',
  ORDER: 'catalog'
};

function registerIntentHandler(intent, handler, requiredCapability = null) {
  INTENT_HANDLERS[intent] = handler;
  if (requiredCapability) {
    INTENT_CAPABILITY_REQUIREMENTS[intent] = requiredCapability;
  }
}

function resolveIntentHandler({ intent, mode = null, botConfig }) {
  if (mode === 'gift_advisor') {
    return {
      effectiveIntent: 'GIFT_ADVICE',
      handler: INTENT_HANDLERS.GIFT_ADVICE || handleKnowledge
    };
  }

  const requiredCap = INTENT_CAPABILITY_REQUIREMENTS[intent];
  if (requiredCap && !BotConfigResolver.hasCapability(botConfig, requiredCap)) {
    return {
      effectiveIntent: intent,
      handler: handleKnowledge
    };
  }

  return {
    effectiveIntent: intent,
    handler: INTENT_HANDLERS[intent] || handleKnowledge
  };
}

module.exports = {
  INTENT_HANDLERS,
  INTENT_CAPABILITY_REQUIREMENTS,
  registerIntentHandler,
  resolveIntentHandler
};
