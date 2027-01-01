// src/services/orchestrator/flow/ConversationalFlowEngine.js
/**
 * Orquestador puro del Motor de Flujos Conversacionales Declarativos.
 *
 * Diferencia clave frente a `PipelineService`:
 * - Soporta ejecución multi-turno con pausa (`WAIT_INPUT`) y reanudación en
 *   `session.metadata.flowState`, compartiendo estado con `CartStateService` y `pendingBooking`.
 * - Cero lógica de negocio ni `if (botId === ...)`: todo se delega a `ChatNodeRegistry`.
 * - Devuelve `flowTrace[]` con los pasos ejecutados en cada turno para transparencia total
 *   en el simulador y el panel visual.
 */
const ChatSessionRepository = require('../../../repositories/ChatSessionRepository');
const BotConfigResolver = require('../BotConfigResolver');
const { getChatNodeHandler } = require('./ChatNodeRegistry');
const { nowColombiaISO } = require('../../../utils/time');

const MAX_HOPS_PER_TURN = 15;

class ConversationalFlowEngine {
  static findNode(flow, nodeId) {
    if (!flow || !Array.isArray(flow.nodes) || !nodeId) return null;
    return flow.nodes.find((n) => n.id === nodeId) || null;
  }

  static findNodeByType(flow, type) {
    if (!flow || !Array.isArray(flow.nodes)) return null;
    return flow.nodes.find((n) => n.type === type && n.enabled !== false) || null;
  }

  static async persistFlowState(sessionId, flowState) {
    if (!sessionId) return;
    await ChatSessionRepository.updateMetadata(sessionId, { flowState }).catch((err) => {
      console.warn('[ConversationalFlowEngine] No se pudo guardar flowState:', err.message);
    });
  }

