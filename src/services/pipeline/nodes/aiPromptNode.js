// src/services/pipeline/nodes/aiPromptNode.js
const AIService = require('../../AIService');
const CatalogRAGService = require('../../CatalogRAGService');
const { resolveTemplate } = require('../TemplateEngine');

async function handleAIPrompt(node, state) {
  const { promptTemplate, model, config, isJson = false, useCatalogRAG = false } = node.config;
  const isCatalogNode =
    useCatalogRAG ||
    node.id === 'gemini_cataloger' ||
    (typeof promptTemplate === 'string' && promptTemplate.includes('{{rag.'));

  // Inyectar contexto RAG de catálogo (fuente única: BotKnowledge + catálogo en vivo de Oferty)
  if (isCatalogNode) {
    const ragNodeOutput =
      state.nodes?.rag_search?.data ||
      state.nodes?.Rag_Search?.data ||
      null;

    const ragBundle = await CatalogRAGService.buildFullRAGContext({
      query: state.input?.product_family_name || state.input?.query || '',
      brand: state.input?.candidate_brand || state.input?.brand || '',
      category: state.input?.candidate_category || state.input?.category || '',
      liveData: ragNodeOutput
    });

    state.rag = {
      catalog_rules: ragBundle.rulesText,
      catalog_examples: ragBundle.livePromptSection,
      catalog_context: ragBundle.combinedContext
    };
  }

  const prompt = resolveTemplate(promptTemplate, state);
  const execCtx = state.executionContext || {};
  const telemetry = {
    clientId: execCtx.clientId || 'scraperlabs',
    userId: execCtx.userId || 'system',
    userEmail: execCtx.userEmail || '',
    resourceType: 'pipeline',
    resourceId: execCtx.pipelineId || node.id || 'pipeline',
    resourceName: execCtx.pipelineName || execCtx.pipelineId || 'Pipeline IA',
    operation: node.id || 'ai_prompt'
  };

  if (isJson) {
    const result = await AIService.generateJSON(prompt, model, config, telemetry);
    if (isCatalogNode && result && typeof result === 'object' && result.family) {
      return CatalogRAGService.enforceCatalogStandards(result);
    }
    return result;
  }

  return await AIService.generateContent(prompt, model, config, telemetry);
}

module.exports = { handleAIPrompt };
