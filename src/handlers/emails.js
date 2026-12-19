// src/handlers/emails.js
const EmailService = require('../services/EmailService');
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
