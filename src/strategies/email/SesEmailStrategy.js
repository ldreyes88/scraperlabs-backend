// src/strategies/email/SesEmailStrategy.js
const { SESv2Client, SendEmailCommand } = require('@aws-sdk/client-sesv2');
const BaseEmailStrategy = require('./BaseEmailStrategy');

/**
 * Estrategia de envío vía AWS SES v2.
 * - Usa IAM Role nativo en AWS Lambda (cero API keys estáticas).
 * - Soporta ConfigurationSetName por marca (aislamiento de reputación y métricas).
 * - Soporta Headers nativos (List-Unsubscribe / List-Unsubscribe-Post) para Gmail/Yahoo.
 * - Costo aproximado: $0.10 USD por cada 1,000 correos.
 */
class SesEmailStrategy extends BaseEmailStrategy {
  constructor() {
    super('ses');
    this.client = null;
    this.region = null;
  }

  isConfigured() {
    return Boolean(
      process.env.AWS_LAMBDA_FUNCTION_NAME ||
      process.env.AWS_ACCESS_KEY_ID ||
      process.env.AWS_PROFILE ||
      process.env.SES_ENABLED === 'true'
    );
  }

  getClient() {
    const targetRegion = process.env.SES_REGION || process.env.AWS_REGION || 'us-east-1';
    if (!this.client || this.region !== targetRegion) {
      this.region = targetRegion;
      this.client = new SESv2Client({ region: targetRegion });
    }
    return this.client;
  }

  async sendEmail({
    from,
    to,
    subject,
    html,
    text,
    replyTo,
    headers = {},
    configurationSet,
    tags = {}
  }) {
    const client = this.getClient();
    const toAddresses = Array.isArray(to) ? to : [to];

    const body = {};
    if (html) {
      body.Html = { Data: html, Charset: 'UTF-8' };
    }
    if (text) {
      body.Text = { Data: text, Charset: 'UTF-8' };
    }

    const sesHeaders = Object.entries(headers || {})
      .filter(([, value]) => value !== undefined && value !== null && String(value).trim() !== '')
      .map(([Name, Value]) => ({ Name, Value: String(Value) }));

    const emailTags = Object.entries(tags || {})
      .filter(([, value]) => value !== undefined && value !== null && String(value).trim() !== '')
      .map(([Name, Value]) => ({
        // SES Tags solo permiten alfanuméricos, guiones y guion bajo
        Name: String(Name).replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 256),
        Value: String(Value).replace(/[^a-zA-Z0-9_@.-]/g, '_').slice(0, 256)
      }));

    const commandInput = {
      FromEmailAddress: from,
      Destination: {
        ToAddresses: toAddresses
      },
      Content: {
        Simple: {
          Subject: {
            Data: subject,
            Charset: 'UTF-8'
          },
          Body: body,
          ...(sesHeaders.length > 0 ? { Headers: sesHeaders } : {})
        }
      },
      ...(replyTo ? { ReplyToAddresses: Array.isArray(replyTo) ? replyTo : [replyTo] } : {}),
      ...(configurationSet ? { ConfigurationSetName: configurationSet } : {}),
      ...(emailTags.length > 0 ? { EmailTags: emailTags } : {})
    };

    const response = await client.send(new SendEmailCommand(commandInput));

    return {
      success: true,
      provider: this.providerName,
      messageId: response.MessageId || null
    };
  }
}

module.exports = new SesEmailStrategy();
