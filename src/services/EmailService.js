// src/services/EmailService.js
const axios = require('axios');
const EmailStrategyFactory = require('../strategies/email/EmailStrategyFactory');
const EmailSuppressionRepository = require('../repositories/EmailSuppressionRepository');
const ClientRepository = require('../repositories/ClientRepository');
const { getBrandProfile, listBrandProfiles } = require('../templates/email/brands');
const { renderEmailTemplate, listEmailTemplates } = require('../templates/email/templates');

/**
 * Servicio centralizado Multi-Marca de Correo Electrónico (Email Hub).
 * Sirve a Oferty, Influenty y ScraperLabs con:
 * - Proveedor intercambiable vía Strategy (AWS SES v2 / Resend) con fallback automático
 * - Plantillas HTML responsivas + texto plano (o HTML custom ya renderizado en React Email)
 * - Lista de supresión automática para proteger la reputación de envío
 * - Soporte de envíos en lote (batch) con control de concurrencia
 */
class EmailService {
  /**
   * Resuelve configuración de marca combinando defaults + variables de entorno + emailConfig del cliente en DynamoDB.
   */
  async resolveBrand(brandId = 'scraperlabs') {
    const normalizedId = String(brandId || 'scraperlabs').trim().toLowerCase();
    let clientEmailConfig = {};

    try {
      const client = await ClientRepository.getClientById(normalizedId);
      if (client?.emailConfig && typeof client.emailConfig === 'object') {
        clientEmailConfig = client.emailConfig;
      }
    } catch (_) {
      // Continuar con defaults si el cliente no existe o DynamoDB local no tiene el registro
    }

    return getBrandProfile(normalizedId, clientEmailConfig);
  }

  /**
   * Envía un correo individual (usando plantilla o HTML/texto directo).
   */
  async sendEmail({
    brandId = 'scraperlabs',
    to,
    subject,
    template,
    data = {},
    html,
    text,
    from,
    replyTo,
    provider,
    unsubscribeUrl,
    headers = {},
    tags = {},
    skipSuppressionCheck = false
  }) {
    const recipients = (Array.isArray(to) ? to : [to])
      .map(e => String(e || '').trim().toLowerCase())
      .filter(Boolean);

    if (recipients.length === 0) {
      throw new Error('Se requiere al menos un destinatario válido en "to"');
    }

    const brand = await this.resolveBrand(brandId);

    // 1. Verificar supresión por cada destinatario
    const allowedRecipients = [];
    const suppressedRecipients = [];

    if (skipSuppressionCheck) {
      allowedRecipients.push(...recipients);
    } else {
      for (const recipient of recipients) {
        const check = await EmailSuppressionRepository.isSuppressed(recipient, brand.brandId);
        if (check.suppressed) {
          suppressedRecipients.push({
            email: recipient,
            reason: check.record?.reason || 'SUPPRESSED'
          });
        } else {
          allowedRecipients.push(recipient);
        }
      }
    }

    if (allowedRecipients.length === 0) {
      return {
        success: false,
        skipped: true,
        reason: 'ALL_RECIPIENTS_SUPPRESSED',
        suppressed: suppressedRecipients,
        brandId: brand.brandId
      };
    }

    // 2. Renderizar plantilla o usar HTML/text proporcionado (ej: React Email pre-renderizado)
    let finalSubject = subject;
    let finalHtml = html;
    let finalText = text;
    const effectiveUnsubscribeUrl = unsubscribeUrl || data?.unsubscribeUrl || '';

    if (template) {
      const rendered = renderEmailTemplate(
        template,
        {
          ...data,
          ...(subject ? { subject } : {}),
          ...(effectiveUnsubscribeUrl ? { unsubscribeUrl: effectiveUnsubscribeUrl } : {})
        },
        brand
      );
      finalSubject = rendered.subject;
      finalHtml = rendered.html;
      finalText = rendered.text;
    }

    if (!finalSubject) {
      throw new Error('Se requiere "subject" o una plantilla válida');
    }
    if (!finalHtml && !finalText) {
      throw new Error('Se requiere "template", "html" o "text" para enviar el correo');
    }

    // 3. Headers de entregabilidad (List-Unsubscribe exigido por Gmail/Yahoo para alertas)
    const finalHeaders = { ...headers };
    if (effectiveUnsubscribeUrl && !finalHeaders['List-Unsubscribe']) {
      finalHeaders['List-Unsubscribe'] = `<${effectiveUnsubscribeUrl}>`;
      finalHeaders['List-Unsubscribe-Post'] = 'List-Unsubscribe=One-Click';
    }

    const emailPayload = {
      from: from || brand.formattedFrom,
      to: allowedRecipients,
      subject: finalSubject,
      html: finalHtml,
      text: finalText,
      replyTo: replyTo || brand.replyTo,
      headers: finalHeaders,
      configurationSet: brand.configurationSet || undefined,
      tags: {
        brand: brand.brandId,
        ...(template ? { template } : {}),
        ...tags
      }
    };

    // 4. Despacho con estrategia configurable + fallback automático
    const primaryProvider = provider || brand.provider || process.env.DEFAULT_EMAIL_PROVIDER || 'ses';
    const strategy = EmailStrategyFactory.resolve(primaryProvider);

    let sendResult;
    try {
      sendResult = await strategy.sendEmail(emailPayload);
    } catch (primaryError) {
      const fallbackProvider = process.env.EMAIL_FALLBACK_PROVIDER || '';
      if (fallbackProvider && fallbackProvider.toLowerCase() !== strategy.providerName) {
        console.warn(
          `[EmailService] Falló proveedor primario ${strategy.providerName} (${primaryError.message}). Intentando fallback con ${fallbackProvider}...`
        );
        const fallbackStrategy = EmailStrategyFactory.resolve(fallbackProvider);
        sendResult = await fallbackStrategy.sendEmail(emailPayload);
      } else {
        console.error(`[EmailService] Error enviando correo vía ${strategy.providerName}:`, primaryError.message);
        throw primaryError;
      }
    }

    return {
      success: true,
      brandId: brand.brandId,
      provider: sendResult.provider,
      messageId: sendResult.messageId,
      sentTo: allowedRecipients,
      suppressed: suppressedRecipients
    };
  }

