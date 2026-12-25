// src/handlers/whatsapp.js
const WhatsAppService = require('../services/WhatsAppService');
const BotRepository = require('../repositories/BotRepository');
const { hasCapability } = require('../config/plans');

const canAccessBot = (tenant, bot) => {
  if (!tenant || tenant.isAdmin) return true;
  if (!bot) return false;
  if (Array.isArray(tenant.clientIds) && tenant.clientIds.includes(bot.clientId)) return true;
  if (tenant.userId && bot.ownerUserId && bot.ownerUserId === tenant.userId) return true;
  return false;
};

const ensureBotWhatsAppPermission = async (req, botId) => {
  const bot = await BotRepository.getById(botId);
  if (!bot) {
    const err = new Error(`Bot ${botId} no encontrado`);
    err.statusCode = 404;
    throw err;
  }
  if (!canAccessBot(req.tenant, bot)) {
    const err = new Error('No tienes permisos para administrar este bot');
    err.statusCode = 403;
    throw err;
  }
  if (req.tenant && !req.tenant.isAdmin && !hasCapability(req.tenant.allowedCapabilities, 'whatsapp')) {
    const err = new Error(
      `Tu plan (${req.tenant.planName || req.tenant.plan}) no incluye conexión a WhatsApp Cloud API. Mejora tu plan para activar WhatsApp.`
    );
    err.statusCode = 403;
    err.code = 'PLAN_CAPABILITY_RESTRICTED';
    throw err;
  }
  return bot;
};

/**
 * Verificación del Webhook de Meta (WhatsApp Cloud API)
 * Meta realiza una petición GET con hub.mode, hub.verify_token y hub.challenge
 */
exports.verifyWebhook = async (req, res, next) => {
  try {
    const { botId } = req.params;
    const mode = req.query['hub.mode'];
    const token = req.query['hub.verify_token'];
    const challenge = req.query['hub.challenge'];

    let expectedToken = process.env.WHATSAPP_VERIFY_TOKEN || 'scraperlabs_whatsapp_verify_token';

    if (botId) {
      const bot = await BotRepository.getById(botId);
      if (bot?.channels?.whatsapp?.verifyToken) {
        expectedToken = bot.channels.whatsapp.verifyToken;
      }
    }

    if (mode === 'subscribe' && token === expectedToken) {
      console.log(`[WhatsApp Webhook] Verificado exitosamente${botId ? ` para el bot ${botId}` : ''}`);
      return res.status(200).send(challenge);
    } else {
      console.warn(`[WhatsApp Webhook] Fallo en la verificación. Token recibido: ${token}, Token esperado: ${expectedToken}`);
      return res.status(403).json({ error: 'Verification token mismatch' });
    }
  } catch (error) {
    next(error);
  }
};

/**
 * Recepción de eventos y mensajes entrantes de Meta (WhatsApp Cloud API)
 * Meta envía una petición POST cuando el usuario envía un mensaje
 */
exports.handleWebhook = async (req, res, next) => {
  try {
    const { botId } = req.params;
    const payload = req.body;

    console.log('[WhatsApp Webhook] Payload recibido:', JSON.stringify(payload));

    // En AWS Lambda NO podemos dejar promesas flotantes en segundo plano
    // porque el runtime congela el contenedor al responder. Esperamos el procesamiento:
    try {
      const result = await WhatsAppService.handleIncomingWebhook(payload, botId);
      console.log('[WhatsApp Webhook] Resultado de procesamiento:', JSON.stringify(result));
    } catch (err) {
      console.error('[WhatsApp Webhook Error] Falló procesamiento de mensaje entrante:', err);
    }

    return res.status(200).json({ status: 'EVENT_RECEIVED' });
  } catch (error) {
    console.error('[WhatsApp Webhook Handler Error]:', error);
    return res.status(200).json({ status: 'EVENT_RECEIVED' });
  }
};

/**
 * Endpoint manual para enviar un mensaje de prueba o notificación vía WhatsApp
 */
exports.sendMessage = async (req, res, next) => {
  try {
    const { to, text, botId } = req.body;

    if (!to || !text) {
      return res.status(400).json({
        success: false,
        message: 'Los campos "to" y "text" son requeridos'
      });
    }

    let bot = null;
    if (botId) {
      bot = await BotRepository.getById(botId);
    }

    const result = await WhatsAppService.sendTextMessage({ to, text, bot });

    return res.json({
      success: result.success,
      data: result
    });
  } catch (error) {
    next(error);
  }
};

/**
 * GET /api/whatsapp/waba/numbers
 * Lista los números disponibles en la WABA de Meta.
 * Si se envía `botId`, usa el WABA ID y Access Token propios del bot (con fallback a globales para admin).
 */
