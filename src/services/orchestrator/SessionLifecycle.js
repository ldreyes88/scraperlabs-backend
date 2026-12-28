// src/services/orchestrator/SessionLifecycle.js
/**
 * Gestiona el ciclo de vida de la sesión conversacional en DynamoDB:
 * - Creación / enriquecimiento de datos de contacto
 * - Hidratación automática del historial para memoria contextual
 * - Detección de Human Takeover (silencia la IA cuando un asesor humano controla el chat)
 * - Persistencia de respuestas del asistente y métricas
 * - Seguimiento automático post-conversación (FollowUpService)
 */
const BotRepository = require('../../repositories/BotRepository');
const ChatSessionRepository = require('../../repositories/ChatSessionRepository');
const FollowUpService = require('../FollowUpService');

class SessionLifecycle {
  static async loadAndRecordUserMessage({
    bot,
    botId,
    sessionId,
    message,
    history = [],
    channel = 'web',
    metadata = {},
    userContact = null
  }) {
    let conversationHistory = Array.isArray(history) && history.length > 0 ? [...history] : [];
    let session = null;

    try {
      session = await ChatSessionRepository.getById(sessionId);
      if (!session) {
        const initialLeadData = userContact
          ? {
              name: userContact.name || userContact.username || null,
              phone: userContact.phone || null,
              username: userContact.username || null,
              userId: userContact.userId || null,
              canal: channel,
              origin: channel === 'whatsapp' ? 'WhatsApp Direct' : 'Web Widget'
            }
          : null;

        session = await ChatSessionRepository.create({
          sessionId,
          botId,
          clientId: bot.clientId || 'scraperlab',
          channel,
          leadData: initialLeadData,
          metadata: { ...metadata, ...(userContact || {}) }
        });
        BotRepository.incrementMetric(botId, 'totalConversations').catch(() => {});
      } else {
        if (userContact && (!session.leadData?.phone || !session.leadData?.name)) {
          const enrichLead = {};
          if (userContact.phone && !session.leadData?.phone) enrichLead.phone = userContact.phone;
          if ((userContact.name || userContact.username) && !session.leadData?.name) {
            enrichLead.name = userContact.name || userContact.username;
          }
          if (userContact.username) enrichLead.username = userContact.username;
          if (userContact.userId) enrichLead.userId = userContact.userId;

          if (Object.keys(enrichLead).length > 0) {
            ChatSessionRepository.updateLead(sessionId, enrichLead).catch(() => {});
          }
        }

        if (Array.isArray(session.messages) && session.messages.length > 0 && conversationHistory.length === 0) {
          conversationHistory = session.messages.slice(-10).map((m) => ({
            role: m.role,
            content: m.content,
            ...(m.interactiveOptions ? { interactiveOptions: m.interactiveOptions } : {})
          }));
        }
      }

      await ChatSessionRepository.addMessage(sessionId, {
        role: 'user',
        content: message
      });
    } catch (sessionErr) {
      console.warn('[SessionLifecycle] Advertencia: Operación de sesión DynamoDB omitida:', sessionErr.message);
    }

    let humanTakeoverResult = null;
    if (session && session.humanTakeover) {
      console.log(
        `[SessionLifecycle] Sesión ${sessionId} en modo HUMAN TAKEOVER por ${session.takeoverBy || 'Asesor'}. Respuesta de IA silenciada.`
      );
      humanTakeoverResult = {
        reply: '',
        silent: true,
        humanTakeover: true,
        takeoverBy: session.takeoverBy,
        action: 'HUMAN_IN_CONTROL',
        actionData: { agentName: session.takeoverBy }
      };
    }

    return { session, conversationHistory, humanTakeoverResult };
  }

  static async saveAssistantReply({
    botId,
    sessionId,
    reply,
    action = null,
    actionData = null,
    interactiveOptions = null
  }) {
    try {
      await ChatSessionRepository.addMessage(sessionId, {
        role: 'assistant',
        content: reply,
        action,
        metadata: actionData,
        interactiveOptions
      });
      BotRepository.incrementMetric(botId, 'totalMessages').catch(() => {});
    } catch (saveErr) {
      console.warn('[SessionLifecycle] Advertencia: No se pudo registrar respuesta en DynamoDB:', saveErr.message);
    }
  }

  static async trackFollowUp({
    bot,
    session,
    sessionId,
    channel,
    userContact,
    intent,
    action,
    actionData,
    entities = {},
    message
  }) {
    if (
      channel !== 'whatsapp' ||
      (!bot.followUpConfig?.abandonedEnabled && !bot.followUpConfig?.reengagementEnabled)
    ) {
      return;
    }

    try {
      const customerPhone =
        session?.leadData?.phone ||
        userContact?.phone ||
        userContact?.rawIdentifier ||
        userContact?.userId ||
        session?.metadata?.userContact?.rawIdentifier ||
        session?.metadata?.userContact?.userId ||
        '';
      const customerName = session?.leadData?.name || userContact?.name || '';
      const contextSummary =
        actionData?.appointment?.serviceName ||
        actionData?.order?.items?.map((i) => i.name).join(', ') ||
        entities?.serviceName ||
        entities?.productName ||
        entities?.partType ||
        entities?.query ||
        String(message || '').slice(0, 80);

      await FollowUpService.trackConversationProgress({
        bot,
        sessionId,
        channel,
        customerPhone,
        customerName,
        intent,
        action,
        contextSummary,
        lastUserMessage: message
      });
    } catch (fuErr) {
      console.warn('[SessionLifecycle] Advertencia registrando follow-up automático:', fuErr.message);
    }
  }
}

module.exports = SessionLifecycle;
