// src/handlers/bots.js
const BotRepository = require('../repositories/BotRepository');
const BotKnowledgeRepository = require('../repositories/BotKnowledgeRepository');
const BotRecordRepository = require('../repositories/BotRecordRepository');
const PipelineRepository = require('../repositories/PipelineRepository');
const BotTrainingService = require('../services/BotTrainingService');
const BotConfigResolver = require('../services/orchestrator/BotConfigResolver');
const {
  NODE_CATALOG,
  buildDefaultFlowFromBot,
  validateFlowDefinition
} = require('../services/orchestrator/flow/BotFlowCompiler');
const S3MediaService = require('../services/S3MediaService');
const WhatsAppService = require('../services/WhatsAppService');
const { hasCapability } = require('../config/plans');
const { resolveAdminPanels } = require('../config/botTemplates');
const { sanitizePaymentConfig, mergePaymentConfig } = require('../utils/paymentConfigSanitizer');
const { successResponse, errorResponse } = require('../utils/response');

const canAccessBot = (tenant, bot) => {
  if (!tenant || tenant.isAdmin) return true;
  if (!bot) return false;
  if (Array.isArray(tenant.clientIds) && tenant.clientIds.includes(bot.clientId)) return true;
  if (tenant.userId && bot.ownerUserId && bot.ownerUserId === tenant.userId) return true;
  return false;
};

/**
 * Obtener todos los bots (estrictamente aislados por workspace/empresa para usuarios no admin)
 */
