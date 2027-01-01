// src/services/orchestrator/flow/nodes/catalogShowcaseNode.js
/**
 * Nodo SHOW_CATALOG ("Vitrina: Productos o Servicios ⭐").
 *
 * Regla unificada tanto para productos (`catalog`) como para servicios (`booking_services`):
 * - Solo los marcados con ⭐ (`featured: true`) salen en la lista directa del chat
 *   cuando `prioritizeFeatured !== false` y existe al menos un destacado.
 * - El resto sigue 100% disponible si el cliente pregunta o escribe su nombre.
 * - Al seleccionar un ítem, precarga la selección en `vars` y continúa a `node.onSelect`
 *   (ej. `action_order` o `action_booking`).
 * - Si el cliente hace una pregunta informativa, deriva a `node.onQuestion` (ej. `rag_loop`).
 */
const CatalogService = require('../../../CatalogService');
const BookingService = require('../../../BookingService');
const BotKnowledgeRepository = require('../../../../repositories/BotKnowledgeRepository');
const CartStateService = require('../../CartStateService');
const TemplateEngine = require('../../../pipeline/TemplateEngine');
const PipelineService = require('../../../PipelineService');

const normalize = (str = '') =>
  String(str || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();

const QUESTION_RE =
  /(\?|envio|envío|domicilio|horario|direccion|dirección|ubicacion|ubicación|garantia|garantía|pago|nequi|wompi|cuanto dura|cuánto dura|como funciona|cómo funciona|asesor|humano)/i;

function formatPrice(value = 0, botConfig = {}) {
  const profile = botConfig?.commerceProfile || {};
  const symbol = profile.currencySymbol || botConfig?.bot?.bookingConfig?.currencySymbol || '$';
  const locale = profile.locale || botConfig?.bot?.bookingConfig?.locale || 'es-CO';
  return `${symbol}${Number(value || 0).toLocaleString(locale)}`;
}

async function loadItemsBySource({ source, bot, botConfig, node, flowState }) {
  if (source === 'booking_services') {
    const { services } = BookingService.getBookingConfig(bot);
    return services.map((s) => ({
      id: String(s.id),
      name: String(s.name || s.id),
      price: Number(s.price) || 0,
      priceFormatted: formatPrice(s.price, botConfig),
      durationMin: Number(s.durationMin) || 30,
      description: `${formatPrice(s.price, botConfig)} · ${Number(s.durationMin) || 30} min`,
      featured: Boolean(s.featured),
      priority: Number(s.priority) || 0,
      itemType: 'service',
      raw: s
    }));
  }

  if (source === 'knowledge_services') {
    const knowledgeItems = await BotKnowledgeRepository.getByBotId(bot.botId).catch(() => []);
    const unique = [];
    const seen = new Set();
    for (const k of knowledgeItems) {
      const svcs = Array.isArray(k.services) ? k.services : [];
      for (const s of svcs) {
        const label = typeof s === 'string' ? s : s?.name || '';
        const key = normalize(label);
        if (!label || seen.has(key)) continue;
        seen.add(key);
        unique.push({
          id: `ksrv_${unique.length + 1}`,
          name: label,
          price: 0,
          priceFormatted: '',
          description: typeof s === 'object' ? s.description || '' : '',
          featured: typeof s === 'object' ? Boolean(s.featured) : false,
          priority: typeof s === 'object' ? Number(s.priority) || 0 : 0,
          itemType: 'knowledge_service',
          raw: s
        });
      }
    }
    return unique;
  }

  if (source === 'pipeline' && node.config?.pipelineId) {
    const state = await PipelineService.execute(
      node.config.pipelineId,
      { query: '', botId: bot.botId, vars: flowState?.vars || {} },
      null,
      { clientId: bot.clientId, trigger: 'bot_flow_showcase' }
    ).catch(() => null);
    const list = Array.isArray(state?.output?.items) ? state.output.items : [];
    return list.map((it, idx) => ({
      id: String(it.id || it.sku || `item_${idx}`),
      name: String(it.name || it.title || `Ítem ${idx + 1}`),
      price: Number(it.price) || 0,
      priceFormatted: it.price ? formatPrice(it.price, botConfig) : '',
      description: String(it.description || ''),
      featured: Boolean(it.featured),
      priority: Number(it.priority) || 0,
      itemType: 'pipeline_item',
      raw: it
    }));
  }

  // Default: 'catalog' (productos)
  const profile = botConfig?.commerceProfile || CartStateService.buildCommerceProfile(bot, botConfig?.template);
  const maxItems = Number(node.config?.maxItems || profile?.catalogPicker?.maxItems || 100);
  const allProducts = await CatalogService.searchProductsForBot(bot, '', { limit: maxItems });
  const available = (allProducts || []).filter(
    (p) => profile.skipStockDeduction || p.available || (Number(p.stock) || 0) > 0
  );
  return available.map((p) => ({
    id: String(p.sku),
    name: String(p.name || p.sku),
    price: Number(p.price) || 0,
    priceFormatted: p.priceFormatted || formatPrice(p.price, botConfig),
    description: p.description ? String(p.description) : '',
    featured: Boolean(p.featured),
    priority: Number(p.priority) || 0,
    itemType: 'product',
    raw: p
  }));
}

function selectFeaturedOrAll(items = [], prioritizeFeatured = true) {
  const featured = prioritizeFeatured ? items.filter((it) => Boolean(it.featured)) : [];
  const list = (featured.length > 0 ? featured : items).sort(
    (a, b) =>
      (Number(b.priority) || 0) - (Number(a.priority) || 0) ||
      String(a.name || '').localeCompare(String(b.name || ''))
  );
  return {
    list,
    featuredCount: featured.length,
    isFilteredByFeatured: featured.length > 0 && featured.length < items.length
  };
}

function searchItemsByText(items = [], query = '') {
  const needle = normalize(query);
  if (!needle || needle.length < 2) return [];
  const tokens = needle.split(/\s+/).filter((t) => t.length >= 2);

  const scored = items
    .map((it) => {
      const nameNorm = normalize(it.name);
      const idNorm = normalize(it.id);
      const descNorm = normalize(it.description);
      const isExact = idNorm === needle || nameNorm === needle;
      let score = 0;
      if (isExact) score += 50;
      else if (nameNorm.includes(needle) || needle.includes(nameNorm)) score += 15;
      for (const tok of tokens) {
        if (nameNorm.includes(tok)) score += 4;
        else if (descNorm.includes(tok)) score += 1;
      }
      return { item: it, score, isExact };
    })
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score);

  if (scored.length === 0) return [];
  // Si hay coincidencia exacta por nombre o ID, seleccionarla directamente sin ambigüedad
  if (scored[0].isExact) return [scored[0].item];
  return scored.map((entry) => entry.item);
}

