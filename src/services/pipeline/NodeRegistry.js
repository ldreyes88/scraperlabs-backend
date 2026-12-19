// src/services/pipeline/NodeRegistry.js
/**
 * Registro central de tipos de nodos soportados por el motor de pipelines.
 * Permite agregar o reemplazar handlers sin modificar el orquestador central.
 */
const { handleTrigger, handleDataMapping, handleSaveResult } = require('./nodes/basicNodes');
const { handleAIPrompt } = require('./nodes/aiPromptNode');
const { handleApiRequest } = require('./nodes/apiRequestNode');
const { handleCondition } = require('./nodes/conditionNode');
const { handleScrapeSearch, handleScrapeDetail } = require('./nodes/scrapeNode');
const { handleSendEmail, handleDispatchNotification } = require('./nodes/notificationNode');
const HunterService = require('../hunter/HunterService');

const NODE_HANDLERS = {
  TRIGGER: handleTrigger,
  AI_PROMPT: handleAIPrompt,
  SCRAPE_SEARCH: handleScrapeSearch,
  SCRAPE_DETAIL: handleScrapeDetail,
  DATA_MAPPING: handleDataMapping,
  SAVE_RESULT: handleSaveResult,
  API_REQUEST: handleApiRequest,
  CONDITION: handleCondition,
  SEND_EMAIL: handleSendEmail,
  DISPATCH_NOTIFICATION: handleDispatchNotification,
  HUNTER_SCRAPING: (node, state) => HunterService.runHunterSearch(node, state),
  LIVE_HUNTER_SEARCH: (node, state) => HunterService.runHunterSearch(node, state),
  HUNTER_VERIFY_VARIANTS: (node, state) => HunterService.verifyVariants(node, state)
};

function getNodeHandler(type) {
  return NODE_HANDLERS[type] || null;
}

function registerNodeHandler(type, handler) {
  NODE_HANDLERS[type] = handler;
}

module.exports = {
  NODE_HANDLERS,
  getNodeHandler,
  registerNodeHandler
};
