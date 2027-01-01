// src/services/orchestrator/flow/nodes/runPipelineNode.js
/**
 * Nodo RUN_PIPELINE: puente directo hacia `ScraperLab-Pipelines` (`PipelineService`).
 * Permite disparar pipelines de scraping, CRM, notificaciones o APIs externas desde
 * cualquier punto del flujo conversacional y guardar el resultado en `vars.<outputKey>`.
 */
const PipelineService = require('../../../PipelineService');
const TemplateEngine = require('../../../pipeline/TemplateEngine');

async function handleRunPipeline({ node, flowState, bot, botId, channel, message, userContact, sessionId }) {
  const cfg = node.config || {};
  const pipelineId = String(cfg.pipelineId || '').trim();
  const outputKey = String(cfg.outputKey || 'pipelineResult').trim();
  const isSync = cfg.isSync !== false;

  if (!pipelineId) {
    return {
      status: 'CONTINUE',
      nextNodeId: node.next || null,
      traceDetail: 'Sin pipelineId configurado -> continúa'
    };
  }

  const tplState = {
    bot: { botId, name: bot?.name || '' },
    channel,
    message,
    sessionId,
    user: userContact || {},
    vars: flowState?.vars || {}
  };

  const resolvedInput = cfg.inputMapping
    ? TemplateEngine.resolveTemplate(cfg.inputMapping, tplState)
    : {
        botId,
        sessionId,
        channel,
        message,
        vars: flowState?.vars || {}
      };

  try {
    if (isSync) {
      const execState = await PipelineService.execute(pipelineId, resolvedInput, null, {
        clientId: bot?.clientId || 'scraperlabs',
        trigger: 'bot_flow'
      });
      const output = execState?.output || execState?.nodes || {};
      const replyTemplate = cfg.replyTemplate
        ? String(
            TemplateEngine.resolveTemplate(cfg.replyTemplate, {
              ...tplState,
              vars: { ...tplState.vars, [outputKey]: output }
            })
          )
        : '';

      return {
        status: replyTemplate && cfg.waitAfterReply ? 'WAIT_INPUT' : 'CONTINUE',
        nextNodeId: node.next || null,
        resumeNodeId: node.next || null,
        ...(replyTemplate ? { reply: replyTemplate } : {}),
        varsPatch: { [outputKey]: output },
        traceDetail: `Pipeline "${pipelineId}" ejecutado (sync)`
      };
    }

    const processId = await PipelineService.start(pipelineId, resolvedInput, {
      isSync: false,
      clientId: bot?.clientId || 'scraperlabs',
      trigger: 'bot_flow'
    });

    return {
      status: 'CONTINUE',
      nextNodeId: node.next || null,
      varsPatch: { [`${outputKey}ProcessId`]: processId },
      traceDetail: `Pipeline "${pipelineId}" disparado (async: ${processId})`
    };
  } catch (err) {
    console.warn(`[RunPipelineNode] Error ejecutando pipeline "${pipelineId}":`, err.message);
    return {
      status: 'CONTINUE',
      nextNodeId: node.onError || node.next || null,
      varsPatch: { [`${outputKey}Error`]: err.message },
      traceDetail: `Error en pipeline "${pipelineId}" -> continúa`
    };
  }
}

module.exports = { handleRunPipeline };