exports.getAllBots = async (req, res, next) => {
  try {
    const { clientId } = req.query;
    const tenant = req.tenant;
    let bots = [];

    // Si el usuario no es admin, restringir SIEMPRE a sus workspaces/empresas autorizadas
    if (tenant && !tenant.isAdmin) {
      const allowedClientIds = Array.isArray(tenant.clientIds) ? tenant.clientIds : [];
      if (allowedClientIds.length === 0) {
        return res.json({ success: true, data: [], total: 0 });
      }

      if (clientId && allowedClientIds.includes(clientId)) {
        bots = await BotRepository.getByClientId(clientId);
      } else {
        const botsPromises = allowedClientIds.map(cId => BotRepository.getByClientId(cId));
        const botsArrays = await Promise.all(botsPromises);
        bots = botsArrays.flat();
      }
    } else if (clientId) {
      bots = await BotRepository.getByClientId(clientId);
    } else {
      bots = await BotRepository.getAll();
    }

    return res.json({
      success: true,
      data: bots.map((b) => ({
        ...b,
        adminPanels: resolveAdminPanels(b)
      })),
      total: bots.length,
      plan: tenant?.plan || 'free',
      planName: tenant?.planName || 'Prueba Gratis',
      aiEnabled: tenant?.aiEnabled ?? false,
      allowedCapabilities: tenant?.allowedCapabilities || ['web_chat'],
      allowedTemplates: tenant?.allowedTemplates || ['services'],
      planLimits: tenant?.planLimits || null
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Obtener un bot por su ID
 */
exports.getBot = async (req, res, next) => {
  try {
    const { botId } = req.params;
    const bot = await BotRepository.getById(botId);

    if (!bot) {
      return res.status(404).json({
        success: false,
        message: `Bot ${botId} no encontrado`
      });
    }

    if (!canAccessBot(req.tenant, bot)) {
      return res.status(403).json({
        success: false,
        message: 'No tienes permisos para acceder a este bot'
      });
    }

    return res.json({
      success: true,
      data: {
        ...bot,
        adminPanels: resolveAdminPanels(bot),
        ...(bot.paymentConfig ? { paymentConfig: sanitizePaymentConfig(bot.paymentConfig) } : {})
      }
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Obtener la base de conocimiento de un bot
 */
exports.getBotKnowledge = async (req, res, next) => {
  try {
    const { botId } = req.params;
    const bot = await BotRepository.getById(botId);
    if (!bot) {
      return res.status(404).json({ success: false, message: `Bot ${botId} no encontrado` });
    }
    if (!canAccessBot(req.tenant, bot)) {
      return res.status(403).json({ success: false, message: 'No tienes permisos para acceder a este bot' });
    }

    const knowledge = await BotKnowledgeRepository.getByBotId(botId);

    return res.json({
      success: true,
      data: knowledge,
      total: knowledge.length
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Crear o agregar un ítem de conocimiento manualmente
 */
exports.createKnowledgeItem = async (req, res, next) => {
  try {
    const { botId } = req.params;
    const { title, summary, services, faqs, sourceUrl } = req.body;

    const bot = await BotRepository.getById(botId);
    if (!bot) {
      return res.status(404).json({ success: false, message: `Bot ${botId} no encontrado` });
    }
    if (!canAccessBot(req.tenant, bot)) {
      return res.status(403).json({ success: false, message: 'No tienes permisos para modificar este bot' });
    }

    const item = await BotKnowledgeRepository.create({
      botId,
      sourceUrl: sourceUrl || 'Manual',
      title: title || 'Conocimiento Manual',
      summary: summary || '',
      services: services || [],
      faqs: faqs || []
    });

    return res.status(201).json({
      success: true,
      data: item,
      message: 'Conocimiento agregado exitosamente'
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Actualizar un ítem de conocimiento específico
 */
exports.updateKnowledgeItem = async (req, res, next) => {
  try {
    const { knowledgeId } = req.params;
    const existing = await BotKnowledgeRepository.getById(knowledgeId);

    if (!existing) {
      return res.status(404).json({ success: false, message: `Conocimiento ${knowledgeId} no encontrado` });
    }

    const bot = await BotRepository.getById(existing.botId);
    if (bot && !canAccessBot(req.tenant, bot)) {
      return res.status(403).json({ success: false, message: 'No tienes permisos para modificar este conocimiento' });
    }

    const updated = await BotKnowledgeRepository.create({
      ...existing,
      ...req.body,
      knowledgeId
    });

    return res.json({
      success: true,
      data: updated,
      message: 'Conocimiento actualizado exitosamente'
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Eliminar un ítem de conocimiento específico
 */
exports.deleteKnowledgeItem = async (req, res, next) => {
  try {
    const { knowledgeId } = req.params;
    const existing = await BotKnowledgeRepository.getById(knowledgeId);
    if (existing) {
      const bot = await BotRepository.getById(existing.botId);
      if (bot && !canAccessBot(req.tenant, bot)) {
        return res.status(403).json({ success: false, message: 'No tienes permisos para eliminar este conocimiento' });
      }
    }

    await BotKnowledgeRepository.delete(knowledgeId);

    return res.json({
      success: true,
      message: `Conocimiento ${knowledgeId} eliminado exitosamente`
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Crear un nuevo bot (con asignación automática de workspace y validación de cuota por plan)
 */
exports.createBot = async (req, res, next) => {
  try {
    const {
      botId,
      name,
      clientId: requestedClientId,
      systemPrompt,
      avatarUrl,
      channels,
      targetUrls,
      template: requestedTemplate,
      capabilities: requestedCapabilities,
      aiEnabled: requestedAiEnabled,
      aiConfig: requestedAiConfig,
      commerceConfig: requestedCommerceConfig,
      bookingConfig: requestedBookingConfig,
      leadConfig: requestedLeadConfig,
      liveCommerceConfig: requestedLiveCommerceConfig,
      followUpConfig: requestedFollowUpConfig,
      paymentConfig: requestedPaymentConfig,
      interactiveTriggers: requestedInteractiveTriggers,
      flow: requestedFlow,
      adminPanels: requestedAdminPanels
    } = req.body;
    const tenant = req.tenant;

    let resolvedClientId = requestedClientId;
    let resolvedTemplate = requestedTemplate || 'services';
    let resolvedCapabilities = Array.isArray(requestedCapabilities) ? [...requestedCapabilities] : [];
    let resolvedChannels = channels || {
      web: { enabled: true, allowedDomains: ['*'] },
      whatsapp: { enabled: false, phoneNumber: '' }
    };
    let resolvedTargetUrls = Array.isArray(targetUrls) ? targetUrls : [];
    let resolvedAiEnabled = requestedAiEnabled !== false;

    if (tenant && !tenant.isAdmin) {
      const allowed = Array.isArray(tenant.clientIds) ? tenant.clientIds : [];
      resolvedClientId =
        requestedClientId && allowed.includes(requestedClientId)
          ? requestedClientId
          : tenant.defaultClientId;

      // Validar cuota de bots según el plan del usuario
      const maxBots = tenant.planLimits?.maxBots ?? 1;
      const botsArrays = await Promise.all(allowed.map((cId) => BotRepository.getByClientId(cId)));
      const currentBotCount = botsArrays.flat().length;
      if (currentBotCount >= maxBots) {
        return res.status(403).json({
          success: false,
          code: 'PLAN_LIMIT_REACHED',
          message: `Alcanzaste el límite de tu plan ${tenant.planName || tenant.plan} (${maxBots} agente${maxBots === 1 ? '' : 's'}). Mejora tu plan para crear más agentes.`
        });
      }

      const allowedCaps = Array.isArray(tenant.allowedCapabilities) ? tenant.allowedCapabilities : ['web_chat'];
      const allowedTemplates = Array.isArray(tenant.allowedTemplates) ? tenant.allowedTemplates : ['services'];

      if (!allowedTemplates.includes(resolvedTemplate)) {
        return res.status(403).json({
          success: false,
          code: 'PLAN_CAPABILITY_RESTRICTED',
          message: `Tu plan (${tenant.planName || tenant.plan}) no incluye la plantilla "${resolvedTemplate}". Mejora tu plan para crear este tipo de agente.`
        });
      }

      for (const cap of resolvedCapabilities) {
        if (['appointments', 'catalog'].includes(cap) && !hasCapability(allowedCaps, cap)) {
          return res.status(403).json({
            success: false,
            code: 'PLAN_CAPABILITY_RESTRICTED',
            message: `Tu plan (${tenant.planName || tenant.plan}) no incluye el módulo "${cap === 'appointments' ? 'Agenda y Citas' : 'Catálogo y Pedidos'}".`
          });
        }
      }

      if (resolvedChannels?.whatsapp?.enabled && !hasCapability(allowedCaps, 'whatsapp')) {
        return res.status(403).json({
          success: false,
          code: 'PLAN_CAPABILITY_RESTRICTED',
          message: `Tu plan (${tenant.planName || tenant.plan}) no incluye conexión a WhatsApp Cloud API. Mejora tu plan para activar WhatsApp.`
        });
      }

      if (resolvedTargetUrls.length > 0 && !hasCapability(allowedCaps, 'rag_scraping')) {
        resolvedTargetUrls = [];
      }

      // En planes sin IA (free / basic_flows), forzar aiEnabled = false
      resolvedAiEnabled = Boolean(tenant.aiEnabled);
    }

    if (!botId || !name || !resolvedClientId) {
      return res.status(400).json({
        success: false,
        message: 'botId, name y clientId son campos requeridos'
      });
    }

    const existing = await BotRepository.getById(botId);
    if (existing) {
      return res.status(409).json({
        success: false,
        message: `El bot con ID '${botId}' ya existe`
      });
    }

    const normalizedAiConfig = requestedAiConfig
      ? {
          ...requestedAiConfig,
          enabled: resolvedAiEnabled && requestedAiConfig.enabled !== false,
          mode: resolvedAiEnabled ? (requestedAiConfig.mode || 'hybrid') : 'off'
        }
      : {
          enabled: resolvedAiEnabled,
          mode: resolvedAiEnabled ? 'hybrid' : 'off'
        };

    const newBot = await BotRepository.create({
      botId,
      name,
      clientId: resolvedClientId,
      ownerUserId: tenant?.userId || req.user?.userId || null,
      ownerEmail: tenant?.email || req.user?.email || null,
      template: resolvedTemplate,
      capabilities: resolvedCapabilities,
      aiEnabled: resolvedAiEnabled,
      aiConfig: normalizedAiConfig,
      ...(requestedCommerceConfig ? { commerceConfig: requestedCommerceConfig } : {}),
      ...(requestedBookingConfig ? { bookingConfig: requestedBookingConfig } : {}),
      ...(requestedLeadConfig ? { leadConfig: requestedLeadConfig } : {}),
      ...(requestedLiveCommerceConfig ? { liveCommerceConfig: requestedLiveCommerceConfig } : {}),
      ...(requestedFollowUpConfig ? { followUpConfig: requestedFollowUpConfig } : {}),
      ...(requestedPaymentConfig ? { paymentConfig: requestedPaymentConfig } : {}),
      ...(Array.isArray(requestedInteractiveTriggers) ? { interactiveTriggers: requestedInteractiveTriggers } : {}),
      ...(requestedFlow ? { flow: requestedFlow } : {}),
      ...((!tenant || tenant.isAdmin) && requestedAdminPanels && typeof requestedAdminPanels === 'object'
        ? {
            adminPanels: {
              aiEngine: Boolean(requestedAdminPanels.aiEngine),
              payments: Boolean(requestedAdminPanels.payments)
            }
          }
        : {}),
      systemPrompt: resolvedAiEnabled ? (systemPrompt || '') : '',
      avatarUrl: avatarUrl || '/images/scrapy.png',
      targetUrls: resolvedTargetUrls,
      channels: resolvedChannels,
      branding: req.body.branding || {
        primaryColor: '#4f46e5',
        secondaryColor: '#f97316',
        welcomeMessage: `¡Hola! Soy ${name}. ¿En qué te puedo ayudar hoy?`,
        quickSuggestions: [
          '¿Qué servicios ofrecen?',
          'Cotizar un proyecto',
          'Hablar con un asesor'
        ]
      }
    });

    return res.status(201).json({
      success: true,
      data: newBot,
      message: `Bot ${botId} creado exitosamente`
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Actualizar configuración de un bot
 */
exports.updateBot = async (req, res, next) => {
  try {
    const { botId } = req.params;
    const existing = await BotRepository.getById(botId);
    if (!existing) {
      return res.status(404).json({ success: false, message: `Bot ${botId} no encontrado` });
    }

    if (!canAccessBot(req.tenant, existing)) {
      return res.status(403).json({
        success: false,
        message: 'No tienes permisos para modificar este bot'
      });
    }

    const payload = { ...req.body };

    // Impedir que un usuario no admin mueva el bot a un tenant que no le pertenece o active funciones fuera de su plan
    if (req.tenant && !req.tenant.isAdmin) {
      delete payload.adminPanels;
      if (payload.clientId && !req.tenant.clientIds.includes(payload.clientId)) {
        payload.clientId = existing.clientId;
      }
      if (!payload.clientId) {
        payload.clientId = existing.clientId;
      }

      const allowedCaps = Array.isArray(req.tenant.allowedCapabilities) ? req.tenant.allowedCapabilities : ['web_chat'];
      if (payload.channels?.whatsapp?.enabled && !hasCapability(allowedCaps, 'whatsapp')) {
        return res.status(403).json({
          success: false,
          code: 'PLAN_CAPABILITY_RESTRICTED',
          message: `Tu plan (${req.tenant.planName || req.tenant.plan}) no incluye conexión a WhatsApp Cloud API.`
        });
      }
      if (!req.tenant.aiEnabled) {
        payload.aiEnabled = false;
        payload.aiConfig = {
          ...(existing?.aiConfig || {}),
          ...(payload.aiConfig || {}),
          enabled: false,
          mode: 'off'
        };
      }
    }

    // Mantener sincronizados `aiEnabled` y `aiConfig`
    if (payload.aiConfig && payload.aiEnabled === undefined) {
      if (payload.aiConfig.enabled === false || payload.aiConfig.mode === 'off') {
        payload.aiEnabled = false;
      } else if (payload.aiConfig.enabled === true) {
        payload.aiEnabled = true;
      }
    } else if (payload.aiEnabled !== undefined && payload.aiConfig === undefined && existing?.aiConfig) {
      payload.aiConfig = {
        ...existing.aiConfig,
        enabled: Boolean(payload.aiEnabled),
        mode: payload.aiEnabled
          ? existing.aiConfig.mode === 'off'
            ? 'hybrid'
            : existing.aiConfig.mode || 'hybrid'
          : 'off'
      };
    }

    // Preservar accessToken/verifyToken existentes si el formulario no envió uno nuevo
    if (payload.channels?.whatsapp) {
      const prevWa = existing?.channels?.whatsapp || {};
      const nextWa = { ...payload.channels.whatsapp };

      if (!nextWa.accessToken && prevWa.accessToken && !nextWa.clearAccessToken) {
        nextWa.accessToken = prevWa.accessToken;
      }
      if (!nextWa.verifyToken && prevWa.verifyToken) {
        nextWa.verifyToken = prevWa.verifyToken;
      }
      if (!nextWa.wabaId && prevWa.wabaId) {
        nextWa.wabaId = prevWa.wabaId;
      }
      if (!nextWa.verifiedName && prevWa.verifiedName) {
        nextWa.verifiedName = prevWa.verifiedName;
      }
      if (!nextWa.provisioningStatus && prevWa.provisioningStatus) {
        nextWa.provisioningStatus = prevWa.provisioningStatus;
      }
      if (!nextWa.businessProfile && prevWa.businessProfile) {
        nextWa.businessProfile = prevWa.businessProfile;
      }
      if (!nextWa.connectionMode && prevWa.connectionMode) {
        nextWa.connectionMode = prevWa.connectionMode;
      }
      if (!nextWa.leadNotificationNumber && prevWa.leadNotificationNumber) {
        nextWa.leadNotificationNumber = prevWa.leadNotificationNumber;
      }
      if (nextWa.notifyLeads === undefined && prevWa.notifyLeads !== undefined) {
        nextWa.notifyLeads = prevWa.notifyLeads;
      }
      delete nextWa.clearAccessToken;
      payload.channels = {
        ...(existing?.channels || {}),
        ...payload.channels,
        whatsapp: nextWa
      };
    }

    if (payload.paymentConfig !== undefined) {
      payload.paymentConfig = mergePaymentConfig(existing?.paymentConfig, payload.paymentConfig);
    }

    if ((!req.tenant || req.tenant.isAdmin) && payload.adminPanels && typeof payload.adminPanels === 'object') {
      payload.adminPanels = {
        aiEngine: Boolean(payload.adminPanels.aiEngine),
        payments: Boolean(payload.adminPanels.payments)
      };
    }

    // Preservar siempre configuraciones modulares/declarativas si un formulario parcial no las envió
    const preservedFields = [
      'template',
      'capabilities',
      'aiConfig',
      'bookingConfig',
      'commerceConfig',
      'followUpConfig',
      'leadConfig',
      'liveCommerceConfig',
      'paymentConfig',
      'interactiveTriggers',
      'flow',
      'draftFlow',
      'flowRef',
      'adminPanels'
    ];
    for (const field of preservedFields) {
      if (payload[field] === undefined && existing?.[field] !== undefined) {
        payload[field] = existing[field];
      }
    }

    const updated = await BotRepository.update(botId, payload);

    return res.json({
      success: true,
      data: {
        ...updated,
        adminPanels: resolveAdminPanels(updated),
        ...(updated.paymentConfig ? { paymentConfig: sanitizePaymentConfig(updated.paymentConfig) } : {})
      },
      message: `Bot ${botId} actualizado exitosamente`
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Eliminar un bot y su conocimiento
 */
exports.deleteBot = async (req, res, next) => {
  try {
    const { botId } = req.params;
    const existing = await BotRepository.getById(botId);
    if (!existing) {
      return res.status(404).json({ success: false, message: `Bot ${botId} no encontrado` });
    }
    if (!canAccessBot(req.tenant, existing)) {
      return res.status(403).json({
        success: false,
        message: 'No tienes permisos para eliminar este bot'
      });
    }

    await BotKnowledgeRepository.deleteByBotId(botId);
    await BotRepository.delete(botId);

    return res.json({
      success: true,
      message: `Bot ${botId} y su base de conocimiento eliminados exitosamente`
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Disparar entrenamiento del bot a partir de URLs
 */
exports.trainBot = async (req, res, next) => {
  try {
    const { botId } = req.params;
    const { targetUrls, options = {} } = req.body;

    const bot = await BotRepository.getById(botId);
    if (!bot) {
      return res.status(404).json({
        success: false,
        message: `Bot ${botId} no encontrado`
      });
    }
    if (!canAccessBot(req.tenant, bot)) {
      return res.status(403).json({
        success: false,
        message: 'No tienes permisos para entrenar este bot'
      });
    }
    if (req.tenant && !req.tenant.isAdmin && !hasCapability(req.tenant.allowedCapabilities, 'rag_scraping')) {
      return res.status(403).json({
        success: false,
        code: 'PLAN_CAPABILITY_RESTRICTED',
        message: `Tu plan (${req.tenant.planName || req.tenant.plan}) no incluye entrenamiento automático por scraping de URLs.`
      });
    }

    const urlsToTrain = targetUrls || bot.targetUrls || [];
    if (!urlsToTrain || urlsToTrain.length === 0) {
      return res.status(400).json({
        success: false,
        message: 'No hay URLs especificadas para entrenar el bot'
      });
    }

    const trainingOptions = {
      ...options,
      userId: req.user?.userId || req.tenant?.userId || 'system',
      userEmail: req.user?.email || req.tenant?.email || ''
    };

    // En AWS Lambda las promesas en background se congelan al retornar la respuesta HTTP;
    // por eso ejecutamos con await por defecto (ahora con lotes paralelos rápidos).
    const isAsync = req.query.async === 'true' && !process.env.AWS_LAMBDA_FUNCTION_NAME;

    if (isAsync) {
      BotTrainingService.trainBotFromUrls(botId, urlsToTrain, trainingOptions).catch(err => {
        console.error(`[TrainBot Error] Falló entrenamiento background para ${botId}:`, err);
      });

      return res.json({
        success: true,
        message: `Entrenamiento iniciado en segundo plano para el bot ${botId}`,
        targetUrls: urlsToTrain
      });
    }

    const result = await BotTrainingService.trainBotFromUrls(botId, urlsToTrain, trainingOptions);
    return res.json({
      ...result,
      message: `Entrenamiento completado (${result.pagesProcessed}/${urlsToTrain.length} URLs procesadas)`
    });
  } catch (error) {
    next(error);
  }
};

/**
 * POST /api/bots/:botId/avatar
 * Sube el icono/avatar del bot a S3 (https://media.influenty.com/scraperlabs/bots/...)
 * y opcionalmente sincroniza la foto de perfil en WhatsApp Cloud API.
 */
exports.uploadBotAvatar = async (req, res, next) => {
  try {
    const { botId } = req.params;
    const { fileData, contentType, filename, syncWhatsApp = false } = req.body || {};

    const bot = await BotRepository.getById(botId);
    if (!bot) {
      return res.status(404).json({ success: false, message: `Bot ${botId} no encontrado` });
    }
    if (!canAccessBot(req.tenant, bot)) {
      return res.status(403).json({
        success: false,
        message: 'No tienes permisos para actualizar el icono de este bot'
      });
    }

    let parsed;
    try {
      parsed = S3MediaService.parseBase64Image(fileData, contentType, filename);
    } catch (validationError) {
      return res.status(400).json({
        success: false,
        message: validationError.message
      });
    }

    const previousAvatarUrl = bot.avatarUrl || '';
    const uploaded = await S3MediaService.uploadBotAvatar({
      botId: bot.botId,
      buffer: parsed.buffer,
      contentType: parsed.contentType
    });

    const updatedBot = await BotRepository.update(bot.botId, {
      avatarUrl: uploaded.url,
      avatarS3Key: uploaded.key
    });

    if (previousAvatarUrl && previousAvatarUrl !== uploaded.url && S3MediaService.isManagedBotAvatarUrl(previousAvatarUrl)) {
      S3MediaService.deleteBotAvatarByUrl(previousAvatarUrl).catch(() => {});
    }

    let whatsappSync = { synced: false, skipped: true, reason: 'Sincronización con WhatsApp no solicitada.' };
    if (syncWhatsApp === true || syncWhatsApp === 'true') {
      whatsappSync = await WhatsAppService.updateBusinessProfilePicture({
        bot: updatedBot,
        buffer: parsed.buffer,
        contentType: parsed.contentType,
        fileName: filename || `${bot.botId}.${parsed.ext}`
      });
    }

    return res.status(200).json({
      success: true,
      message: whatsappSync.synced
        ? 'Icono guardado en S3 y actualizado en WhatsApp Business.'
        : 'Icono guardado correctamente en S3.',
      asset: uploaded,
      whatsappSync,
      data: updatedBot
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Endpoint PÚBLICO para el widget web:
 * Retorna solo la configuración visual y de bienvenida sin datos sensibles.
 */
exports.getPublicBotConfig = async (req, res, next) => {
  try {
    const { botId } = req.params;
    const bot = await BotRepository.getById(botId);

    if (!bot) {
      return res.status(404).json({
        success: false,
        message: `Bot ${botId} no encontrado`
      });
    }

    if (!bot.enabled) {
      return res.status(403).json({
        success: false,
        message: `El bot ${botId} se encuentra temporalmente deshabilitado`
      });
    }

    return res.json({
      success: true,
      data: {
        botId: bot.botId,
        name: bot.name,
        avatarUrl: bot.avatarUrl || '/images/scrapy.png',
        branding: bot.branding || {
          primaryColor: '#4f46e5',
          secondaryColor: '#f97316',
          welcomeMessage: `¡Hola! Soy ${bot.name}. ¿En qué puedo ayudarte?`,
          quickSuggestions: ['¿Qué servicios ofrecen?', 'Cotizar un scraping', 'Hablar con un asesor']
        },
        whatsapp: bot.channels?.whatsapp
          ? {
              enabled: Boolean(bot.channels.whatsapp.enabled),
              phoneNumber: bot.channels.whatsapp.phoneNumber || '',
              humanSupportNumber:
                bot.channels.whatsapp.humanSupportNumber ||
                bot.channels.whatsapp.agentPhoneNumber ||
                ''
            }
          : null,
        status: bot.status
      }
    });
  } catch (error) {
    next(error);
  }
};

/**
 * GET /api/bots/:botId/flow
 * Devuelve el flujo conversacional efectivo del bot (personalizado o compilado desde su template),
 * el catálogo de nodos, pipelines disponibles y estadísticas de destacados ⭐ (productos y servicios).
 */
exports.getBotFlow = async (req, res, next) => {
  try {
    const { botId } = req.params;
    const bot = await BotRepository.getById(botId);

    if (!bot) {
      return res.status(404).json({ success: false, message: `Bot ${botId} no encontrado` });
    }
    if (!canAccessBot(req.tenant, bot)) {
      return res.status(403).json({ success: false, message: 'No tienes permisos para acceder a este bot' });
    }

    const botConfig = await BotConfigResolver.resolve(botId);
    const templateDefaultFlow = buildDefaultFlowFromBot(botConfig);
    const hasCustomFlow = Boolean(bot.flow && Array.isArray(bot.flow.nodes) && bot.flow.nodes.length > 0);
    const publishedFlow = hasCustomFlow ? bot.flow : templateDefaultFlow;
    const hasDraftFlow = Boolean(bot.draftFlow && Array.isArray(bot.draftFlow.nodes) && bot.draftFlow.nodes.length > 0);
    const effectiveFlow = hasDraftFlow ? bot.draftFlow : publishedFlow;

    // Estadísticas de destacados ⭐ en productos y servicios + bots disponibles para clonar/enlazar
    const [products, allPipelines, accessibleBots] = await Promise.all([
      BotRecordRepository.listProducts(botId, { onlyActive: true }).catch(() => []),
      PipelineRepository.getAll().catch(() => []),
      (async () => {
        if (!req.tenant || req.tenant.isAdmin) return BotRepository.getAll().catch(() => []);
        const allowed = Array.isArray(req.tenant.clientIds) ? req.tenant.clientIds : [];
        const lists = await Promise.all(allowed.map((cId) => BotRepository.getByClientId(cId).catch(() => [])));
        return lists.flat();
      })()
    ]);

    const cloneableBots = (accessibleBots || [])
      .filter((b) => b && b.botId && b.botId !== bot.botId)
      .map((b) => ({
        botId: b.botId,
        name: b.name || b.botId,
        template: b.template || 'services',
        hasCustomFlow: Boolean(b.flow && Array.isArray(b.flow.nodes) && b.flow.nodes.length > 0),
        flowEnabled: Boolean(b.flow?.enabled)
      }));

    const services = Array.isArray(bot.bookingConfig?.services)
      ? bot.bookingConfig.services.filter((s) => s && s.active !== false)
      : [];

    const allowedClientIds = Array.isArray(req.tenant?.clientIds) ? req.tenant.clientIds : [];
    const availablePipelines = (allPipelines || [])
      .filter((p) => {
        if (!p || p.enabled === false) return false;
        if (!req.tenant || req.tenant.isAdmin) return true;
        return p.clientId === bot.clientId || allowedClientIds.includes(p.clientId);
      })
      .map((p) => ({
        pipelineId: p.pipelineId,
        name: p.name || p.pipelineId,
        description: p.description || '',
        clientId: p.clientId || ''
      }));

    return res.json({
      success: true,
      data: {
        botId: bot.botId,
        flow: effectiveFlow,
        flowRef: bot.flowRef || null,
        publishedFlow,
        draftFlow: hasDraftFlow ? bot.draftFlow : null,
        hasUnpublishedChanges: hasDraftFlow,
        publishedAt: publishedFlow?.publishedAt || publishedFlow?.updatedAt || null,
        isCustom: hasCustomFlow || hasDraftFlow,
        templateDefaultFlow,
        nodeCatalog: NODE_CATALOG,
        availablePipelines,
        cloneableBots,
        featuredStats: {
          productsFeatured: products.filter((p) => Boolean(p.featured)).length,
          productsTotal: products.length,
          servicesFeatured: services.filter((s) => Boolean(s.featured)).length,
          servicesTotal: services.length
        }
      }
    });
  } catch (error) {
    next(error);
  }
};

/**
 * PUT /api/bots/:botId/flow
 * Valida el grafo del flujo conversacional y lo guarda en `bot.flow`.
 */
exports.updateBotFlow = async (req, res, next) => {
  try {
    const { botId } = req.params;
    const existing = await BotRepository.getById(botId);

    if (!existing) {
      return res.status(404).json({ success: false, message: `Bot ${botId} no encontrado` });
    }
    if (!canAccessBot(req.tenant, existing)) {
      return res.status(403).json({ success: false, message: 'No tienes permisos para modificar este bot' });
    }

    const incomingFlow = req.body?.flow || req.body;
    const saveMode = req.body?.mode === 'draft' ? 'draft' : 'publish';
    const validation = validateFlowDefinition(incomingFlow);
    if (!validation.valid) {
      return res.status(400).json({
        success: false,
        message: 'El flujo tiene errores de estructura',
        errors: validation.errors
      });
    }

    const nowIso = new Date().toISOString();
    const nextFlow = {
      ...validation.normalizedFlow,
      source: 'custom',
      updatedAt: nowIso,
      ...(saveMode === 'publish' ? { publishedAt: nowIso } : {})
    };

    const nextFlowRef =
      req.body?.flowRef !== undefined
        ? req.body.flowRef
          ? String(req.body.flowRef).trim()
          : null
        : existing.flowRef || null;

    if (saveMode === 'draft') {
      await BotRepository.update(botId, {
        ...existing,
        flowRef: nextFlowRef,
        draftFlow: nextFlow
      });

      return res.json({
        success: true,
        data: {
          flow: nextFlow,
          flowRef: nextFlowRef,
          draftFlow: nextFlow,
          hasUnpublishedChanges: true,
          warnings: validation.warnings
        },
        message: 'Borrador guardado (sin afectar clientes reales hasta publicar)'
      });
    }

    await BotRepository.update(botId, {
      ...existing,
      flowRef: nextFlowRef,
      flow: nextFlow,
      draftFlow: null
    });

    return res.json({
      success: true,
      data: {
        flow: nextFlow,
        flowRef: nextFlowRef,
        publishedFlow: nextFlow,
        draftFlow: null,
        hasUnpublishedChanges: false,
        publishedAt: nowIso,
        warnings: validation.warnings
      },
      message: 'Flujo conversacional publicado correctamente'
    });
  } catch (error) {
    next(error);
  }
};

/**
 * POST /api/bots/:botId/flow/publish
 * Promueve el borrador (`bot.draftFlow`) o el flujo enviado a producción (`bot.flow`).
 */
exports.publishBotFlow = async (req, res, next) => {
  try {
    const { botId } = req.params;
    const existing = await BotRepository.getById(botId);

    if (!existing) {
      return res.status(404).json({ success: false, message: `Bot ${botId} no encontrado` });
    }
    if (!canAccessBot(req.tenant, existing)) {
      return res.status(403).json({ success: false, message: 'No tienes permisos para modificar este bot' });
    }

    const candidateFlow = req.body?.flow || existing.draftFlow || existing.flow;
    const validation = validateFlowDefinition(candidateFlow);
    if (!validation.valid) {
      return res.status(400).json({
        success: false,
        message: 'No se puede publicar: el flujo tiene errores de estructura',
        errors: validation.errors
      });
    }

    const nowIso = new Date().toISOString();
    const publishedFlow = {
      ...validation.normalizedFlow,
      source: 'custom',
      updatedAt: nowIso,
      publishedAt: nowIso
    };

    await BotRepository.update(botId, {
      ...existing,
      flow: publishedFlow,
      draftFlow: null
    });

    return res.json({
      success: true,
      data: {
        flow: publishedFlow,
        publishedFlow,
        draftFlow: null,
        hasUnpublishedChanges: false,
        publishedAt: nowIso,
        warnings: validation.warnings
      },
      message: 'Flujo publicado en producción correctamente'
    });
  } catch (error) {
    next(error);
  }
};

/**
 * POST /api/bots/:botId/flow/reset
 * Restaura el flujo base del template actual del bot.
 */
exports.resetBotFlow = async (req, res, next) => {
  try {
    const { botId } = req.params;
    const existing = await BotRepository.getById(botId);

    if (!existing) {
      return res.status(404).json({ success: false, message: `Bot ${botId} no encontrado` });
    }
    if (!canAccessBot(req.tenant, existing)) {
      return res.status(403).json({ success: false, message: 'No tienes permisos para modificar este bot' });
    }

    const botConfig = await BotConfigResolver.resolve(botId);
    const keepEnabled = Boolean(req.body?.enabled);
    const defaultFlow = {
      ...buildDefaultFlowFromBot(botConfig),
      enabled: keepEnabled,
      source: 'template',
      updatedAt: new Date().toISOString()
    };

    await BotRepository.update(botId, {
      ...existing,
      flow: defaultFlow,
      draftFlow: null
    });

    return res.json({
      success: true,
      data: { flow: defaultFlow },
      message: 'Flujo restaurado desde la plantilla del bot'
    });
  } catch (error) {
    next(error);
  }
};

/**
 * POST /api/bots/:botId/flow/clone
 * Clona el flujo de otro bot autorizado (`sourceBotId`) como borrador o publicado,
 * o vincula un flujo compartido vía `flowRef`.
 */
exports.cloneBotFlow = async (req, res, next) => {
  try {
    const { botId } = req.params;
    const { sourceBotId, mode = 'draft', linkAsFlowRef = false } = req.body || {};

    if (!sourceBotId) {
      return res.status(400).json({ success: false, message: 'sourceBotId es requerido' });
    }

    const [targetBot, sourceBot] = await Promise.all([
      BotRepository.getById(botId),
      BotRepository.getById(sourceBotId)
    ]);

    if (!targetBot) {
      return res.status(404).json({ success: false, message: `Bot destino ${botId} no encontrado` });
    }
    if (!sourceBot) {
      return res.status(404).json({ success: false, message: `Bot origen ${sourceBotId} no encontrado` });
    }
    if (!canAccessBot(req.tenant, targetBot) || !canAccessBot(req.tenant, sourceBot)) {
      return res.status(403).json({
        success: false,
        message: 'No tienes permisos sobre ambos bots para clonar el flujo'
      });
    }

    if (linkAsFlowRef) {
      await BotRepository.update(botId, {
        ...targetBot,
        flowRef: sourceBotId,
        draftFlow: null
      });
      const sourceCfg = await BotConfigResolver.resolve(sourceBotId);
      const effectiveSourceFlow =
        sourceBot.flow && Array.isArray(sourceBot.flow.nodes) && sourceBot.flow.nodes.length > 0
          ? sourceBot.flow
          : buildDefaultFlowFromBot(sourceCfg);
      return res.json({
        success: true,
        data: {
          flow: effectiveSourceFlow,
          flowRef: sourceBotId,
          hasUnpublishedChanges: false
        },
        message: `Flujo vinculado al bot maestro "${sourceBot.name || sourceBotId}"`
      });
    }

    const sourceCfg = await BotConfigResolver.resolve(sourceBotId);
    const sourceFlow =
      sourceBot.flow && Array.isArray(sourceBot.flow.nodes) && sourceBot.flow.nodes.length > 0
        ? sourceBot.flow
        : buildDefaultFlowFromBot(sourceCfg);

    const validation = validateFlowDefinition(sourceFlow);
    if (!validation.valid) {
      return res.status(400).json({
        success: false,
        message: 'El flujo de origen no es válido',
        errors: validation.errors
      });
    }

    const nowIso = new Date().toISOString();
    const clonedFlow = {
      ...validation.normalizedFlow,
      source: `cloned:${sourceBotId}`,
      updatedAt: nowIso,
      ...(mode === 'publish' ? { publishedAt: nowIso } : {})
    };

    if (mode === 'publish') {
      await BotRepository.update(botId, {
        ...targetBot,
        flowRef: null,
        flow: clonedFlow,
        draftFlow: null
      });
      return res.json({
        success: true,
        data: { flow: clonedFlow, flowRef: null, hasUnpublishedChanges: false },
        message: `Flujo clonado y publicado desde "${sourceBot.name || sourceBotId}"`
      });
    }

    await BotRepository.update(botId, {
      ...targetBot,
      flowRef: null,
      draftFlow: clonedFlow
    });
    return res.json({
      success: true,
      data: { flow: clonedFlow, draftFlow: clonedFlow, flowRef: null, hasUnpublishedChanges: true },
      message: `Flujo clonado como borrador desde "${sourceBot.name || sourceBotId}"`
    });
  } catch (error) {
    next(error);
  }
};
