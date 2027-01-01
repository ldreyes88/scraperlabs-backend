// src/services/orchestrator/BotConfigResolver.js
/**
 * Resuelve la configuración efectiva y declarativa de un bot desde DynamoDB (`ScraperLab-Bots`)
 * combinada con las plantillas de `botTemplates.js`.
 *
 * Aísla por completo los fallbacks y compatibilidad hacia atrás para que el orquestador,
 * el router y todos los handlers operen 100% sobre `capabilities` y configuración declarativa.
 */
const BotRepository = require('../../repositories/BotRepository');
const { LEGACY_BOT_PROFILES, resolveBotTemplate } = require('../../config/botTemplates');
const AgentAIClient = require('./AgentAIClient');
const CartStateService = require('./CartStateService');

function interpolate(template = '', vars = {}) {
  return String(template || '').replace(/\{\{(\w+)\}\}/g, (_, key) =>
    vars[key] !== undefined && vars[key] !== null ? String(vars[key]) : ''
  );
}

class BotConfigResolver {
  /**
   * Obtiene y normaliza un bot por `botId`, devolviendo `botConfig` listo para los handlers.
   */
  static async resolve(botId = 'agenty') {
    // Alias temporal de compatibilidad: clientes antiguos que envíen 'scrapy' resuelven a 'agenty'
    const normalizedBotId = botId === 'scrapy' ? 'agenty' : (botId || 'agenty');
    let bot = null;
    try {
      bot = await BotRepository.getById(normalizedBotId);
    } catch (err) {
      console.warn(`[BotConfigResolver] No se pudo leer bot ${normalizedBotId} de DynamoDB (${err.message}), aplicando fallback.`);
    }

    const legacyProfile = LEGACY_BOT_PROFILES[normalizedBotId] || null;
    if (!bot) {
      bot = legacyProfile?.fallbackBot
        ? JSON.parse(JSON.stringify(legacyProfile.fallbackBot))
        : {
            botId: normalizedBotId,
            name: normalizedBotId,
            clientId: 'agentylabs',
            template: 'lead_sales',
            capabilities: ['lead_capture'],
            hideArchitecture: true,
            restrictOffTopic: true,
            channels: { web: { enabled: true, allowedDomains: ['*'] } }
          };
    }

    const resolvedLegacy =
      LEGACY_BOT_PROFILES[bot.botId] ||
      LEGACY_BOT_PROFILES[bot.clientId] ||
      legacyProfile ||
      null;

    // Normalizar capabilities: DynamoDB > legacyProfile > template > ['lead_capture']
    let capabilities = Array.isArray(bot.capabilities) ? bot.capabilities.filter(Boolean) : [];
    if (capabilities.length === 0) {
      if (Array.isArray(resolvedLegacy?.defaultCapabilities) && resolvedLegacy.defaultCapabilities.length > 0) {
        capabilities = [...resolvedLegacy.defaultCapabilities];
      } else {
        const provisionalTpl = resolveBotTemplate(bot);
        capabilities = Array.isArray(provisionalTpl.defaultCapabilities) && provisionalTpl.defaultCapabilities.length > 0
          ? [...provisionalTpl.defaultCapabilities]
          : ['lead_capture'];
      }
    }

    const normalizedBot = {
      ...bot,
      capabilities
    };

    const template = resolveBotTemplate(normalizedBot);
    const botName = normalizedBot.name || 'nuestro equipo';
    const aiConfig = AgentAIClient.resolveAIConfig(normalizedBot, template);
    const commerceProfile = CartStateService.buildCommerceProfile(normalizedBot, template);

    const restrictedReply =
      aiConfig.guardrails.restrictedReply ||
      interpolate(template.restrictedReplyTemplate, { botName });

    const whatsappSupportPhone = String(
      normalizedBot.channels?.whatsapp?.humanSupportNumber ||
        normalizedBot.channels?.whatsapp?.agentPhoneNumber ||
        normalizedBot.channels?.whatsapp?.phoneNumber ||
        ''
    ).replace(/[^0-9]/g, '');

    const interactiveTriggers = Array.isArray(normalizedBot.interactiveTriggers)
      ? normalizedBot.interactiveTriggers
      : Array.isArray(resolvedLegacy?.interactiveTriggers)
      ? resolvedLegacy.interactiveTriggers
      : [];

    const whatsappFirstGreeting =
      normalizedBot.branding?.whatsappFirstGreeting ||
      resolvedLegacy?.whatsappFirstGreeting ||
      null;

    const liveMarketplaces =
      Array.isArray(normalizedBot.liveCommerceConfig?.marketplaces) &&
      normalizedBot.liveCommerceConfig.marketplaces.length > 0
        ? normalizedBot.liveCommerceConfig.marketplaces
        : Array.isArray(template.liveMarketplaces)
        ? template.liveMarketplaces
        : ['exito', 'alkosto'];

    const whatsappFormatHint =
      normalizedBot.whatsappFormatHint ||
      template.whatsappFormatHint ||
      '';

    let effectiveFlow = normalizedBot.flow || null;
    if ((!effectiveFlow || !effectiveFlow.enabled) && normalizedBot.flowRef && normalizedBot.flowRef !== normalizedBot.botId) {
      const refBot = await BotRepository.getById(normalizedBot.flowRef).catch(() => null);
      if (refBot?.flow && Array.isArray(refBot.flow.nodes) && refBot.flow.nodes.length > 0) {
        effectiveFlow = {
          ...refBot.flow,
          inheritedFrom: normalizedBot.flowRef
        };
      }
    }

    return {
      bot: normalizedBot,
      botId: normalizedBot.botId || normalizedBotId,
      capabilities,
      template,
      aiConfig,
      commerceProfile,
      flow: effectiveFlow,
      flowRef: normalizedBot.flowRef || null,
      draftFlow: normalizedBot.draftFlow || null,
      restrictedReply,
      whatsappSupportPhone,
      interactiveTriggers,
      whatsappFirstGreeting,
      liveMarketplaces,
      whatsappFormatHint
    };
  }

