// src/services/FollowUpService.js
const BotRepository = require('../repositories/BotRepository');
const BotRecordRepository = require('../repositories/BotRecordRepository');
const ChatSessionRepository = require('../repositories/ChatSessionRepository');
const WhatsAppService = require('./WhatsAppService');

const BOGOTA_OFFSET_MS = -5 * 60 * 60 * 1000; // America/Bogota (UTC-5 fijo, sin cambio de horario)

const COMPLETED_ACTIONS = new Set([
  'BOOKING_CONFIRMED',
  'ORDER_CREATED',
  'APPOINTMENT_SCHEDULED'
]);

const PENDING_INTENTS = new Set([
  'BOOKING',
  'CATALOG',
  'ORDER',
  'LEAD',
  'APPOINTMENT'
]);

const DISMISS_FOLLOWUP_REGEX = /\b(m[aá]s tarde|no gracias|luego te escribo|despu[eé]s te escribo|ya compr[eé]|ya lo consegu[ií]|no me interesa|stop|no quiero)\b/i;

class FollowUpService {
  static getFollowUpConfig(bot) {
    const cfg = bot?.followUpConfig || {};
    return {
      abandonedEnabled: Boolean(cfg.abandonedEnabled),
      abandonedMode: cfg.abandonedMode === 'fixed' ? 'fixed' : 'smart',
      abandonedHours: Math.min(22, Math.max(1, Number(cfg.abandonedHours) || 12)),
      abandonedMessage: cfg.abandonedMessage || '',
      reengagementEnabled: Boolean(cfg.reengagementEnabled),
      reengagementDays: Math.min(365, Math.max(1, Number(cfg.reengagementDays) || 30)),
      reengagementTemplateName: cfg.reengagementTemplateName || '',
      reengagementLanguage: cfg.reengagementLanguage || 'es_CO'
    };
  }

  /**
   * Calcula la fecha óptima UTC para seguimiento de proceso inconcluso (dentro de 24h)
   * usando hora de Colombia (America/Bogota, UTC-5):
   * - Madrugada (00:00 - 05:59) -> mismo día 10:00 AM
   * - Mañana    (06:00 - 11:59) -> mismo día 7:00 PM
   * - Tarde     (12:00 - 17:59) -> día siguiente 9:00 AM
   * - Noche     (18:00 - 23:59) -> día siguiente 10:00 AM
   */
  static calculateSmartAbandonedDueAt(baseDate = new Date()) {
    const utcMs = new Date(baseDate).getTime();
    const bogota = new Date(utcMs + BOGOTA_OFFSET_MS);
    const hour = bogota.getUTCHours();

    const target = new Date(bogota.getTime());
    target.setUTCSeconds(0, 0);

    if (hour >= 6 && hour < 12) {
      target.setUTCHours(19, 0, 0, 0);
    } else if (hour >= 12 && hour < 18) {
      target.setUTCDate(target.getUTCDate() + 1);
      target.setUTCHours(9, 0, 0, 0);
    } else if (hour >= 18) {
      target.setUTCDate(target.getUTCDate() + 1);
      target.setUTCHours(10, 0, 0, 0);
    } else {
      target.setUTCHours(10, 0, 0, 0);
    }

    return new Date(target.getTime() - BOGOTA_OFFSET_MS).toISOString();
  }

  /**
   * Calcula la fecha UTC para reengagement (+N días a las 10:00 AM hora Colombia)
   * evitando envíos en madrugada o noche.
   */
  static calculateReengagementDueAt(baseDate = new Date(), days = 30) {
    const utcMs = new Date(baseDate).getTime();
    const bogota = new Date(utcMs + BOGOTA_OFFSET_MS);

    const target = new Date(bogota.getTime());
    target.setUTCDate(target.getUTCDate() + days);
    target.setUTCHours(10, 0, 0, 0);

    return new Date(target.getTime() - BOGOTA_OFFSET_MS).toISOString();
  }