function buildShowcasePayload({ node, items, page = 0, isFilteredByFeatured, bot, botConfig, flowState }) {
  const cfg = node.config || {};
  const source = cfg.source || 'catalog';
  const isServices = source === 'booking_services' || source === 'knowledge_services';
  const itemLabel = isServices
    ? bot?.bookingConfig?.terminology?.serviceLabel || 'servicio'
    : botConfig?.template?.itemLabel || 'producto';
  const itemPlural = isServices
    ? bot?.bookingConfig?.terminology?.servicePlural || 'servicios'
    : botConfig?.template?.itemPlural || 'productos';

  if (items.length === 0) {
    return {
      reply: `Aún no hay ${itemPlural} activos configurados en *${bot?.name || 'nuestro negocio'}*.`,
      interactiveOptions: null,
      shownCount: 0
    };
  }

  const pageSize = Math.min(9, Math.max(2, Number(cfg.pageSize) || 8));
  const totalPages = Math.max(1, Math.ceil(items.length / pageSize));
  const safePage = Math.max(0, Math.min(page, totalPages - 1));
  const slice = items.slice(safePage * pageSize, (safePage + 1) * pageSize);

  const tplState = {
    bot: { name: bot?.name || bot?.botId || '' },
    vars: flowState?.vars || {}
  };
  const introBase = cfg.introText
    ? String(TemplateEngine.resolveTemplate(cfg.introText, tplState))
    : `Elige uno de nuestros ${itemPlural} de *${bot?.name || 'nuestro catálogo'}*${
        totalPages > 1 ? ` (página ${safePage + 1}/${totalPages})` : ''
      }:`;

  const featuredHint = isFilteredByFeatured
    ? `\n\n_Solo los marcados con ⭐ salen en esta lista directa; si buscas otro ${itemLabel}, escríbeme su nombre._`
    : '';

  const showPrice = cfg.showPrice !== false;
  const listItems = slice.map((it) => {
    const descParts = [];
    if (showPrice && it.priceFormatted) descParts.push(it.priceFormatted);
    if (it.itemType === 'service' && it.durationMin) descParts.push(`${it.durationMin} min`);
    else if (it.description && !it.description.includes(it.priceFormatted || '___')) {
      descParts.push(it.description.slice(0, 44));
    }
    return {
      id: `flow:cat:pick:${node.id}:${it.id}`,
      title: String(it.name).slice(0, 24),
      ...(descParts.length > 0 ? { description: descParts.join(' · ').slice(0, 68) } : {}),
      value: `Elegir ${it.name}`
    };
  });

  if (totalPages > 1) {
    const nextPage = (safePage + 1) % totalPages;
    listItems.push({
      id: `flow:cat:page:${node.id}:${nextPage}`,
      title: safePage + 1 < totalPages ? `➡️ Ver más ${itemPlural}`.slice(0, 24) : '⬅️ Volver al inicio',
      description: `Página ${safePage + 1} de ${totalPages} (${items.length} disponibles)`,
      value: 'Ver más opciones'
    });
  }

  return {
    reply: `${introBase}${featuredHint}`,
    interactiveOptions: {
      type: 'list',
      buttonLabel: `Elegir ${itemLabel}`.slice(0, 20),
      sectionTitle: isFilteredByFeatured
        ? `⭐ ${isServices ? 'Servicios' : 'Productos'} destacados`.slice(0, 24)
        : `${isServices ? 'Servicios' : 'Catálogo'} disponible`.slice(0, 24),
      items: listItems
    },
    shownCount: slice.length
  };
}