exports.listWabaNumbers = async (req, res, next) => {
  try {
    const { wabaId, botId } = req.query || {};
    let bot = null;

    if (botId) {
      bot = await ensureBotWhatsAppPermission(req, botId);
    } else if (!req.tenant?.isAdmin && !wabaId) {
      return res.status(403).json({
        success: false,
        message: 'Solo administradores pueden consultar el inventario global de la WABA.'
      });
    }

    const botWa = bot?.channels?.whatsapp || {};
    const resolvedWabaId = String(wabaId || botWa.wabaId || '').trim();
    const resolvedToken = String(botWa.accessToken || '').trim();

    if (!req.tenant?.isAdmin && !resolvedWabaId && !resolvedToken) {
      return res.status(403).json({
        success: false,
        message: 'Este bot aún no tiene una WABA propia configurada.'
      });
    }

    const result = await WhatsAppService.listWabaPhoneNumbers({
      wabaId: resolvedWabaId,
      accessToken: resolvedToken
    });
    if (!result.success) {
      return res.status(result.status || 400).json({
        success: false,
        message: result.error || 'No se pudieron consultar los números de la WABA.'
      });
    }

    return res.json({
      success: true,
      wabaId: result.wabaId,
      data: result.data
    });
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({ success: false, code: error.code, message: error.message });
    }
    next(error);
  }
};

/**
 * POST /api/bots/:botId/whatsapp/provision
 * Paso 1: Crea/registra el número en la WABA de Meta y guarda el phoneNumberId en el bot.
 */
exports.provisionBotNumber = async (req, res, next) => {
  try {
    const { botId } = req.params;
    const bot = await ensureBotWhatsAppPermission(req, botId);
    const { cc = '57', phoneNumber, verifiedName, wabaId, twoStepPin, accessToken } = req.body || {};

    const result = await WhatsAppService.addPhoneNumberToWaba({
      bot,
      wabaId,
      cc,
      phoneNumber,
      verifiedName: verifiedName || bot.name,
      accessToken
    });

    if (!result.success || !result.phoneNumberId) {
      return res.status(result.status || 400).json({
        success: false,
        message: result.error || 'Meta no permitió registrar el número en la WABA.'
      });
    }

    const prevWa = bot.channels?.whatsapp || {};
    const nextWa = {
      ...prevWa,
      enabled: true,
      phoneNumber: result.fullPhoneNumber,
      phoneNumberId: result.phoneNumberId,
      wabaId: result.wabaId || prevWa.wabaId || '',
      verifiedName: result.verifiedName,
      provisioningStatus: 'pending_verification',
      ...(twoStepPin ? { twoStepPin: String(twoStepPin).replace(/\D/g, '').slice(0, 6) } : {}),
      ...(accessToken ? { accessToken: String(accessToken).trim() } : {})
    };

    const updatedBot = await BotRepository.update(botId, {
      channels: {
        ...(bot.channels || { web: { enabled: true, allowedDomains: ['*'] } }),
        whatsapp: nextWa
      }
    });

    return res.status(201).json({
      success: true,
      message: `Número registrado en Meta WABA (Phone Number ID: ${result.phoneNumberId}). Ahora solicita el código de verificación.`,
      phoneNumberId: result.phoneNumberId,
      fullPhoneNumber: result.fullPhoneNumber,
      data: updatedBot
    });
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({ success: false, code: error.code, message: error.message });
    }
    next(error);
  }
};

/**
 * POST /api/bots/:botId/whatsapp/request-code
 * Paso 2: Solicita código OTP de 6 dígitos por SMS o llamada (VOICE).
 */
exports.requestBotVerificationCode = async (req, res, next) => {
  try {
    const { botId } = req.params;
    const bot = await ensureBotWhatsAppPermission(req, botId);
    const { codeMethod = 'SMS', language = 'es', phoneNumberId } = req.body || {};

    const result = await WhatsAppService.requestVerificationCode({
      bot,
      phoneNumberId,
      codeMethod,
      language
    });

    if (!result.success) {
      return res.status(result.status || 400).json({
        success: false,
        message: result.error || 'No se pudo solicitar el código de verificación a Meta.'
      });
    }

    return res.json({
      success: true,
      message: `Código enviado por ${result.codeMethod === 'VOICE' ? 'llamada telefónica' : 'SMS'}. Ingresa los 6 dígitos para verificar.`,
      data: result
    });
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({ success: false, code: error.code, message: error.message });
    }
    next(error);
  }
};

