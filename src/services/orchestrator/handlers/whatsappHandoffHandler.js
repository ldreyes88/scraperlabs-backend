// src/services/orchestrator/handlers/whatsappHandoffHandler.js
/**
 * Handler de escalación a atención humana / WhatsApp.
 * Notifica al asesor humano una única vez por sesión si el bot tiene alertas activas.
 */
const ChatSessionRepository = require('../../../repositories/ChatSessionRepository');

async function handleWhatsAppHandoff({
  botConfig,
  session,
  sessionId,
  message,
  channel,
  userContact,
  entities = {}
}) {
  const { bot, whatsappSupportPhone } = botConfig;
  const cleanPhone = whatsappSupportPhone;

  let reply = '';
  let action = 'HUMAN_HANDOFF';
  let actionData = null;

  if (!cleanPhone) {
    reply = `¡Con gusto! Déjanos tu nombre, teléfono o correo y un asesor de *${bot.name || 'nuestro equipo'}* se comunicará contigo muy pronto.`;
    action = 'HUMAN_HANDOFF';
    actionData = { agentPhone: null };
  } else if (channel === 'whatsapp') {
    reply = `¡Con gusto! Un asesor humano de nuestro equipo ya fue notificado y se comunicará contigo muy pronto. También puedes escribir o llamar directamente al +${cleanPhone}.`;
    action = 'HUMAN_HANDOFF';
    actionData = { agentPhone: cleanPhone };
  } else {
    const isComplaint = entities?.reason === 'human_escalation_frustration';
    const prefixMsg = isComplaint
      ? `Hola ${bot.name}, estuve buscando en la web pero tuve un problema y necesito ayuda de un asesor humano: "${message}"`
      : `Hola ${bot.name}, estuve consultando en la web y me gustaría hablar con un asesor: "${message}"`;
    const waUrl = `https://wa.me/${cleanPhone}?text=${encodeURIComponent(prefixMsg)}`;

    reply = isComplaint
      ? `Lamento mucho el inconveniente con tu búsqueda. Para darte una solución inmediata, te estoy comunicando directamente con nuestro equipo de atención humana por WhatsApp (+${cleanPhone}). Haz clic en el botón de abajo para continuar con un asesor real.`
      : `¡Por supuesto! Puedes contactar a nuestro equipo de atención humana directamente por WhatsApp (+${cleanPhone}). Haz clic abajo para iniciar la conversación.`;

    action = 'OPEN_WHATSAPP';
    actionData = { url: waUrl, phoneNumber: cleanPhone };
  }

  // Notificar al asesor por WhatsApp si el bot tiene alertas de leads activas (una sola vez por sesión)
  if (
    (bot.channels?.whatsapp?.notifyLeads || bot.channels?.whatsapp?.leadNotificationNumber) &&
    !session?.leadData?.handoffNotifiedAt
  ) {
    try {
      const WhatsAppService = require('../../WhatsAppService');
      const mergedLead = {
        ...(session?.leadData || {}),
        ...(userContact || {}),
        canal: channel
      };
      await WhatsAppService.sendLeadNotification({
        bot,
        sessionId,
        channel,
        leadData: mergedLead,
        lastMessage: message,
        reason: 'human_handoff'
      });
      await ChatSessionRepository.updateLead(sessionId, {
        handoffNotifiedAt: new Date().toISOString()
      });
    } catch (notifyErr) {
      console.warn('[WhatsAppHandoffHandler] Error enviando notificación de escalación:', notifyErr.message);
    }
  }

  return { reply, action, actionData, interactiveOptions: null };
}

module.exports = { handleWhatsAppHandoff };
