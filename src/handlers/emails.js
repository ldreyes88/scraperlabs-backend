// src/handlers/emails.js
const EmailService = require('../services/EmailService');
const EmailCampaignService = require('../services/EmailCampaignService');
const EmailSuppressionRepository = require('../repositories/EmailSuppressionRepository');

/**
 * Listar proveedores de correo configurados (SES, Resend)
 */
exports.listProviders = async (req, res, next) => {
  try {
    return res.json({
      success: true,
      data: {
        defaultProvider: process.env.DEFAULT_EMAIL_PROVIDER || 'ses',
        fallbackProvider: process.env.EMAIL_FALLBACK_PROVIDER || null,
        providers: EmailService.listProviders()
      }
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Listar plantillas y perfiles de marca disponibles (Oferty, Influenty, ScraperLabs)
 */
exports.listTemplates = async (req, res, next) => {
  try {
    return res.json({
      success: true,
      data: {
        templates: EmailService.listTemplates(),
        brands: EmailService.listBrands()
      }
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Enviar un correo individual (usado por Oferty, Influenty y ScraperLabs)
 */
exports.sendEmail = async (req, res, next) => {
  try {
    const {
      brandId,
      to,
      subject,
      template,
      data,
      html,
      text,
      from,
      replyTo,
      provider,
      unsubscribeUrl,
      headers,
      tags
    } = req.body || {};

    if (!to) {
      return res.status(400).json({
        success: false,
        error: 'El campo "to" es requerido'
      });
    }

    const resolvedBrandId = brandId || req.tenant?.clientId || 'scraperlabs';

    const result = await EmailService.sendEmail({
      brandId: resolvedBrandId,
      to,
      subject,
      template,
      data,
      html,
      text,
      from,
      replyTo,
      provider,
      unsubscribeUrl,
      headers,
      tags
    });

    return res.json({
      success: result.success,
      data: result
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Enviar correos en lote (ej: alertas de bajada de precio de Oferty a seguidores o campañas en Influenty)
 */
exports.sendBatch = async (req, res, next) => {
  try {
    const {
      brandId,
      template,
      subject,
      commonData,
      recipients,
      provider,
      concurrency
    } = req.body || {};

    if (!Array.isArray(recipients) || recipients.length === 0) {
      return res.status(400).json({
        success: false,
        error: 'El campo "recipients" debe ser un arreglo con al menos un destinatario'
      });
    }

    const resolvedBrandId = brandId || req.tenant?.clientId || 'scraperlabs';

    const result = await EmailService.sendBatch({
      brandId: resolvedBrandId,
      template,
      subject,
      commonData,
      recipients,
      provider,
      concurrency
    });

    return res.json({
      success: result.success,
      data: result
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Listar correos en lista de supresión (rebotes, quejas de spam, desuscripciones)
 */
exports.listSuppressions = async (req, res, next) => {
  try {
    const limit = Number(req.query.limit) || 100;
    const items = await EmailSuppressionRepository.listSuppressions(limit);
    return res.json({
      success: true,
      data: items
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Agregar correo a la lista de supresión (desuscripción o bloqueo manual)
 */
exports.addSuppression = async (req, res, next) => {
  try {
    const { email, reason = 'UNSUBSCRIBE', brandId = 'global', details = '' } = req.body || {};
    if (!email) {
      return res.status(400).json({
        success: false,
        error: 'El campo "email" es requerido'
      });
    }

    const item = await EmailSuppressionRepository.addSuppression({
      email,
      reason,
      brandId,
      details
    });

    return res.status(201).json({
      success: true,
      data: item
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Eliminar correo de la lista de supresión
 */
exports.removeSuppression = async (req, res, next) => {
  try {
    const { email } = req.params;
    await EmailSuppressionRepository.removeSuppression(decodeURIComponent(email));
    return res.json({
      success: true,
      message: 'Correo removido de la lista de supresión'
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Webhook público para eventos de AWS SNS (Bounces y Complaints de AWS SES).
 * AWS SNS suele enviar Content-Type: text/plain con JSON en el cuerpo.
 */
exports.handleSesWebhook = async (req, res) => {
  try {
    const payload = typeof req.body === 'string' ? JSON.parse(req.body) : req.body;
    const result = await EmailService.handleSesSnsWebhook(payload);
    console.log('[SES SNS Webhook] Procesado:', JSON.stringify(result));
    return res.status(200).json({ success: true, data: result });
  } catch (error) {
    console.error('[SES SNS Webhook Error]:', error.message);
    return res.status(200).json({ success: false, error: error.message });
  }
};

// =============================================================================
// CAMPAÑAS Y PLANTILLAS POR EMPRESA GESTIONADA
// =============================================================================

/**
 * Listar todas las empresas gestionadas (perfiles base + clientes DynamoDB)
 */
exports.listCompanies = async (req, res, next) => {
  try {
    const companies = await EmailCampaignService.listManagedCompanies();
    return res.json({ success: true, data: companies });
  } catch (error) {
    next(error);
  }
};

/**
 * Listar campañas/plantillas (opcional ?brandId=oferty)
 */
exports.listCampaigns = async (req, res, next) => {
  try {
    const brandId = req.query.brandId || null;
    const campaigns = await EmailCampaignService.listCampaigns(brandId);
    return res.json({ success: true, data: campaigns });
  } catch (error) {
    next(error);
  }
};

/**
 * Obtener detalle de una campaña + historial reciente de envíos
 */
exports.getCampaign = async (req, res, next) => {
  try {
    const { brandId, campaignId } = req.params;
    const campaign = await EmailCampaignService.getCampaign(brandId, campaignId);
    if (!campaign) {
      return res.status(404).json({ success: false, error: 'Campaña no encontrada' });
    }
    return res.json({ success: true, data: campaign });
  } catch (error) {
    next(error);
  }
};

/**
 * Crear una nueva campaña/plantilla para una empresa gestionada
 */
exports.createCampaign = async (req, res, next) => {
  try {
    const campaign = await EmailCampaignService.createCampaign(req.body || {});
    return res.status(201).json({ success: true, data: campaign });
  } catch (error) {
    next(error);
  }
};

/**
 * Actualizar una campaña/plantilla existente
 */
exports.updateCampaign = async (req, res, next) => {
  try {
    const { brandId, campaignId } = req.params;
    const updated = await EmailCampaignService.updateCampaign(brandId, campaignId, req.body || {});
    return res.json({ success: true, data: updated });
  } catch (error) {
    next(error);
  }
};

/**
 * Eliminar una campaña/plantilla
 */
exports.deleteCampaign = async (req, res, next) => {
  try {
    const { brandId, campaignId } = req.params;
    await EmailCampaignService.deleteCampaign(brandId, campaignId);
    return res.json({ success: true, message: 'Campaña eliminada' });
  } catch (error) {
    next(error);
  }
};

/**
 * Renderizar vista previa HTML de una campaña (borrador o guardada)
 */
exports.previewCampaign = async (req, res, next) => {
  try {
    const { campaign, recipient } = req.body || {};
    const draft = campaign || req.body || {};
    const rendered = await EmailCampaignService.renderCampaign(draft, recipient || { name: 'Luis', email: 'usuario@ejemplo.com' });
    return res.json({
      success: true,
      data: {
        subject: rendered.subject,
        html: rendered.html,
        text: rendered.text
      }
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Consultar audiencia pendiente (usuarios nuevos y antiguos sin envío previo)
 */
exports.getCampaignAudience = async (req, res, next) => {
  try {
    const { brandId, campaignId } = req.params;
    const result = await EmailCampaignService.dispatchCampaign(brandId, campaignId, { dryRun: true });
    return res.json({ success: true, data: result });
  } catch (error) {
    next(error);
  }
};

/**
 * Enviar correo de prueba de una campaña (no marca al destinatario como enviado)
 */
exports.sendCampaignTest = async (req, res, next) => {
  try {
    const { brandId, campaignId } = req.params;
    const { to, recipientName, provider } = req.body || {};
    if (!to) {
      return res.status(400).json({ success: false, error: 'El campo "to" es requerido' });
    }
    const result = await EmailCampaignService.sendTest(brandId, campaignId, {
      to,
      recipientName,
      provider
    });
    return res.json({ success: result.success, data: result });
  } catch (error) {
    next(error);
  }
};

/**
 * Despachar campaña únicamente a usuarios pendientes (nuevos y antiguos sin envío previo)
 */
exports.sendCampaign = async (req, res, next) => {
  try {
    const { brandId, campaignId } = req.params;
    const { limit = 100, dryRun = false, provider, manualRecipients } = req.body || {};
    const result = await EmailCampaignService.dispatchCampaign(brandId, campaignId, {
      limit,
      dryRun: Boolean(dryRun),
      provider,
      manualRecipientsOverride: manualRecipients || null
    });
    return res.json({ success: true, data: result });
  } catch (error) {
    next(error);
  }
};

/**
 * Crear (idempotente) la campaña oficial "Campaña de bienvenida a Oferty"
 */
exports.seedOfertyWelcome = async (req, res, next) => {
  try {
    const result = await EmailCampaignService.seedOfertyWelcomeCampaign();
    return res.status(result.created ? 201 : 200).json({ success: true, data: result });
  } catch (error) {
    next(error);
  }
};

/**
 * Crear (idempotente) la campaña oficial "Campaña de bienvenida a AgentyLabs"
 */
exports.seedAgentyLabsWelcome = async (req, res, next) => {
  try {
    const result = await EmailCampaignService.seedAgentyLabsWelcomeCampaign();
    return res.status(result.created ? 201 : 200).json({ success: true, data: result });
  } catch (error) {
    next(error);
  }
};
