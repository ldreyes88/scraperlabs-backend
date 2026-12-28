// src/services/orchestrator/handlers/liveCommerceHandler.js
/**
 * Módulo de Live Commerce (Comparación de precios en tiempo real + Asesor de Regalos).
 * Delega la búsqueda multi-tienda a `HunterService` (conectores declarativos en `ScraperLab-Domains`)
 * sin hardcodear credenciales ni endpoints de tiendas en el orquestador.
 */
const AIService = require('../../AIService');
const BotTrainingService = require('../../BotTrainingService');
const HunterService = require('../../hunter/HunterService');
const { generateKnowledgeResponse } = require('./knowledgeHandler');

/**
 * Formatea enlaces de productos reales de forma llamativa y accionable para WhatsApp.
 */
function formatProductLinksForWhatsApp(products = []) {
  if (!Array.isArray(products) || products.length === 0) return '';
  const blocks = products.slice(0, 4).map((p, idx) => {
    const priceFmt = `$${(Number(p.price) || 0).toLocaleString('es-CO')}`;
    const discountPct =
      p.originalPrice && p.originalPrice > p.price
        ? Math.round(((p.originalPrice - p.price) / p.originalPrice) * 100)
        : 0;
    const discountTag = discountPct >= 5 ? ` 🔥 *-${discountPct}%*` : '';
    const origTag =
      p.originalPrice && p.originalPrice > p.price
        ? ` _(antes $${Number(p.originalPrice).toLocaleString('es-CO')})_`
        : '';
    return `${idx + 1}. 🛍️ *${p.name}*\n   💰 *${priceFmt}*${origTag}${discountTag} · _${p.marketplace}_\n   👉 Ver oferta: ${p.url}`;
  });
  return `✨ *Ofertas disponibles ahora:*\n\n${blocks.join('\n\n')}`;
}

/**
 * Busca productos reales en paralelo a través de `HunterService` usando los marketplaces
 * configurados declarativamente en el bot / template.
 */
async function searchLiveProducts({ query, maxBudget = null, marketplaces = ['exito', 'alkosto'] }) {
  if (!query || !String(query).trim()) return [];
  try {
    const hunterRes = await HunterService.runHunterSearch(
      {
        id: 'live_commerce_search',
        type: 'HUNTER_SCRAPING',
        config: {
          mode: 'discovery',
          marketplaces,
          limitPerMarket: 2
        }
      },
      {
        input: { query: String(query).trim(), marketplaces },
        nodes: {}
      }
    );

    const found = Array.isArray(hunterRes?.marketplacesFound) ? hunterRes.marketplacesFound : [];
    const seenMarkets = new Set();
    const results = [];

    for (const item of found) {
      const price = Number(item.currentPrice || item.price || 0);
      if (!Number.isFinite(price) || price <= 0) continue;
      if (maxBudget && price > maxBudget * 1.35) continue;

      const marketKey = String(item.storeKey || item.marketplace || item.store || '').toLowerCase();
      if (seenMarkets.has(marketKey)) continue;
      seenMarkets.add(marketKey);

      const origPrice = Number(item.originalPrice || price);
      results.push({
        name: item.name || item.title || query,
        price,
        originalPrice: origPrice > price ? origPrice : null,
        marketplace: item.marketplace || item.store || 'Tienda',
        url: item.url || '',
        image: item.image || null
      });
    }

    return results;
  } catch (err) {
    console.warn('[LiveCommerceHandler] Error consultando HunterService:', err.message);
    return [];
  }
}

/**
 * Handler para intención `PRODUCT` en bots con capability `live_price_compare`.
 */