  /**
   * Envío masivo controlado en lotes (ej: alertas de bajada de precio en Oferty o campañas en Influenty).
   * Controla la concurrencia para respetar los límites de velocidad de AWS SES sin saturar Lambda.
   */
  async sendBatch({
    brandId = 'scraperlabs',
    template,
    subject,
    commonData = {},
    recipients = [],
    provider,
    concurrency = 10
  }) {
    if (!Array.isArray(recipients) || recipients.length === 0) {
      throw new Error('Se requiere un arreglo no vacío en "recipients"');
    }

    const chunkSize = Math.max(1, Math.min(Number(concurrency) || 10, 25));
    const results = [];
    let sent = 0;
    let suppressed = 0;
    let failed = 0;

    for (let i = 0; i < recipients.length; i += chunkSize) {
      const chunk = recipients.slice(i, i + chunkSize);

      const chunkResults = await Promise.all(
        chunk.map(async (entry) => {
          const recipientObj = typeof entry === 'string' ? { to: entry } : entry;
          const to = recipientObj.to || recipientObj.email;
          try {
            const res = await this.sendEmail({
              brandId,
              to,
              subject: recipientObj.subject || subject,
              template: recipientObj.template || template,
              data: {
                ...commonData,
                ...(recipientObj.data || {}),
                ...(recipientObj.name ? { recipientName: recipientObj.name } : {})
              },
              html: recipientObj.html,
              text: recipientObj.text,
              unsubscribeUrl: recipientObj.unsubscribeUrl || commonData.unsubscribeUrl,
              provider,
              tags: recipientObj.tags || {}
            });

            if (res.skipped) {
              suppressed++;
              return { to, status: 'suppressed', reason: res.reason };
            }

            sent++;
            return { to, status: 'sent', messageId: res.messageId, provider: res.provider };
          } catch (error) {
            failed++;
            return { to, status: 'failed', error: error.message };
          }
        })
      );

      results.push(...chunkResults);
    }

    return {
      success: failed < recipients.length,
      brandId,
      total: recipients.length,
      sent,
      suppressed,
      failed,
      results
    };
  }

  /**
   * Procesa notificaciones de AWS SNS conectadas a eventos Bounce y Complaint de AWS SES.
   */
  async handleSesSnsWebhook(payload) {
    const body = typeof payload === 'string' ? JSON.parse(payload) : payload;
    const messageType = body?.Type;

    // Confirmación automática de suscripción al tópico SNS
    if (messageType === 'SubscriptionConfirmation' && body.SubscribeURL) {
      console.log('[EmailService SNS] Confirmando suscripción al tópico AWS SNS...');
      await axios.get(body.SubscribeURL, { timeout: 10000 });
      return { action: 'subscription_confirmed' };
    }

    if (messageType !== 'Notification' || !body.Message) {
      return { action: 'ignored', type: messageType || 'unknown' };
    }

    const event = typeof body.Message === 'string' ? JSON.parse(body.Message) : body.Message;
    const notificationType = event.notificationType || event.eventType;
    const suppressedEmails = [];

    // Rebotes duros (Permanent Bounce) -> agregar a lista de supresión global
    if (notificationType === 'Bounce') {
      const bounceType = event.bounce?.bounceType;
      const bouncedRecipients = event.bounce?.bouncedRecipients || [];

      if (bounceType === 'Permanent') {
        for (const r of bouncedRecipients) {
          if (r.emailAddress) {
            await EmailSuppressionRepository.addSuppression({
              email: r.emailAddress,
              reason: 'BOUNCE',
              brandId: 'global',
              details: `${bounceType}/${event.bounce?.bounceSubType || 'unknown'}: ${r.diagnosticCode || ''}`
            });
            suppressedEmails.push(r.emailAddress);
          }
        }
      }
    }

    // Quejas de spam (Complaint) -> agregar a lista de supresión global inmediatamente
    if (notificationType === 'Complaint') {
      const complainedRecipients = event.complaint?.complainedRecipients || [];
      for (const r of complainedRecipients) {
        if (r.emailAddress) {
          await EmailSuppressionRepository.addSuppression({
            email: r.emailAddress,
            reason: 'COMPLAINT',
            brandId: 'global',
            details: `FeedbackType: ${event.complaint?.complaintFeedbackType || 'abuse'}`
          });
          suppressedEmails.push(r.emailAddress);
        }
      }
    }

    return {
      action: 'processed',
      notificationType,
      suppressedCount: suppressedEmails.length,
      suppressedEmails
    };
  }

  listProviders() {
    return EmailStrategyFactory.listProviders();
  }

  listTemplates() {
    return listEmailTemplates();
  }

  listBrands() {
    return listBrandProfiles();
  }
}

module.exports = new EmailService();
