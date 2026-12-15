// src/services/pipeline/nodes/basicNodes.js
const { v4: uuidv4 } = require('uuid');
const { resolveTemplate } = require('../TemplateEngine');

async function handleTrigger(node, state) {
  return state.input;
}

async function handleDataMapping(node, state) {
  const { mapping } = node.config;
  const result = {};

  for (const [key, template] of Object.entries(mapping)) {
    result[key] = resolveTemplate(template, state);
  }

  return result;
}

async function handleSaveResult(node, state, pipeline) {
  const { dataTemplate } = node.config;
  const dataToSave = resolveTemplate(dataTemplate, state);

  const item = {
    resultId: uuidv4(),
    pipelineId: pipeline?.pipelineId || 'unknown',
    data: dataToSave,
    timestamp: new Date().toISOString()
  };

  console.log(`[SAVE_RESULT] Guardando resultado:`, JSON.stringify(item, null, 2));
  return { success: true, resultId: item.resultId };
}

module.exports = {
  handleTrigger,
  handleDataMapping,
  handleSaveResult
};
