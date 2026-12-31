// src/services/orchestrator/handlers/liveCommerceHandler.js
/**
 * Módulo declarativo de Live Commerce (Comparación de precios en tiempo real + Asesor de Regalos).
 * - Delega la búsqueda multi-tienda a `HunterService` (conectores declarativos en `ScraperLab-Domains`)
 * - Lee presets de presupuesto, tolerancia, límite de resultados, moneda y botones desde `bot.liveCommerceConfig`
 */
const AgentAIClient = require('../AgentAIClient');
const BotTrainingService = require('../../BotTrainingService');
const HunterService = require('../../hunter/HunterService');
const { filterPriceOutliers } = require('../../../utils/PriceOutlierFilter');
const { generateKnowledgeResponse } = require('./knowledgeHandler');

const DEFAULT_BUDGET_PRESETS = [
  { id: 'budget_50k', title: 'Hasta $50.000', value: 'Busco un regalo hasta $50.000 COP' },
  { id: 'budget_100k', title: 'Hasta $100.000', value: 'Busco un regalo hasta $100.000 COP' },
  { id: 'budget_200k', title: 'Más de $100.000', value: 'Busco un regalo entre $100.000 y $300.000 COP' }
];

const DEFAULT_GIFT_FOLLOWUP_BUTTONS = [
  { id: 'gift_more', title: 'Ver otras ideas', value: 'Muéstrame otras ideas diferentes de regalo' },
  { id: 'gift_budget', title: 'Cambiar presupuesto', value: 'Quiero cambiar el presupuesto del regalo' }
];

const DEFAULT_PRODUCT_FOLLOWUP_BUTTONS = [
  { id: 'live_gift', title: 'Buscar un regalo', value: 'Ayúdame a buscar un regalo' },
  { id: 'live_other', title: 'Otro producto', value: 'Quiero comparar otro producto' }
];

function resolveLiveCommerceConfig(botConfig = {}) {
  const cfg = botConfig?.bot?.liveCommerceConfig || {};
  return {
    marketplaces: botConfig?.liveMarketplaces || ['exito', 'alkosto'],
    locale: cfg.locale || 'es-CO',
    currency: cfg.currency || 'COP',
    currencySymbol: cfg.currencySymbol || '$',
    budgetTolerance: Number(cfg.budgetTolerance) > 0 ? Number(cfg.budgetTolerance) : 1.35,
    maxResults: Math.max(1, Number(cfg.maxResults) || 4),
    limitPerMarket: Math.max(1, Number(cfg.limitPerMarket) || 2),
    budgetPresets:
      Array.isArray(cfg.budgetPresets) && cfg.budgetPresets.length > 0
        ? cfg.budgetPresets
        : DEFAULT_BUDGET_PRESETS,
    exploreButtons:
      Array.isArray(cfg.exploreButtons) && cfg.exploreButtons.length > 0
        ? cfg.exploreButtons
        : DEFAULT_GIFT_FOLLOWUP_BUTTONS,
    productFollowUpButtons:
      Array.isArray(cfg.productFollowUpButtons) && cfg.productFollowUpButtons.length > 0
        ? cfg.productFollowUpButtons
        : DEFAULT_PRODUCT_FOLLOWUP_BUTTONS
  };
}

function formatMoney(value = 0, liveCfg) {
  return `${liveCfg.currencySymbol}${(Number(value) || 0).toLocaleString(liveCfg.locale)}`;
}

function formatProductLinksForWhatsApp(products = [], liveCfg = { locale: 'es-CO', currencySymbol: '$' }) {
  if (!Array.isArray(products) || products.length === 0) return '';
  const blocks = products.slice(0, liveCfg.maxResults || 4).map((p, idx) => {
    const priceFmt = formatMoney(p.price, liveCfg);
    const discountPct =
      p.originalPrice && p.originalPrice > p.price
        ? Math.round(((p.originalPrice - p.price) / p.originalPrice) * 100)
        : 0;
    const discountTag = discountPct >= 5 ? ` 🔥 *-${discountPct}%*` : '';
    const origTag =
      p.originalPrice && p.originalPrice > p.price
        ? ` _(antes ${formatMoney(p.originalPrice, liveCfg)})_`
        : '';
    return `${idx + 1}. 🛍️ *${p.name}*\n   💰 *${priceFmt}*${origTag}${discountTag} · _${p.marketplace}_\n   👉 Ver oferta: ${p.url}`;
  });
  return `✨ *Ofertas disponibles ahora:*\n\n${blocks.join('\n\n')}`;
}