  /**
   * Registra/actualiza o cancela seguimientos automáticos tras cada turno de WhatsApp.
   * - Si completó cita o pedido: cancela ABANDONED y agenda REENGAGEMENT (ej. +30 días).
   * - Si dejó un proceso abierto (cotización/cita/catálogo): agenda ABANDONED (ej. +12h).
   */
  static async trackConversationProgress({
    bot,
    sessionId,
    channel,
    customerPhone,
    customerName = '',
    intent,
    action,
    contextSummary = '',
    lastUserMessage = ''
  }) {
    if (channel !== 'whatsapp' || !bot?.botId) return null;
    const cleanPhone = BotRecordRepository.normalizeRecipient(customerPhone);
    if (!cleanPhone) return null;

    // 0. Si el cliente indica explícitamente que no desea continuar o prefiere luego -> cancelar ABANDONED
    if (lastUserMessage && DISMISS_FOLLOWUP_REGEX.test(String(lastUserMessage))) {
      await BotRecordRepository.cancelFollowUp(bot.botId, 'ABANDONED', cleanPhone).catch(() => {});
      return null;
    }

    const cfg = this.getFollowUpConfig(bot);
    if (!cfg.abandonedEnabled && !cfg.reengagementEnabled) return null;

    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();

    // 1. Si completó cita o pedido -> cancelar carrito abandonado y programar recompra/mantenimiento futuro
    if (action && COMPLETED_ACTIONS.has(action)) {
      await BotRecordRepository.cancelFollowUp(bot.botId, 'ABANDONED', cleanPhone).catch(() => {});

      if (cfg.reengagementEnabled) {
        const dueAt = this.calculateReengagementDueAt(nowMs, cfg.reengagementDays);
        return BotRecordRepository.upsertFollowUp(bot.botId, {
          followUpType: 'REENGAGEMENT',
          sessionId,
          customerPhone: cleanPhone,
          customerName,
          lastUserMessageAt: nowIso,
          dueAt,
          contextSummary: String(contextSummary || '').slice(0, 140),
          lastAction: action
        });
      }
      return null;
    }

    // 2. Si consultó un proceso comercial pero aún no lo cerró -> programar recordatorio en horario óptimo (dentro de 24h)
    if (cfg.abandonedEnabled && PENDING_INTENTS.has(intent)) {
      const dueAt = cfg.abandonedMode === 'fixed'
        ? new Date(nowMs + cfg.abandonedHours * 60 * 60 * 1000).toISOString()
        : this.calculateSmartAbandonedDueAt(nowMs);
      return BotRecordRepository.upsertFollowUp(bot.botId, {
        followUpType: 'ABANDONED',
        sessionId,
        customerPhone: cleanPhone,
        customerName,
        lastUserMessageAt: nowIso,
        dueAt,
        contextSummary: String(contextSummary || '').slice(0, 140),
        lastAction: action || intent
      });
    }

    return null;
  }

  /**
   * Construye el texto y botones del recordatorio de proceso inconcluso (dentro de 24h gratis).
   */
  static buildAbandonedPayload(bot, item, cfg) {
    const firstName = item.customerName ? item.customerName.split(' ')[0] : '';
    const greeting = firstName ? `¡Hola ${firstName}!` : '¡Hola!';
    const contextText = item.contextSummary || 'tu consulta reciente';

    let text;
    if (cfg.abandonedMessage && cfg.abandonedMessage.trim().length > 0) {
      text = cfg.abandonedMessage
        .replace(/\{\{name\}\}/gi, firstName || 'cliente')
        .replace(/\{\{botName\}\}/gi, bot.name || bot.botId)
        .replace(/\{\{context\}\}/gi, contextText);
    } else {
      const caps = Array.isArray(bot.capabilities) ? bot.capabilities : [];
      if (caps.includes('appointments')) {
        text = `${greeting} 👋 Vi que quedó pendiente tu solicitud en *${bot.name}* (${contextText}). ¿Te gustaría retomarla y dejar tu cita confirmada?`;
      } else if (caps.includes('catalog')) {
        text = `${greeting} 👋 Quedamos pendientes con tu consulta en *${bot.name}* (${contextText}). ¿Deseas que te apartemos el producto para envío a domicilio o retiro en almacén?`;
      } else {
        text = `${greeting} 👋 Quedamos atentos en *${bot.name}* para ayudarte a completar tu solicitud (${contextText}). ¿Deseas continuar ahora?`;
      }
    }

    const caps = Array.isArray(bot.capabilities) ? bot.capabilities : [];
    const interactiveOptions = caps.includes('appointments')
      ? {
          type: 'buttons',
          buttonLabel: 'Opciones',
          items: [
            { id: 'fu_continue_appt', title: 'Sí, ver horarios', value: 'Sí, quiero continuar con mi cita' },
            { id: 'fu_dismiss', title: 'Más tarde', value: 'Gracias, luego te escribo' }
          ]
        }
      : caps.includes('catalog')
      ? {
          type: 'buttons',
          buttonLabel: 'Opciones',
          items: [
            { id: 'fu_domicilio', title: 'Envío a domicilio', value: 'Quiero continuar con envío a domicilio' },
            { id: 'fu_retiro', title: 'Retiro en almacén', value: 'Quiero continuar con retiro en almacén' }
          ]
        }
      : {
          type: 'buttons',
          buttonLabel: 'Opciones',
          items: [
            { id: 'fu_continue', title: 'Sí, continuar', value: 'Sí, quiero continuar con mi solicitud' },
            { id: 'fu_dismiss', title: 'Más tarde', value: 'Gracias, luego te escribo' }
          ]
        };

    return { text, interactiveOptions };
  }