async function handleLiveProductSearch({ botConfig, message, history = [], entities = {}, channel = 'web' }) {
  const { bot, liveMarketplaces } = botConfig;
  const productQuery = entities?.product || entities?.category || message;

  const liveProducts = await searchLiveProducts({
    query: productQuery,
    maxBudget: null,
    marketplaces: liveMarketplaces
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
      .map(
        (p) =>
          `- ${p.name} | Tienda: ${p.marketplace} | Precio: $${p.price.toLocaleString('es-CO')}${
            p.originalPrice ? ` (Antes: $${p.originalPrice.toLocaleString('es-CO')})` : ''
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
    reply = `${reply}\n\n${formatProductLinksForWhatsApp(liveProducts)}`;
  }

  return {
    reply,
    action: 'PRODUCT_RECOMMENDATIONS',
    actionData: { products: liveProducts, query: productQuery },
    interactiveOptions: {
      type: 'buttons',
      buttonLabel: 'Seguir explorando',
      items: [
        { id: 'live_gift', title: 'Buscar un regalo', value: 'Ayúdame a buscar un regalo' },
        { id: 'live_other', title: 'Otro producto', value: 'Quiero comparar otro producto' }
      ]
    }
  };
}

/**
 * Handler para intención `GIFT_ADVICE` (o `mode === 'gift_advisor'`).
 */
async function handleGiftAdvisor({ botConfig, message, history = [], entities = {}, channel = 'web' }) {
  const { bot, liveMarketplaces } = botConfig;
  const botName = bot?.name || 'Asistente de Compras';

  const prompt = `Eres el Asesor Experto en Regalos de ${botName} en Colombia (Asistente de Regalos, Detalles y Amigo Secreto).
Tu misión es recomendar los mejores regalos o detalles para cualquier ocasión (amigo secreto, cumpleaños, detalles para parejas, familia, compañeros de trabajo).

Información actual:
Mensaje del usuario: "${message}"
Historial:
${(history || []).slice(-4).map((h) => `${h.role}: ${h.content}`).join('\n')}

Entidades extraídas previamente:
${JSON.stringify(entities, null, 2)}

Instrucciones:
1. Identifica el destinatario (ej: mamá, novio, amigo secreto, etc.), presupuesto aproximado en pesos colombianos (COP) e intereses.
2. Si el usuario aún no da suficiente información o solo saludó, responde amablemente y pregúntale: ¿Para quién es el regalo, sus gustos y qué presupuesto máximo tienes?
3. Si el usuario ya dio detalles o un presupuesto:
   - Recomienda 2 o 3 ideas de regalo muy concretas y creativas para Colombia que se ajusten a ese presupuesto.
   - En "searchQueries", incluye entre 2 y 3 términos de búsqueda específicos de productos reales para consultar en tiendas colombianas (ej: "cafetera prensa francesa", "audifonos bluetooth inalambricos", "termo acero inoxidable").
   - Explica brevemente por qué son las mejores opciones para esa persona.

Responde ÚNICAMENTE en JSON con este formato:
{
  "needsMoreInfo": false,
  "replyText": "Texto de respuesta cálido, profesional y entusiasta en español colombiano",
  "recipient": "Texto o null",
  "budgetCOP": 50000,
  "interests": "Texto o null",
  "searchQueries": ["término 1", "término 2"]
}`;

  const budgetButtons = {
    type: 'buttons',
    buttonLabel: 'Presupuesto',
    items: [
      { id: 'budget_50k', title: 'Hasta $50.000', value: 'Busco un regalo hasta $50.000 COP' },
      { id: 'budget_100k', title: 'Hasta $100.000', value: 'Busco un regalo hasta $100.000 COP' },
      { id: 'budget_200k', title: 'Más de $100.000', value: 'Busco un regalo entre $100.000 y $300.000 COP' }
    ]
  };

  try {
    const aiResult = await AIService.generateJSON(
      prompt,
      'gemini-flash-lite-latest',
      { temperature: 0.3 },
      {
        clientId: bot?.clientId || 'scraperlabs',
        resourceType: 'agent',
        resourceId: bot?.botId || 'bot',
        resourceName: `${botName} Gift Advisor`,
        operation: 'gift_advisor'
      }
    );

    const searchQueries = Array.isArray(aiResult?.searchQueries) ? aiResult.searchQueries.slice(0, 3) : [];
    let giftProducts = [];

    if (searchQueries.length > 0) {
      const settled = await Promise.all(
        searchQueries.map((q) =>
          searchLiveProducts({ query: q, maxBudget: aiResult.budgetCOP, marketplaces: liveMarketplaces })
        )
      );
      giftProducts = settled.flat().filter(Boolean).slice(0, 4);
    }

    let replyText =
      aiResult?.replyText || '¡Hola! Cuéntame: ¿Para quién es el regalo y qué presupuesto tienes en mente?';
    if (channel === 'whatsapp' && giftProducts.length > 0) {
      replyText = `${replyText}\n\n${formatProductLinksForWhatsApp(giftProducts)}`;
    }

    const interactiveOptions =
      giftProducts.length === 0
        ? budgetButtons
        : {
            type: 'buttons',
            buttonLabel: 'Explorar más',
            items: [
              { id: 'gift_more', title: 'Ver otras ideas', value: 'Muéstrame otras ideas diferentes de regalo' },
              { id: 'gift_budget', title: 'Cambiar presupuesto', value: 'Quiero cambiar el presupuesto del regalo' }
            ]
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
  formatProductLinksForWhatsApp
};
