// src/services/orchestrator/handlers/leadHandler.js
/**
 * Lead Qualifier & Capture Agent:
 * - Persiste y enriquece datos del lead en `ChatSessionRepository`
 * - Deduplica notificaciones al asesor por WhatsApp mediante fingerprint
 * - Genera respuesta consultiva con IA para completar datos faltantes
 */
const BotRepository = require('../../../repositories/BotRepository');
const ChatSessionRepository = require('../../../repositories/ChatSessionRepository');
const AIService = require('../../AIService');
const { compressHistory } = require('../../../utils/promptCompressor');

async function generateLeadResponse({
  message,
  history = [],
  bot,
  leadData = {},
  channel = 'web',
  leadNotified = false
}) {
  const cleanLeadSummary = {
    name: leadData.name || null,
    company: leadData.company || null,
    phone: leadData.phone || null,
    email: leadData.email || null,
    targetUrl: leadData.targetUrl || null,
    projectSummary: leadData.projectSummary || null
  };

  const missingFields = [];
  if (!cleanLeadSummary.name) missingFields.push('nombre');
  if (!cleanLeadSummary.targetUrl && !cleanLeadSummary.projectSummary) {
    missingFields.push('tipo de negocio o qué necesita automatizar/extraer');
  }
  if (!cleanLeadSummary.email) missingFields.push('correo electrónico');
  if (channel !== 'whatsapp' && !cleanLeadSummary.phone) missingFields.push('número de WhatsApp o teléfono');

  const botInstructionsBlock = bot?.systemPrompt
    ? `\nInstrucciones, precios y enlaces oficiales configurados para ${bot.name} (DEBE respetarse y compartirse cuando aplique):\n${bot.systemPrompt}\n`
    : '';

  const prompt = `Eres ${bot.name}, el asistente comercial y técnico oficial.
Canal actual de conversación: ${channel === 'whatsapp' ? 'WhatsApp (ya tenemos su número de WhatsApp, NO le pidas su número otra vez si ya aparece abajo)' : 'Chat Web'}.
El usuario ha mostrado interés en probar, cotizar o contratar un servicio.
${botInstructionsBlock}
Datos ya capturados en esta sesión:
${JSON.stringify(cleanLeadSummary, null, 2)}

Datos que aún faltan (si la lista está vacía, ya tenemos lo esencial):
${missingFields.length > 0 ? missingFields.join(', ') : 'Ninguno (datos completos)'}

¿Ya se notificó al equipo comercial?: ${leadNotified ? 'SÍ, acabamos de enviar sus datos al asesor' : 'Aún pendiente de datos principales'}

Historial reciente:
${compressHistory(history, { maxMessages: 5, maxCharsPerMsg: 220 })}

Último mensaje del usuario: "${message}"

Instrucciones obligatorias:
1. Agradece y reconoce brevemente el interés y los datos que el usuario ya compartió (no vuelvas a pedir ningún dato que ya esté en "Datos ya capturados").
2. Si las instrucciones del bot incluyen enlaces de demo interactiva o resumen de planes/precios relevantes a lo que preguntó el usuario, COMPÁRTELOS claramente en tu respuesta (no los omitas).
3. Si aún faltan datos importantes, pídelos de forma amable y directa en una sola pregunta clara.
4. Si ya tenemos al menos su proyecto/negocio y correo (o si ya se notificó al equipo), confírmale con entusiasmo que sus datos ya fueron enviados al equipo comercial y que un asesor lo contactará muy pronto.
5. NUNCA compartas enlaces wa.me ni números telefónicos de asesores/ingenieros ni redirijas al usuario a otro WhatsApp; gestiona toda la captura de datos en este mismo chat.
6. Responde en español natural, cercano y profesional, máximo 5 a 6 líneas.${channel === 'whatsapp' ? ' Usa *asterisco simple* para negritas, nunca **doble**.' : ''}`;

  try {
    const reply = await AIService.generateContent(
      prompt,
      'gemini-flash-lite-latest',
      {
        temperature: 0.4,
        max_output_tokens: 400
      },
      {
        clientId: bot?.clientId || 'scraperlabs',
        resourceType: 'agent',
        resourceId: bot?.botId || 'bot',
        resourceName: bot?.name || bot?.botId || 'Bot',
        operation: 'lead_qualifier'
      }
    );
    return reply.trim();
  } catch (err) {
    if (channel === 'whatsapp') {
      return `¡Excelente! Para prepararte una cotización a medida, ¿nos compartes qué proyecto o servicio necesitas y tu correo electrónico? Con eso nuestro equipo te contactará de inmediato.`;
    }
    return `¡Excelente! Para prepararte una cotización a medida, ¿nos compartes los detalles de tu proyecto y a qué correo o WhatsApp podemos enviarte la propuesta?`;
  }
}