  /**
   * Ejecutado cada hora por el Lambda `scheduler.js`.
   * Consulta O(1) en gsi1-index todos los seguimientos vencidos y los despacha por WhatsApp.
   */
  static async processDueFollowUps(limit = 50) {
    const nowIso = new Date().toISOString();
    const dueItems = await BotRecordRepository.listDueFollowUps(nowIso, limit);

    const summary = { checked: dueItems.length, sent: 0, skipped: 0, failed: 0 };
    if (dueItems.length === 0) return summary;

    const botCache = new Map();

    for (const item of dueItems) {
      try {
        let bot = botCache.get(item.botId);
        if (!bot) {
          bot = await BotRepository.getById(item.botId);
          if (bot) botCache.set(item.botId, bot);
        }

        if (!bot || bot.enabled === false || bot.channels?.whatsapp?.enabled === false) {
          await BotRecordRepository.markFollowUpDone(item.botId, item.sk, 'skipped_bot_disabled');
          summary.skipped++;
          continue;
        }

        const cfg = this.getFollowUpConfig(bot);

        // Respetar control humano activo en la sesión
        if (item.sessionId) {
          const session = await ChatSessionRepository.getById(item.sessionId).catch(() => null);
          if (session?.humanTakeover) {
            await BotRecordRepository.markFollowUpDone(item.botId, item.sk, 'skipped_human_takeover');
            summary.skipped++;
            continue;
          }
        }

        if (item.followUpType === 'ABANDONED') {
          if (!cfg.abandonedEnabled) {
            await BotRecordRepository.markFollowUpDone(item.botId, item.sk, 'skipped_disabled');
            summary.skipped++;
            continue;
          }

          // Validar ventana gratuita de 24h de Meta (con margen de seguridad de 30 min)
          const lastMsgMs = item.lastUserMessageAt ? new Date(item.lastUserMessageAt).getTime() : 0;
          if (lastMsgMs && Date.now() - lastMsgMs > 23.5 * 60 * 60 * 1000) {
            await BotRecordRepository.markFollowUpDone(item.botId, item.sk, 'skipped_24h_expired');
            summary.skipped++;
            continue;
          }

          const { text, interactiveOptions } = this.buildAbandonedPayload(bot, item, cfg);
          const sendRes = await WhatsAppService.sendInteractiveMessage({
            to: item.customerPhone,
            text,
            interactiveOptions,
            bot
          });

          if (sendRes?.success) {
            if (item.sessionId) {
              await ChatSessionRepository.addMessage(item.sessionId, {
                role: 'assistant',
                content: text,
                action: 'FOLLOWUP_ABANDONED_SENT',
                interactiveOptions
              }).catch(() => {});
            }
            await BotRecordRepository.markFollowUpDone(item.botId, item.sk, 'sent');
            summary.sent++;
          } else {
            await BotRecordRepository.markFollowUpDone(item.botId, item.sk, 'failed', {
              note: JSON.stringify(sendRes?.error || 'send_error').slice(0, 200)
            });
            summary.failed++;
          }
        } else if (item.followUpType === 'REENGAGEMENT') {
          if (!cfg.reengagementEnabled || !cfg.reengagementTemplateName) {
            await BotRecordRepository.markFollowUpDone(item.botId, item.sk, 'skipped_no_template');
            summary.skipped++;
            continue;
          }

          const firstName = item.customerName ? item.customerName.split(' ')[0] : 'cliente';
          const sendRes = await WhatsAppService.sendTemplateMessage({
            to: item.customerPhone,
            templateName: cfg.reengagementTemplateName,
            languageCode: cfg.reengagementLanguage,
            bodyParams: [firstName, bot.name || bot.botId, item.contextSummary || 'tu último servicio'],
            bot
          });

          if (sendRes?.success) {
            if (item.sessionId) {
              await ChatSessionRepository.addMessage(item.sessionId, {
                role: 'assistant',
                content: `[Plantilla ${cfg.reengagementTemplateName} enviada para seguimiento a ${cfg.reengagementDays} días]`,
                action: 'FOLLOWUP_REENGAGEMENT_SENT'
              }).catch(() => {});
            }
            await BotRecordRepository.markFollowUpDone(item.botId, item.sk, 'sent');
            summary.sent++;
          } else {
            await BotRecordRepository.markFollowUpDone(item.botId, item.sk, 'failed', {
              note: JSON.stringify(sendRes?.error || 'template_error').slice(0, 200)
            });
            summary.failed++;
          }
        }
      } catch (err) {
        console.error(`[FollowUpService] Error procesando seguimiento ${item.sk}:`, err.message);
        await BotRecordRepository.markFollowUpDone(item.botId, item.sk, 'failed', {
          note: err.message
        }).catch(() => {});
        summary.failed++;
      }
    }

    return summary;
  }
}

module.exports = FollowUpService;