async function handleCatalogShowcase({
  node,
  flowState,
  isResuming,
  botConfig,
  bot,
  message,
  metadata = {}
}) {
  const cfg = node.config || {};
  const source = cfg.source || 'catalog';
  const prioritizeFeatured = cfg.prioritizeFeatured !== false;
  const replyId = String(metadata?.interactiveReplyId || '').trim();

  const allItems = await loadItemsBySource({ source, bot, botConfig, node, flowState });
  const { list: directItems, isFilteredByFeatured } = selectFeaturedOrAll(allItems, prioritizeFeatured);

  // Caso A: Reanudando porque el turno anterior mostró la vitrina
  if (isResuming) {
    // 1. Paginación
    const pagePrefix = `flow:cat:page:${node.id}:`;
    if (replyId.startsWith(pagePrefix)) {
      const nextPage = parseInt(replyId.slice(pagePrefix.length), 10) || 0;
      const payload = buildShowcasePayload({
        node,
        items: directItems,
        page: nextPage,
        isFilteredByFeatured,
        bot,
        botConfig,
        flowState
      });
      return {
        status: 'WAIT_INPUT',
        resumeNodeId: node.id,
        intent: source === 'booking_services' ? 'BOOKING' : 'CATALOG',
        action: 'FLOW_SHOW_CATALOG',
        reply: payload.reply,
        interactiveOptions: payload.interactiveOptions,
        traceDetail: `Página ${nextPage + 1} (${payload.shownCount} ítems)`
      };
    }

    // 2. Selección directa por botón (`flow:cat:pick:<nodeId>:<itemId>`)
    const pickPrefix = `flow:cat:pick:${node.id}:`;
    if (replyId.startsWith(pickPrefix)) {
      const pickedId = replyId.slice(pickPrefix.length);
      const picked = allItems.find((it) => String(it.id) === String(pickedId));
      if (picked) {
        return {
          status: 'CONTINUE',
          nextNodeId: node.onSelect || node.next || null,
          intent: source === 'booking_services' ? 'BOOKING' : 'ORDER',
          varsPatch: {
            selectedItemId: picked.id,
            selectedItemName: picked.name,
            selectedItemPrice: picked.price,
            selectedItemType: picked.itemType
          },
          overrideReplyId:
            picked.itemType === 'product'
              ? `ord:prod:${picked.id}`
              : picked.itemType === 'service'
              ? `bk:srv:${picked.id}`
              : '',
          traceDetail: `Seleccionó "${picked.name}" -> continúa a acción`
        };
      }
    }

    // 3. Si el cliente hizo una pregunta general en lugar de elegir, derivar a `onQuestion` (RAG)
    if (QUESTION_RE.test(String(message || ''))) {
      return {
        status: 'CONTINUE',
        nextNodeId: node.onQuestion || node.next || null,
        traceDetail: 'Consulta abierta desde vitrina -> RAG/Router'
      };
    }

    // 4. Búsqueda por nombre en TODO el universo de productos/servicios (incluidos NO marcados con ⭐)
    if (cfg.allowFreeTextSearch !== false) {
      const matches = searchItemsByText(allItems, message);
      if (matches.length === 1) {
        const picked = matches[0];
        return {
          status: 'CONTINUE',
          nextNodeId: node.onSelect || node.next || null,
          intent: source === 'booking_services' ? 'BOOKING' : 'ORDER',
          varsPatch: {
            selectedItemId: picked.id,
            selectedItemName: picked.name,
            selectedItemPrice: picked.price,
            selectedItemType: picked.itemType
          },
          overrideReplyId:
            picked.itemType === 'product'
              ? `ord:prod:${picked.id}`
              : picked.itemType === 'service'
              ? `bk:srv:${picked.id}`
              : '',
          traceDetail: `Encontró por nombre "${picked.name}" (búsqueda total) -> acción`
        };
      }
      if (matches.length > 1) {
        const payload = buildShowcasePayload({
          node,
          items: matches,
          page: 0,
          isFilteredByFeatured: false,
          bot,
          botConfig,
          flowState
        });
        return {
          status: 'WAIT_INPUT',
          resumeNodeId: node.id,
          intent: source === 'booking_services' ? 'BOOKING' : 'CATALOG',
          action: 'FLOW_SHOW_CATALOG_SEARCH',
          reply: `Encontré estas coincidencias para *"${String(message).trim()}"*:\n\n${payload.reply}`,
          interactiveOptions: payload.interactiveOptions,
          traceDetail: `${matches.length} coincidencias por nombre`
        };
      }
    }

    // 5. No coincidió con ningún ítem -> devolver al Router/onQuestion sin atrapar al cliente
    return {
      status: 'CONTINUE',
      nextNodeId: node.next || node.onQuestion || null,
      traceDetail: 'Sin coincidencia en vitrina -> continúa'
    };
  }

  // Caso B: Primera entrada al nodo -> mostrar lista directa (solo ⭐ si existen)
  const payload = buildShowcasePayload({
    node,
    items: directItems,
    page: 0,
    isFilteredByFeatured,
    bot,
    botConfig,
    flowState
  });

  return {
    status: 'WAIT_INPUT',
    resumeNodeId: node.id,
    intent: source === 'booking_services' ? 'BOOKING' : 'CATALOG',
    action: 'FLOW_SHOW_CATALOG',
    actionData: {
      source,
      isFilteredByFeatured,
      totalItems: allItems.length,
      directItems: directItems.length
    },
    reply: payload.reply,
    interactiveOptions: payload.interactiveOptions,
    traceDetail: isFilteredByFeatured
      ? `Mostró ${payload.shownCount} destacados ⭐ (de ${allItems.length} totales)`
      : `Mostró ${payload.shownCount} ítems disponibles`
  };
}

module.exports = { handleCatalogShowcase };
