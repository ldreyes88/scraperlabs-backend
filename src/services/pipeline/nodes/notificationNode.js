// src/services/pipeline/nodes/notificationNode.js
const axios = require('axios');
const EmailService = require('../../EmailService');
const { resolveTemplate } = require('../TemplateEngine');

/**
 * Nodo SEND_EMAIL:
 * Envía un correo individual o un lote (batch) utilizando el Email Hub Multi-Marca.
 */
async function handleSendEmail(node, state, pipeline) {
  const cfg = node.config || {};
  const brandId = resolveTemplate(cfg.brandId, state) || pipeline?.clientId || 'scraperlabs';
  const template = resolveTemplate(cfg.template, state);
  const subject = resolveTemplate(cfg.subject, state);
  const provider = resolveTemplate(cfg.provider, state) || undefined;
  const data = resolveTemplate(cfg.data || {}, state);
  const recipients = resolveTemplate(cfg.recipients, state);
  const to = resolveTemplate(cfg.to, state);
  const html = resolveTemplate(cfg.html, state);
  const text = resolveTemplate(cfg.text, state);
  const unsubscribeUrl = resolveTemplate(cfg.unsubscribeUrl, state) || undefined;

  if (Array.isArray(recipients) && recipients.length > 0) {
    return await EmailService.sendBatch({
      brandId,
      template,
      subject,
      commonData: data,
      recipients,
      provider,
      concurrency: cfg.concurrency || 10
    });
  }

  return await EmailService.sendEmail({
    brandId,
    to,
    subject,
    template,
    data,
    html,
    text,
    unsubscribeUrl,
    provider
  });
}

/**
 * Nodo DISPATCH_NOTIFICATION:
 * Orquesta notificaciones multicanal (EMAIL, TELEGRAM, WEBHOOK) en un solo nodo de pipeline.
 */
async function handleDispatchNotification(node, state, pipeline) {
  const cfg = node.config || {};
  const channels = Array.isArray(cfg.channels)
    ? cfg.channels.map(c => String(c).toUpperCase())
    : ['EMAIL'];

  const results = {};
  let anySuccess = false;

  if (channels.includes('EMAIL') && cfg.email) {
    try {
      const emailNode = { ...node, config: cfg.email };
      results.email = await handleSendEmail(emailNode, state, pipeline);
      if (results.email?.success) anySuccess = true;
    } catch (err) {
      results.email = { success: false, error: err.message };
    }
  }

  if (channels.includes('TELEGRAM') && cfg.telegram) {
    try {
      const token = resolveTemplate(cfg.telegram.botToken || '{{config.TELEGRAM_NOTICE_TOKEN}}', state);
      const chatId = resolveTemplate(cfg.telegram.chatId || '{{config.TELEGRAM_NOTICE_CHAT_ID}}', state);
      const message = resolveTemplate(cfg.telegram.text || cfg.telegram.message, state);

      if (!token || !chatId || !message) {
        throw new Error('Faltan botToken, chatId o text para notificación Telegram');
      }

      const tgRes = await axios.post(
        `https://api.telegram.org/bot${token}/sendMessage`,
        {
          chat_id: chatId,
          text: message,
          parse_mode: cfg.telegram.parseMode || 'HTML'
        },
        { timeout: 10000 }
      );
      results.telegram = { success: true, messageId: tgRes.data?.result?.message_id };
      anySuccess = true;
    } catch (err) {
      results.telegram = { success: false, error: err.response?.data || err.message };
    }
  }

  if (channels.includes('WEBHOOK') && cfg.webhook?.url) {
    try {
      const url = resolveTemplate(cfg.webhook.url, state);
      const method = (cfg.webhook.method || 'POST').toUpperCase();
      const headers = resolveTemplate(cfg.webhook.headers || {}, state);
      const body = resolveTemplate(cfg.webhook.body || {}, state);

      const whRes = await axios({
        url,
        method,
        headers,
        data: body,
        timeout: cfg.webhook.timeout || 15000
      });
      results.webhook = { success: true, status: whRes.status, data: whRes.data };
      anySuccess = true;
    } catch (err) {
      results.webhook = { success: false, error: err.response?.data || err.message };
    }
  }

  return {
    success: anySuccess,
    channels,
    results
  };
}

module.exports = {
  handleSendEmail,
  handleDispatchNotification
};
