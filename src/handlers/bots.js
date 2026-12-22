// src/handlers/bots.js
const BotRepository = require('../repositories/BotRepository');
const BotKnowledgeRepository = require('../repositories/BotKnowledgeRepository');
const BotTrainingService = require('../services/BotTrainingService');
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
      data: bots,
      total: bots.length,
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
      data: bot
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
    const { botId, name, clientId: requestedClientId, systemPrompt, avatarUrl, channels, targetUrls } = req.body;
    const tenant = req.tenant;

    // Para usuarios no admin, asignar automáticamente su workspace (personal o empresarial autorizado)
    let resolvedClientId = requestedClientId;
    if (tenant && !tenant.isAdmin) {
      const allowed = Array.isArray(tenant.clientIds) ? tenant.clientIds : [];
      resolvedClientId =
        requestedClientId && allowed.includes(requestedClientId)
          ? requestedClientId
          : tenant.defaultClientId;

      // Validar cuota de bots según el plan del usuario
      const maxBots = tenant.planLimits?.maxBots ?? 3;
      const botsArrays = await Promise.all(allowed.map((cId) => BotRepository.getByClientId(cId)));
      const currentBotCount = botsArrays.flat().length;
      if (currentBotCount >= maxBots) {
        return res.status(403).json({
          success: false,
          code: 'PLAN_LIMIT_REACHED',
          message: `Alcanzaste el límite de tu plan (${maxBots} agentes). Mejora tu plan para crear más agentes.`
        });
      }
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

    const newBot = await BotRepository.create({
      botId,
      name,
      clientId: resolvedClientId,
      ownerUserId: tenant?.userId || req.user?.userId || null,
      ownerEmail: tenant?.email || req.user?.email || null,
      systemPrompt: systemPrompt || '',
      avatarUrl: avatarUrl || '/images/scrapy.png',
      targetUrls: targetUrls || [],
      channels: channels || {
        web: { enabled: true, allowedDomains: ['*'] },
        whatsapp: { enabled: false, phoneNumber: '' }
      },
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

    // Impedir que un usuario no admin mueva el bot a un tenant que no le pertenece
    if (req.tenant && !req.tenant.isAdmin) {
      if (payload.clientId && !req.tenant.clientIds.includes(payload.clientId)) {
        payload.clientId = existing.clientId;
      }
      if (!payload.clientId) {
        payload.clientId = existing.clientId;
      }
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

      // Preservar configuración modular (citas / catálogo) si el formulario general del bot no la envió
      if (payload.template === undefined && existing?.template !== undefined) {
        payload.template = existing.template;
      }
      if (payload.capabilities === undefined && existing?.capabilities !== undefined) {
        payload.capabilities = existing.capabilities;
      }
      if (payload.bookingConfig === undefined && existing?.bookingConfig !== undefined) {
        payload.bookingConfig = existing.bookingConfig;
      }
      if (payload.commerceConfig === undefined && existing?.commerceConfig !== undefined) {
        payload.commerceConfig = existing.commerceConfig;
      }
      if (payload.followUpConfig === undefined && existing?.followUpConfig !== undefined) {
        payload.followUpConfig = existing.followUpConfig;
      }
    }

    const updated = await BotRepository.update(botId, payload);

    return res.json({
      success: true,
      data: updated,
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