async function handleLead({ botConfig, session, sessionId, message, history = [], channel = 'web', entities = {} }) {
  const { bot, botId } = botConfig;

  const cleanEntities = Object.fromEntries(
    Object.entries(entities || {}).filter(([, value]) => {
      if (value === null || value === undefined) return false;
      if (typeof value === 'string' && value.trim() === '') return false;
      return true;
    })
  );

  let mergedLead = { ...(session?.leadData || {}), ...cleanEntities, canal: channel };
  try {
    mergedLead = await ChatSessionRepository.updateLead(sessionId, {
      ...cleanEntities,
      canal: channel
    });
    if (Object.keys(cleanEntities).length > 0) {
      BotRepository.incrementMetric(botId, 'totalLeads').catch(() => {});
    }
  } catch (errLead) {
    console.warn('[LeadHandler] Error actualizando lead en DynamoDB:', errLead.message);
  }

  const hasSubstantiveLeadData = Boolean(
    mergedLead.email ||
      mergedLead.targetUrl ||
      mergedLead.projectSummary ||
      mergedLead.company ||
      (channel !== 'whatsapp' && mergedLead.phone)
  );

  let leadNotified = false;
  if (
    hasSubstantiveLeadData &&
    (bot.channels?.whatsapp?.notifyLeads || bot.channels?.whatsapp?.leadNotificationNumber)
  ) {
    const fingerprint = JSON.stringify({
      name: mergedLead.name || null,
      company: mergedLead.company || null,
      phone: mergedLead.phone || null,
      email: mergedLead.email || null,
      targetUrl: mergedLead.targetUrl || null,
      projectSummary: mergedLead.projectSummary || null
    });

    if (fingerprint !== session?.leadData?.lastNotifiedFingerprint) {
      const reason = session?.leadData?.lastNotifiedFingerprint ? 'lead_updated' : 'lead_captured';
      try {
        const WhatsAppService = require('../../WhatsAppService');
        const notifyResult = await WhatsAppService.sendLeadNotification({
          bot,
          sessionId,
          channel,
          leadData: mergedLead,
          lastMessage: message,
          reason
        });
        if (notifyResult?.success) {
          leadNotified = true;
          await ChatSessionRepository.updateLead(sessionId, {
            lastNotifiedFingerprint: fingerprint,
            lastNotifiedAt: new Date().toISOString()
          }).catch(() => {});
        }
      } catch (notifyErr) {
        console.warn('[LeadHandler] Error enviando alerta de lead por WhatsApp:', notifyErr.message);
      }
    }
  }

  const reply = await generateLeadResponse({
    message,
    history,
    bot,
    leadData: mergedLead,
    channel,
    leadNotified
  });

  return {
    reply,
    action: 'LEAD_CAPTURED',
    actionData: { entities: cleanEntities, leadData: mergedLead, leadNotified },
    interactiveOptions: null
  };
}

module.exports = { handleLead, generateLeadResponse };
