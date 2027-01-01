// src/services/orchestrator/flow/ChatNodeRegistry.js
/**
 * Registro central y enchufable de nodos para el Motor de Flujos Conversacionales.
 * Mismo principio Open/Closed que `src/services/pipeline/NodeRegistry.js`:
 * agregar un nuevo tipo de bloque conversacional no requiere modificar el motor.
 */
const { handleChannelTrigger } = require('./nodes/triggerNode');
const { handleGreeting } = require('./nodes/greetingNode');
const { handleRouter } = require('./nodes/routerNode');
const { handleCatalogShowcase } = require('./nodes/catalogShowcaseNode');
const { handleRagAnswer } = require('./nodes/ragAnswerNode');
const { handleAskInput } = require('./nodes/askInputNode');
const { handleSendMessage } = require('./nodes/sendMessageNode');
const { handleCondition } = require('./nodes/conditionNode');
const { handleActionModule } = require('./nodes/actionModuleNode');
const { handleRunPipeline } = require('./nodes/runPipelineNode');
const { NODE_CATALOG } = require('./BotFlowCompiler');

const CHAT_NODE_HANDLERS = {
  CHANNEL_TRIGGER: handleChannelTrigger,
  GREETING: handleGreeting,
  ROUTER: handleRouter,
  SHOW_CATALOG: handleCatalogShowcase,
  RAG_ANSWER: handleRagAnswer,
  ASK_INPUT: handleAskInput,
  SEND_MESSAGE: handleSendMessage,
  CONDITION: handleCondition,
  ACTION_MODULE: handleActionModule,
  RUN_PIPELINE: handleRunPipeline
};

function getChatNodeHandler(type) {
  return CHAT_NODE_HANDLERS[String(type || '').toUpperCase()] || null;
}

function registerChatNodeHandler(type, handler) {
  CHAT_NODE_HANDLERS[String(type || '').toUpperCase()] = handler;
}

function listChatNodeCatalog() {
  return NODE_CATALOG;
}

module.exports = {
  CHAT_NODE_HANDLERS,
  getChatNodeHandler,
  registerChatNodeHandler,
  listChatNodeCatalog
};
