// src/strategies/email/ResendEmailStrategy.js
const axios = require('axios');
const BaseEmailStrategy = require('./BaseEmailStrategy');

/**
 * Estrategia de envío vía Resend API (REST directo con axios, sin dependencias extra).
 * Ideal como proveedor alternativo o fallback de AWS SES.
 */
class ResendEmailStrategy extends BaseEmailStrategy {
  constructor() {
    super('resend');
    this.apiUrl = 'https://api.resend.com/emails';
  }

  isConfigured() {
    return Boolean(process.env.RESEND_API_KEY && process.env.RESEND_API_KEY.trim().length > 0);
  }

  async sendEmail({
    from,
    to,
    subject,
    html,
    text,
    replyTo,
    headers = {},
    tags = {}
  }) {
    const apiKey = process.env.RESEND_API_KEY;
    if (!apiKey) {
      throw new Error('RESEND_API_KEY no está configurada');
    }

    const toAddresses = Array.isArray(to) ? to : [to];
    const resendTags = Object.entries(tags || {})
      .filter(([, value]) => value !== undefined && value !== null && String(value).trim() !== '')
      .map(([name, value]) => ({
        name: String(name).replace(/[^a-zA-Z0-9_-]/g, '_'),
        value: String(value).replace(/[^a-zA-Z0-9_-]/g, '_')
      }));

    const payload = {
      from,
      to: toAddresses,
      subject,
      ...(html ? { html } : {}),
      ...(text ? { text } : {}),
      ...(replyTo ? { reply_to: replyTo } : {}),
      ...(headers && Object.keys(headers).length > 0 ? { headers } : {}),
      ...(resendTags.length > 0 ? { tags: resendTags } : {})
    };

    const response = await axios.post(this.apiUrl, payload, {
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json'
      },
      timeout: 15000
    });

    return {
      success: true,
      provider: this.providerName,
      messageId: response.data?.id || null
    };
  }
}

module.exports = new ResendEmailStrategy();