  /**
   * Ejecuta un turno conversacional recorriendo el grafo de `bot.flow`.
   * Devuelve `null` si el flujo no está habilitado o si el canal no está permitido en el trigger.
   */
  static async executeTurn({
    botConfig,
    bot,
    botId,
    session,
    sessionId,
    message,
    history = [],
    channel = 'web',
    mode = null,
    metadata = {},
    userContact = null
  }) {
    const useDraft = Boolean(metadata?.useDraftFlow);
    const rawFlow = useDraft
      ? botConfig?.draftFlow || bot?.draftFlow || botConfig?.flow || bot?.flow || null
      : botConfig?.flow || bot?.flow || null;
    const flow = useDraft && rawFlow ? { ...rawFlow, enabled: true } : rawFlow;
    if (!flow || !flow.enabled || !Array.isArray(flow.nodes) || flow.nodes.length === 0) {
      return null;
    }

    const prevState = session?.metadata?.flowState || {};
    const flowState = {
      flowVersion: flow.version || 1,
      currentNodeId: prevState.currentNodeId || null,
      greeted: Boolean(prevState.greeted),
      vars: { ...(prevState.vars || {}) },
      updatedAt: prevState.updatedAt || null
    };

    const interactiveReplyId = String(metadata?.interactiveReplyId || '').trim();
    const trace = [];
    const replyParts = [];
    let finalAction = null;
    let finalActionData = null;
    let finalInteractive = null;
    let finalIntent = 'FLOW';

    // 1. Validar siempre el nodo de entrada (CHANNEL_TRIGGER) para control de canal y trazabilidad
    const startNode = this.findNode(flow, flow.startNodeId) || flow.nodes[0];
    if (startNode?.type === 'CHANNEL_TRIGGER' && startNode.enabled !== false) {
      const allowedChannels = Array.isArray(startNode.config?.channels) ? startNode.config.channels : [];
      if (allowedChannels.length > 0 && !allowedChannels.includes(channel)) {
        return null;
      }
      trace.push({
        nodeId: startNode.id,
        type: startNode.type,
        label: startNode.label || 'Entrada',
        status: 'CONTINUE',
        channel,
        durationMs: 0
      });
    }

    // 2. Determinar el nodo inicial de este turno
    let currentNodeId = null;
    let isResuming = false;

    if (interactiveReplyId.startsWith('flow:goto:')) {
      const targetId = interactiveReplyId.replace('flow:goto:', '').trim();
      if (this.findNode(flow, targetId)) {
        currentNodeId = targetId;
        isResuming = false;
      }
    }

    if (!currentNodeId) {
      if (flowState.currentNodeId && this.findNode(flow, flowState.currentNodeId)) {
        currentNodeId = flowState.currentNodeId;
        isResuming = true;
      } else {
        currentNodeId =
          startNode?.type === 'CHANNEL_TRIGGER' ? startNode.next || flow.nodes[1]?.id || null : startNode?.id || null;
        isResuming = false;
      }
    }

    let hops = 0;
    let effectiveMessage = message;
    let effectiveReplyId = interactiveReplyId;

    while (currentNodeId && hops < MAX_HOPS_PER_TURN) {
      hops += 1;
      const node = this.findNode(flow, currentNodeId);
      if (!node) break;

      // Si un nodo está apagado por el dueño del bot, se salta limpiamente a `next`
      if (node.enabled === false) {
        trace.push({
          nodeId: node.id,
          type: node.type,
          label: node.label || node.id,
          status: 'SKIPPED',
          durationMs: 0
        });
        currentNodeId = node.next || null;
        isResuming = false;
        continue;
      }

      const handler = getChatNodeHandler(node.type);
      if (!handler) {
        console.warn(`[ConversationalFlowEngine] Tipo de nodo sin handler: ${node.type}`);
        currentNodeId = node.next || null;
        isResuming = false;
        continue;
      }

      const t0 = Date.now();
      const result = await handler({
        node,
        flow,
        flowState,
        isResuming,
        botConfig,
        bot,
        botId,
        session,
        sessionId,
        message: effectiveMessage,
        history,
        channel,
        mode,
        metadata: { ...metadata, interactiveReplyId: effectiveReplyId },
        userContact
      });
      const durationMs = Date.now() - t0;

      if (!result) {
        trace.push({
          nodeId: node.id,
          type: node.type,
          label: node.label || node.id,
          status: 'PASSTHROUGH',
          durationMs
        });
        currentNodeId = node.next || null;
        isResuming = false;
        continue;
      }

      if (result.varsPatch && typeof result.varsPatch === 'object') {
        flowState.vars = { ...flowState.vars, ...result.varsPatch };
      }
      if (result.markGreeted) {
        flowState.greeted = true;
      }
      if (result.reply) {
        replyParts.push(result.reply);
      }
      if (result.action) {
        finalAction = result.action;
      }
      if (result.actionData !== undefined && result.actionData !== null) {
        finalActionData = result.actionData;
      }
      if (result.interactiveOptions !== undefined) {
        finalInteractive = result.interactiveOptions;
      }
      if (result.intent) {
        finalIntent = result.intent;
      }

      trace.push({
        nodeId: node.id,
        type: node.type,
        label: node.label || node.id,
        status: result.status || 'CONTINUE',
        ...(result.traceDetail ? { detail: result.traceDetail } : {}),
        durationMs
      });

      if (result.status === 'WAIT_INPUT') {
        flowState.currentNodeId = result.resumeNodeId !== undefined ? result.resumeNodeId : node.id;
        flowState.updatedAt = nowColombiaISO();
        await this.persistFlowState(sessionId, flowState);
        break;
      }

      if (result.status === 'END') {
        const routerNode = this.findNodeByType(flow, 'ROUTER');
        flowState.currentNodeId = result.nextNodeId || routerNode?.id || null;
        flowState.updatedAt = nowColombiaISO();
        await this.persistFlowState(sessionId, flowState);
        break;
      }

      // status === 'CONTINUE'
      if (result.overrideMessage !== undefined) {
        effectiveMessage = result.overrideMessage;
      }
      if (result.overrideReplyId !== undefined) {
        effectiveReplyId = result.overrideReplyId;
      }
      currentNodeId = result.nextNodeId !== undefined ? result.nextNodeId : node.next || null;
      isResuming = false;

      if (!currentNodeId) {
        const routerNode = this.findNodeByType(flow, 'ROUTER');
        flowState.currentNodeId = routerNode?.id || null;
        flowState.updatedAt = nowColombiaISO();
        await this.persistFlowState(sessionId, flowState);
      }
    }

    let finalReply = replyParts.filter(Boolean).join('\n\n').trim();
    if (!finalReply) {
      return null;
    }

    if (channel === 'whatsapp') {
      const WhatsAppService = require('../../WhatsAppService');
      finalReply = WhatsAppService.formatForWhatsApp(finalReply);
    }

    const response = {
      sessionId,
      botId,
      reply: finalReply,
      intent: finalIntent,
      action: finalAction || 'FLOW_REPLY',
      actionData: {
        ...(finalActionData && typeof finalActionData === 'object' ? finalActionData : {}),
        flowNodeId: trace[trace.length - 1]?.nodeId || null
      },
      interactiveOptions: finalInteractive || null,
      quickSuggestions: BotConfigResolver.getSuggestionsForIntent(botConfig, finalIntent, mode),
      flowTrace: trace
    };

    // Registrar telemetría de embudo por nodo en ScraperLab-Analytics (omitir en modo borrador)
    if (!useDraft) {
      const AnalyticsService = require('../../AnalyticsService');
      AnalyticsService.trackBotFlowTurn({
        botId,
        sessionId,
        channel,
        trace,
        action: response.action,
        intent: response.intent
      }).catch(() => {});
    }

    return response;
  }
}

module.exports = ConversationalFlowEngine;
