// src/services/orchestrator/handlers/leadHandler.js
/**
 * Lead Qualifier & Capture Agent declarativo:
 * - Lee campos requeridos, etiquetas y reglas de alerta desde `bot.leadConfig`
 * - Persiste y enriquece datos del lead en `ChatSessionRepository`
 * - Deduplica notificaciones al asesor por WhatsApp mediante fingerprint
 * - Genera respuesta consultiva vía `AgentAIClient`
 */
const BotRepository = require('../../../repositories/BotRepository');
const ChatSessionRepository = require('../../../repositories/ChatSessionRepository');
const AgentAIClient = require('../AgentAIClient');
const { compressHistory } = require('../../../utils/promptCompressor');

const DEFAULT_FIELD_LABELS = {
  name: 'nombre',
  email: 'correo electrónico',
  phone: 'número de WhatsApp o teléfono',
  company: 'empresa o negocio',
  targetUrl: 'sitio web objetivo',
  projectSummary: 'tipo de negocio o qué necesita',
  project: 'tipo de negocio o qué necesita automatizar/extraer'
};

function resolveLeadConfig(bot = {}) {
  const cfg = bot?.leadConfig || {};
  const requiredFields =
    Array.isArray(cfg.requiredFields) && cfg.requiredFields.length > 0
      ? cfg.requiredFields
      : ['name', 'project', 'email', 'phone'];

  const notifyOnFields =
    Array.isArray(cfg.notifyOnFields) && cfg.notifyOnFields.length > 0
      ? cfg.notifyOnFields
      : ['email', 'targetUrl', 'projectSummary', 'company'];

  return {
    requiredFields,
    notifyOnFields,
    requirePhoneOnWhatsApp: Boolean(cfg.requirePhoneOnWhatsApp),
    fieldLabels: { ...DEFAULT_FIELD_LABELS, ...(cfg.fieldLabels || {}) },
    maxLines: Math.max(2, Number(cfg.maxLines) || 6),
    fallbackMessage: cfg.fallbackMessage || ''
  };
}

function computeMissingFields(leadData, leadCfg, channel) {
  const missing = [];
  for (const field of leadCfg.requiredFields) {
    if (field === 'phone' && channel === 'whatsapp' && !leadCfg.requirePhoneOnWhatsApp) {
      continue;
    }
    if (field === 'project') {
      if (!leadData.targetUrl && !leadData.projectSummary) {
        missing.push(leadCfg.fieldLabels.project || DEFAULT_FIELD_LABELS.project);
      }
      continue;
    }
    const val = leadData[field];
    if (val === undefined || val === null || String(val).trim() === '') {
      missing.push(leadCfg.fieldLabels[field] || field);
    }
  }
  return missing;
}

async function generateLeadResponse({
  message,
  history = [],
  botConfig,
  leadCfg,
  leadData = {},
  channel = 'web',
  leadNotified = false
}) {
  const { bot } = botConfig;
  const opCfg = AgentAIClient.getOperationConfig(botConfig, 'lead');

  const trackedKeys = new Set([
    'name',
    'company',
    'phone',
    'email',
    'targetUrl',
    'projectSummary',
    ...leadCfg.requiredFields.filter((f) => f !== 'project')
  ]);
  const cleanLeadSummary = {};
  for (const key of trackedKeys) {
    cleanLeadSummary[key] = leadData[key] || null;
  }

  const missingFields = computeMissingFields(cleanLeadSummary, leadCfg, channel);

  const botInstructionsBlock = bot?.systemPrompt
    ? `\nInstrucciones, precios y enlaces oficiales configurados para ${bot.name} (DEBE respetarse y compartirse cuando aplique):\n${bot.systemPrompt}\n`
    : '';

  const styleDirectives = AgentAIClient.buildStyleDirectives(botConfig);

  const prompt = `Eres ${bot.name}, el asistente comercial oficial.
Canal actual de conversación: ${channel === 'whatsapp' ? 'WhatsApp (ya tenemos su número de WhatsApp, NO le pidas su número otra vez si ya aparece abajo)' : 'Chat Web'}.
El usuario ha mostrado interés en probar, cotizar o contratar un servicio.
${botInstructionsBlock}${styleDirectives}
Datos ya capturados en esta sesión:
${JSON.stringify(cleanLeadSummary, null, 2)}

Datos que aún faltan (si la lista está vacía, ya tenemos lo esencial):
${missingFields.length > 0 ? missingFields.join(', ') : 'Ninguno (datos completos)'}

¿Ya se notificó al equipo comercial?: ${leadNotified ? 'SÍ, acabamos de enviar sus datos al asesor' : 'Aún pendiente de datos principales'}

Historial reciente:
${compressHistory(history, { maxMessages: opCfg.historyWindow || 5, maxCharsPerMsg: 220 })}

Último mensaje del usuario: "${message}"

Instrucciones obligatorias:
1. Agradece y reconoce brevemente el interés y los datos que el usuario ya compartió (no vuelvas a pedir ningún dato que ya esté en "Datos ya capturados").
2. Si las instrucciones del bot incluyen enlaces de demo interactiva o resumen de planes/precios relevantes a lo que preguntó el usuario, COMPÁRTELOS claramente en tu respuesta (no los omitas).
3. Si aún faltan datos importantes, pídelos de forma amable y directa en una sola pregunta clara.
4. Si ya tenemos los datos esenciales (o si ya se notificó al equipo), confírmale con entusiasmo que sus datos ya fueron enviados al equipo comercial y que un asesor lo contactará muy pronto.
5. NUNCA compartas enlaces wa.me ni números telefónicos de asesores ni redirijas al usuario a otro WhatsApp; gestiona toda la captura de datos en este mismo chat.
6. Responde en español natural, cercano y profesional, máximo ${leadCfg.maxLines} líneas.${channel === 'whatsapp' ? ' Usa *asterisco simple* para negritas, nunca **doble**.' : ''}`;

  try {
    return await AgentAIClient.generateText({
      botConfig,
      operation: 'lead',
      prompt,
      resourceType: 'agent'
    });
  } catch (err) {
    if (leadCfg.fallbackMessage) return leadCfg.fallbackMessage;
    const askText = missingFields.length > 0 ? missingFields.join(' y ') : 'los detalles de tu solicitud';
    return `¡Excelente! Para prepararte una cotización a medida en *${bot.name}*, ¿nos compartes ${askText}? Con eso nuestro equipo te contactará muy pronto.`;
  }
}

async function handleLead({ botConfig, session, sessionId, message, history = [], channel = 'web', entities = {} }) {
  const { bot, botId } = botConfig;
  const leadCfg = resolveLeadConfig(bot);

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

  const hasSubstantiveLeadData =
    leadCfg.notifyOnFields.some((f) => Boolean(mergedLead[f])) ||
    (channel !== 'whatsapp' && Boolean(mergedLead.phone));

  let leadNotified = false;
  if (
    hasSubstantiveLeadData &&
    (bot.channels?.whatsapp?.notifyLeads || bot.channels?.whatsapp?.leadNotificationNumber)
  ) {
    const fingerprintObj = {};
    for (const key of new Set(['name', 'phone', ...leadCfg.notifyOnFields, ...leadCfg.requiredFields])) {
      if (key !== 'project') fingerprintObj[key] = mergedLead[key] || null;
    }
    const fingerprint = JSON.stringify(fingerprintObj);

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
    botConfig,
    leadCfg,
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

module.exports = { handleLead, generateLeadResponse, resolveLeadConfig };
