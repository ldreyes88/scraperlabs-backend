// src/handlers/bots.js
const BotRepository = require('../repositories/BotRepository');
const BotKnowledgeRepository = require('../repositories/BotKnowledgeRepository');
const BotTrainingService = require('../services/BotTrainingService');
const { successResponse, errorResponse } = require('../utils/response');

/**
 * Obtener todos los bots (opcionalmente filtrados por clientId y aislados por empresa)
 */
exports.getAllBots = async (req, res, next) => {
  try {
    const { clientId } = req.query;
    const tenant = req.tenant;
    let bots = [];

    // Si el usuario no es admin y pertenece a una o más empresas, restringir a sus empresas
    if (tenant && !tenant.isAdmin && tenant.isEnterprise) {
      const allowedClientIds = tenant.clientIds;
      
      // Si solicitó un clientId específico, verificar que pertenezca a sus empresas autorizadas
      if (clientId && allowedClientIds.includes(clientId)) {
        bots = await BotRepository.getByClientId(clientId);
      } else {
        // Consultar bots de cada una de sus empresas autorizadas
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
      total: bots.length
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
 * Crear un nuevo bot
 */
exports.createBot = async (req, res, next) => {
  try {
    const { botId, name, clientId, systemPrompt, avatarUrl, channels, targetUrls } = req.body;

    if (!botId || !name || !clientId) {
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
      clientId,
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
    const payload = { ...req.body };

    // Preservar accessToken/verifyToken existentes si el formulario no envió uno nuevo
    if (payload.channels?.whatsapp) {
      const existing = await BotRepository.getById(botId);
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

    // Iniciar el entrenamiento en background o síncrono si se solicita
    const isSync = req.query.sync === 'true';

    if (isSync) {
      const result = await BotTrainingService.trainBotFromUrls(botId, urlsToTrain, options);
      return res.json(result);
    } else {
      // Disparar en background
      BotTrainingService.trainBotFromUrls(botId, urlsToTrain, options).catch(err => {
        console.error(`[TrainBot Error] Falló entrenamiento background para ${botId}:`, err);
      });

      return res.json({
        success: true,
        message: `Entrenamiento iniciado en segundo plano para el bot ${botId}`,
        targetUrls: urlsToTrain
      });
    }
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