  static hasCapability(botConfig, capability) {
    return Array.isArray(botConfig?.capabilities) && botConfig.capabilities.includes(capability);
  }

  /**
   * Resuelve sugerencias rápidas de forma declarativa:
   * DynamoDB (`branding.suggestionsByIntent` / `branding.quickSuggestions`) > template.
   */
  static getSuggestionsForIntent(botConfig, intent, mode = null) {
    const effectiveIntent = mode === 'gift_advisor' ? 'GIFT_ADVICE' : intent;
    const bot = botConfig?.bot || {};
    const template = botConfig?.template || {};
    const botName = bot.name || 'la plataforma';

    const botByIntent = bot.branding?.suggestionsByIntent?.[effectiveIntent];
    if (Array.isArray(botByIntent) && botByIntent.length > 0) {
      return botByIntent.map((s) => interpolate(s, { botName }));
    }

    const tplByIntent = template.suggestionsByIntent?.[effectiveIntent];
    if (Array.isArray(tplByIntent) && tplByIntent.length > 0) {
      return tplByIntent.map((s) => interpolate(s, { botName }));
    }

    if (Array.isArray(bot.branding?.quickSuggestions) && bot.branding.quickSuggestions.length > 0) {
      return bot.branding.quickSuggestions.map((s) => interpolate(s, { botName }));
    }

    const tplDefault = Array.isArray(template.defaultSuggestions) ? template.defaultSuggestions : [];
    return tplDefault.map((s) => interpolate(s, { botName }));
  }

  /**
   * Evalúa triggers declarativos de menús interactivos configurados en el bot (`interactiveTriggers`).
   * Devuelve `interactiveOptions` del primer trigger que coincida, o `null`.
   */
  static evaluateInteractiveTriggers({ botConfig, reply, session, conversationHistory = [], triageResult = {} }) {
    const triggers = botConfig?.interactiveTriggers || [];
    if (!reply || triggers.length === 0) return null;

    const lowerReply = String(reply).toLowerCase();

    for (const rule of triggers) {
      if (!rule || !rule.interactiveOptions) continue;

      if (rule.skipIfLeadField) {
        const field = rule.skipIfLeadField;
        const fromSession = session?.leadData?.[field];
        const fromEntities = triageResult?.entities?.[field];
        if ((fromSession && String(fromSession).trim().length > 1) || Boolean(fromEntities)) {
          continue;
        }
      }

      if (rule.oncePerSession && rule.interactiveOptions.buttonLabel) {
        const label = rule.interactiveOptions.buttonLabel;
        const alreadySent = (conversationHistory || []).some(
          (m) => m.role === 'assistant' && m.interactiveOptions?.buttonLabel === label
        );
        if (alreadySent) continue;
      }

      if (Array.isArray(rule.excludeAny) && rule.excludeAny.some((kw) => lowerReply.includes(String(kw).toLowerCase()))) {
        continue;
      }

      const matchAny = Array.isArray(rule.matchAny) ? rule.matchAny : [];
      if (matchAny.length === 0 || matchAny.some((kw) => lowerReply.includes(String(kw).toLowerCase()))) {
        return rule.interactiveOptions;
      }
    }

    return null;
  }
}

module.exports = BotConfigResolver;