async function searchLiveProducts({
  query,
  maxBudget = null,
  marketplaces = ['exito', 'alkosto'],
  limitPerMarket = 2,
  budgetTolerance = 1.35,
  discoveryThreshold = 30
}) {
  if (!query || !String(query).trim()) return [];
  try {
    // Pedimos al menos 5 candidatos por tienda para tener margen tras descartar falsos positivos
    const fetchLimit = Math.max(Number(limitPerMarket) || 2, 5);
    const hunterRes = await HunterService.runHunterSearch(
      {
        id: 'live_commerce_search',
        type: 'HUNTER_SCRAPING',
        config: {
          mode: 'discovery',
          marketplaces,
          limitPerMarket: fetchLimit,
          homology: { discoveryThreshold }
        }
      },
      {
        input: { query: String(query).trim(), marketplaces },
        nodes: {}
      }
    );

    const found = Array.isArray(hunterRes?.marketplacesFound) ? hunterRes.marketplacesFound : [];
    // Priorizar siempre los candidatos con mayor homologyScore antes de elegir 1 por tienda
    const ranked = [...found].sort((a, b) => {
      const scoreDiff = (b.homologyScore || 0) - (a.homologyScore || 0);
      if (scoreDiff !== 0) return scoreDiff;
      return (a.position || 999) - (b.position || 999);
    });

    const seenMarkets = new Set();
    const candidatesByMarket = [];

    for (const item of ranked) {
      const price = Number(item.currentPrice || item.price || 0);
      if (!Number.isFinite(price) || price <= 0) continue;
      if (maxBudget && price > maxBudget * budgetTolerance) continue;

      const marketKey = String(item.storeKey || item.marketplace || item.store || '').toLowerCase();
      if (seenMarkets.has(marketKey)) continue;
      seenMarkets.add(marketKey);

      candidatesByMarket.push(item);
    }

    // Protección adicional contra outliers extremos de precio entre tiendas para la misma búsqueda
    const { valid: cleanItems } = filterPriceOutliers(candidatesByMarket, {
      pairMinRatio: 0.30,
      minRatio: 0.35
    });

    return cleanItems.map((item) => {
      const price = Number(item.currentPrice || item.price || 0);
      const origPrice = Number(item.originalPrice || price);
      return {
        name: item.name || item.title || query,
        price,
        originalPrice: origPrice > price ? origPrice : null,
        marketplace: item.marketplace || item.store || 'Tienda',
        url: item.url || '',
        image: item.image || null,
        homologyScore: item.homologyScore || null
      };
    });
  } catch (err) {
    console.warn('[LiveCommerceHandler] Error consultando HunterService:', err.message);
    return [];
  }
}

async function handleLiveProductSearch({ botConfig, message, history = [], entities = {}, channel = 'web' }) {
  const { bot } = botConfig;
  const liveCfg = resolveLiveCommerceConfig(botConfig);
  const productQuery = entities?.product || entities?.category || message;

  const liveProducts = await searchLiveProducts({
    query: productQuery,
    maxBudget: null,
    marketplaces: liveCfg.marketplaces,
    limitPerMarket: liveCfg.limitPerMarket,
    budgetTolerance: liveCfg.budgetTolerance
  });

  let knowledgeContext = '';
  try {
    const standardContext = await BotTrainingService.getKnowledgeContext(bot.botId, message);
    if (standardContext) knowledgeContext = standardContext;
  } catch {
    // Continuar con resultados en vivo
  }

  if (liveProducts.length > 0) {
    knowledgeContext += `\n\n=== OFERTAS EN TIEMPO REAL ENCONTRADAS ===\n${liveProducts
      .slice(0, liveCfg.maxResults)
      .map(
        (p) =>
          `- ${p.name} | Tienda: ${p.marketplace} | Precio: ${formatMoney(p.price, liveCfg)}${
            p.originalPrice ? ` (Antes: ${formatMoney(p.originalPrice, liveCfg)})` : ''
          } | URL: ${p.url}`
      )
      .join('\n')}`;
  }

  let reply = await generateKnowledgeResponse({
    message,
    history,
    botConfig,
    knowledgeContext,
    channel
  });

  if (channel === 'whatsapp' && liveProducts.length > 0 && !reply.includes('http')) {
    reply = `${reply}\n\n${formatProductLinksForWhatsApp(liveProducts, liveCfg)}`;
  }

  return {
    reply,
    action: 'PRODUCT_RECOMMENDATIONS',
    actionData: { products: liveProducts.slice(0, liveCfg.maxResults), query: productQuery },
    interactiveOptions: {
      type: 'buttons',
      buttonLabel: 'Seguir explorando',
      items: liveCfg.productFollowUpButtons
    }
  };
}