/**
 * POST /api/bots/:botId/whatsapp/verify-code
 * Paso 3: Verifica el código OTP de 6 dígitos en Meta.
 */
exports.verifyBotCode = async (req, res, next) => {
  try {
    const { botId } = req.params;
    const bot = await ensureBotWhatsAppPermission(req, botId);
    const { code, phoneNumberId } = req.body || {};

    const result = await WhatsAppService.verifyCode({ bot, phoneNumberId, code });
    if (!result.success) {
      return res.status(result.status || 400).json({
        success: false,
        message: result.error || 'Código de verificación inválido o expirado.'
      });
    }

    const prevWa = bot.channels?.whatsapp || {};
    await BotRepository.update(botId, {
      channels: {
        ...(bot.channels || {}),
        whatsapp: {
          ...prevWa,
          provisioningStatus: 'verified'
        }
      }
    });

    return res.json({
      success: true,
      message: 'Número verificado correctamente en Meta. Ahora actívalo con tu PIN 2FA de 6 dígitos.',
      data: result
    });
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({ success: false, code: error.code, message: error.message });
    }
    next(error);
  }
};

/**
 * POST /api/bots/:botId/whatsapp/register
 * Paso 4: Registra/activa el número en Cloud API usando el PIN 2FA de 6 dígitos.
 */
exports.registerBotNumber = async (req, res, next) => {
  try {
    const { botId } = req.params;
    const bot = await ensureBotWhatsAppPermission(req, botId);
    const { pin, phoneNumberId } = req.body || {};
    const cleanPin = String(pin || bot.channels?.whatsapp?.twoStepPin || '').replace(/\D/g, '').slice(0, 6);

    const result = await WhatsAppService.registerPhoneNumber({ bot, phoneNumberId, pin: cleanPin });
    if (!result.success) {
      return res.status(result.status || 400).json({
        success: false,
        message: result.error || 'No se pudo activar la línea en WhatsApp Cloud API.'
      });
    }

    const prevWa = bot.channels?.whatsapp || {};
    const updatedBot = await BotRepository.update(botId, {
      channels: {
        ...(bot.channels || {}),
        whatsapp: {
          ...prevWa,
          enabled: true,
          twoStepPin: cleanPin,
          provisioningStatus: 'registered'
        }
      }
    });

    return res.json({
      success: true,
      message: '¡Línea activada exitosamente en WhatsApp Cloud API! Ya puede enviar y recibir mensajes.',
      data: updatedBot
    });
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({ success: false, code: error.code, message: error.message });
    }
    next(error);
  }
};

/**
 * GET /api/bots/:botId/whatsapp/status
 * Consulta el estado actual del número en Meta Graph API.
 */
exports.getBotWhatsAppStatus = async (req, res, next) => {
  try {
    const { botId } = req.params;
    const bot = await ensureBotWhatsAppPermission(req, botId);
    const result = await WhatsAppService.getPhoneNumberStatus({ bot });

    if (!result.success) {
      return res.status(result.status || 400).json({
        success: false,
        message: result.error || 'No se pudo consultar el estado del número en Meta.'
      });
    }

    return res.json({
      success: true,
      data: result.data
    });
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({ success: false, code: error.code, message: error.message });
    }
    next(error);
  }
};

/**
 * PUT /api/bots/:botId/whatsapp/profile
 * Actualiza el perfil público de WhatsApp Business (about, description, vertical, email, address, websites).
 */
exports.updateBotWhatsAppProfile = async (req, res, next) => {
  try {
    const { botId } = req.params;
    const bot = await ensureBotWhatsAppPermission(req, botId);
    const { about, description, vertical, email, address, websites } = req.body || {};

    const result = await WhatsAppService.updateBusinessProfile({
      bot,
      about,
      description,
      vertical,
      email,
      address,
      websites
    });

    if (!result.success) {
      return res.status(result.status || 400).json({
        success: false,
        message: result.error || 'No se pudo actualizar el perfil de WhatsApp Business.'
      });
    }

    const prevWa = bot.channels?.whatsapp || {};
    const updatedBot = await BotRepository.update(botId, {
      channels: {
        ...(bot.channels || {}),
        whatsapp: {
          ...prevWa,
          businessProfile: {
            about: about || '',
            description: description || '',
            vertical: vertical || '',
            email: email || '',
            address: address || '',
            websites: Array.isArray(websites) ? websites : []
          }
        }
      }
    });

    return res.json({
      success: true,
      message: 'Perfil de WhatsApp Business actualizado correctamente en Meta.',
      data: updatedBot
    });
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({ success: false, code: error.code, message: error.message });
    }
    next(error);
  }
};
