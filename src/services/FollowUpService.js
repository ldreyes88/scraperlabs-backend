// src/services/FollowUpService.js
const BotRepository = require('../repositories/BotRepository');
const BotRecordRepository = require('../repositories/BotRecordRepository');
const ChatSessionRepository = require('../repositories/ChatSessionRepository');
const WhatsAppService = require('./WhatsAppService');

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

class FollowUpService {
  static getFollowUpConfig(bot) {
    const cfg = bot?.followUpConfig || {};
    return {
      abandonedEnabled: Boolean(cfg.abandonedEnabled),
      abandonedHours: Math.min(22, Math.max(1, Number(cfg.abandonedHours) || 12)),
      abandonedMessage: cfg.abandonedMessage || '',
      reengagementEnabled: Boolean(cfg.reengagementEnabled),
      reengagementDays: Math.min(365, Math.max(1, Number(cfg.reengagementDays) || 30)),
      reengagementTemplateName: cfg.reengagementTemplateName || '',
      reengagementLanguage: cfg.reengagementLanguage || 'es_CO'
    };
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
    contextSummary = ''
  }) {
    if (channel !== 'whatsapp' || !bot?.botId) return null;
    const cleanPhone = String(customerPhone || '').replace(/\D/g, '');
    if (!cleanPhone) return null;

    const cfg = this.getFollowUpConfig(bot);
    if (!cfg.abandonedEnabled && !cfg.reengagementEnabled) return null;

    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();

    // 1. Si completó cita o pedido -> cancelar carrito abandonado y programar recompra/mantenimiento futuro
    if (action && COMPLETED_ACTIONS.has(action)) {
      await BotRecordRepository.cancelFollowUp(bot.botId, 'ABANDONED', cleanPhone).catch(() => {});

      if (cfg.reengagementEnabled) {
        const dueAt = new Date(nowMs + cfg.reengagementDays * 24 * 60 * 60 * 1000).toISOString();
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

    // 2. Si consultó un proceso comercial pero aún no lo cerró -> programar recordatorio en X horas (dentro de 24h)
    if (cfg.abandonedEnabled && PENDING_INTENTS.has(intent)) {
      const dueAt = new Date(nowMs + cfg.abandonedHours * 60 * 60 * 1000).toISOString();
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
                action: 'FOLLOWUP_ABANDONED_SENT'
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