async function handleGiftAdvisor({ botConfig, message, history = [], entities = {}, channel = 'web' }) {
  const { bot } = botConfig;
  const liveCfg = resolveLiveCommerceConfig(botConfig);
  const botName = bot?.name || 'Asistente de Compras';
  const opCfg = AgentAIClient.getOperationConfig(botConfig, 'gift_advisor');
  const styleDirectives = AgentAIClient.buildStyleDirectives(botConfig);

  const prompt = `Eres el Asesor Experto en Regalos de ${botName} (Asistente de Regalos, Detalles y Amigo Secreto).
Moneda principal: ${liveCfg.currency}.
Tu misión es recomendar los mejores regalos o detalles para cualquier ocasión (amigo secreto, cumpleaños, detalles para parejas, familia, compañeros de trabajo).${styleDirectives}

Información actual:
Mensaje del usuario: "${message}"
Historial:
${(history || []).slice(-(opCfg.historyWindow || 4)).map((h) => `${h.role}: ${h.content}`).join('\n')}

Entidades extraídas previamente:
${JSON.stringify(entities, null, 2)}

Instrucciones:
1. Identifica el destinatario (ej: mamá, novio, amigo secreto, etc.), presupuesto aproximado en ${liveCfg.currency} e intereses.
2. Si el usuario aún no da suficiente información o solo saludó, responde amablemente y pregúntale: ¿Para quién es el regalo, sus gustos y qué presupuesto máximo tienes?
3. Si el usuario ya dio detalles o un presupuesto:
   - Recomienda 2 o 3 ideas de regalo muy concretas y creativas que se ajusten a ese presupuesto.
   - En "searchQueries", incluye entre 2 y 3 términos de búsqueda concretos de productos reales (categoría + marca/modelo, ej. "celular samsung galaxy a55", "audifonos sony wh-ch520"). Evita adjetivos ambiguos como "mejor gama", "gama alta" o "regalo ideal" que confunden los buscadores de tiendas.
   - Explica brevemente por qué son las mejores opciones para esa persona.

Responde ÚNICAMENTE en JSON con este formato:
{
  "needsMoreInfo": false,
  "replyText": "Texto de respuesta cálido, profesional y entusiasta",
  "recipient": "Texto o null",
  "budgetCOP": 50000,
  "interests": "Texto o null",
  "searchQueries": ["término 1", "término 2"]
}`;

  const budgetButtons = {
    type: 'buttons',
    buttonLabel: 'Presupuesto',
    items: liveCfg.budgetPresets
  };

  try {
    const aiResult = await AgentAIClient.generateJSON({
      botConfig,
      operation: 'gift_advisor',
      prompt,
      resourceType: 'agent'
    });

    const searchQueries = Array.isArray(aiResult?.searchQueries) ? aiResult.searchQueries.slice(0, 3) : [];
    let giftProducts = [];

    if (searchQueries.length > 0) {
      const settled = await Promise.all(
        searchQueries.map((q) =>
          searchLiveProducts({
            query: q,
            maxBudget: aiResult.budgetCOP,
            marketplaces: liveCfg.marketplaces,
            limitPerMarket: liveCfg.limitPerMarket,
            budgetTolerance: liveCfg.budgetTolerance
          })
        )
      );
      const seenUrls = new Set();
      giftProducts = settled
        .flat()
        .filter((item) => {
          if (!item) return false;
          const dedupKey = item.url || `${item.marketplace}:${item.name}`.toLowerCase();
          if (seenUrls.has(dedupKey)) return false;
          seenUrls.add(dedupKey);
          return true;
        })
        .slice(0, liveCfg.maxResults);
    }

    let replyText =
      aiResult?.replyText || '¡Hola! Cuéntame: ¿Para quién es el regalo y qué presupuesto tienes en mente?';
    if (channel === 'whatsapp' && giftProducts.length > 0) {
      replyText = `${replyText}\n\n${formatProductLinksForWhatsApp(giftProducts, liveCfg)}`;
    }

    const interactiveOptions =
      giftProducts.length === 0
        ? budgetButtons
        : {
            type: 'buttons',
            buttonLabel: 'Explorar más',
            items: liveCfg.exploreButtons
          };

    return {
      reply: replyText,
      action: 'GIFT_RECOMMENDATIONS',
      actionData: {
        recipient: aiResult?.recipient || null,
        budgetCOP: aiResult?.budgetCOP || null,
        interests: aiResult?.interests || null,
        giftProducts
      },
      interactiveOptions
    };
  } catch (err) {
    console.warn('[LiveCommerceHandler] Error en handleGiftAdvisor:', err.message);
    return {
      reply:
        '¡Con gusto te ayudo a encontrar el regalo ideal! Cuéntame: ¿Para quién es el regalo (ej: mamá, novio, amigo secreto), qué le gusta y cuál es tu presupuesto aproximado?',
      action: 'GIFT_RECOMMENDATIONS',
      actionData: { giftProducts: [] },
      interactiveOptions: budgetButtons
    };
  }
}

module.exports = {
  handleLiveProductSearch,
  handleGiftAdvisor,
  searchLiveProducts,
  formatProductLinksForWhatsApp,
  resolveLiveCommerceConfig
};
