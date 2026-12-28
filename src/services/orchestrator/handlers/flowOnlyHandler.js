// src/services/orchestrator/handlers/flowOnlyHandler.js
/**
 * Handler determinista para modo sin IA (`bot.aiEnabled === false` / Plan Starter).
 * Responde con FAQs, servicios de `BotKnowledgeRepository`, bienvenida y escalación humana
 * sin consumir tokens de IA.
 */
const BotKnowledgeRepository = require('../../../repositories/BotKnowledgeRepository');
const SessionLifecycle = require('../SessionLifecycle');

const normalize = (str = '') =>
  String(str || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();

async function handleFlowOnly({ botConfig, sessionId, message }) {
  const { bot, botId, whatsappSupportPhone } = botConfig;
  const normalizedMsg = normalize(message);

  let flowReply = '';
  let flowAction = 'FLOW_ONLY_REPLY';
  let flowActionData = null;
  const quickSuggestions = Array.isArray(bot.branding?.quickSuggestions)
    ? bot.branding.quickSuggestions
    : [];

  if (/(asesor|humano|persona|hablar con|soporte|ayuda humana)/i.test(normalizedMsg)) {
    const cleanPhone = String(
      bot.channels?.whatsapp?.humanSupportNumber ||
        bot.channels?.whatsapp?.agentPhoneNumber ||
        whatsappSupportPhone ||
        ''
    ).replace(/\D/g, '');

    if (cleanPhone) {
      flowReply = `Con gusto te conecto con un asesor de ${bot.name || 'nuestro equipo'}. Puedes escribirnos directamente al +${cleanPhone}.`;
      flowAction = 'HUMAN_HANDOFF';
      flowActionData = { agentPhone: cleanPhone };
    } else {
      flowReply = `Gracias por escribir a ${bot.name || 'nuestro equipo'}. Déjanos tu nombre y teléfono o correo para que un asesor te contacte pronto.`;
    }
  } else {
    const knowledgeItems = await BotKnowledgeRepository.getByBotId(botId).catch(() => []);
    const msgWords = normalizedMsg.split(/\s+/).filter((w) => w.length >= 3);

    let bestFaq = null;
    let bestScore = 0;

    for (const item of knowledgeItems) {
      const faqs = Array.isArray(item.faqs) ? item.faqs : [];
      for (const faq of faqs) {
        const qNorm = normalize(faq.question);
        let score = 0;
        if (qNorm && normalizedMsg && (qNorm.includes(normalizedMsg) || normalizedMsg.includes(qNorm))) {
          score += 5;
        }
        for (const word of msgWords) {
          if (qNorm.includes(word)) score += 1;
        }
        if (score > bestScore && faq.answer) {
          bestScore = score;
          bestFaq = faq;
        }
      }
    }

    if (bestFaq && bestScore >= 1) {
      flowReply = bestFaq.answer;
    } else if (/(servicio|ofrecen|producto|catalogo|precio|horario)/i.test(normalizedMsg) && knowledgeItems.length > 0) {
      const allServices = knowledgeItems
        .flatMap((k) => (Array.isArray(k.services) ? k.services : []))
        .filter(Boolean)
        .slice(0, 8);
      if (allServices.length > 0) {
        flowReply = `Estos son nuestros servicios principales en ${bot.name}:\n${allServices.map((s) => `• ${s}`).join('\n')}`;
      } else if (knowledgeItems[0]?.summary) {
        flowReply = knowledgeItems[0].summary;
      }
    }

    if (!flowReply) {
      const welcome = bot.branding?.welcomeMessage || `¡Hola! Soy ${bot.name || 'tu asistente'}.`;
      flowReply =
        quickSuggestions.length > 0
          ? `${welcome}\n\nElige una de estas opciones para ayudarte:\n${quickSuggestions.map((s) => `• ${s}`).join('\n')}`
          : `${welcome} Cuéntame en qué opción te puedo ayudar.`;
    }
  }

  const flowInteractive =
    quickSuggestions.length > 0
      ? {
          type: 'button',
          items: quickSuggestions.slice(0, 3).map((label, idx) => ({
            id: `quick_${idx}`,
            title: String(label).slice(0, 20),
            label
          }))
        }
      : null;

  await SessionLifecycle.saveAssistantReply({
    botId,
    sessionId,
    reply: flowReply,
    action: flowAction,
    actionData: flowActionData,
    interactiveOptions: flowInteractive
  });

  return {
    reply: flowReply,
    action: flowAction,
    actionData: flowActionData,
    interactiveOptions: flowInteractive,
    sessionId,
    aiEnabled: false
  };
}

module.exports = { handleFlowOnly };
