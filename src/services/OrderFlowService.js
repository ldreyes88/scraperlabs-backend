// src/services/OrderFlowService.js
const CatalogService = require('./CatalogService');
const ChatSessionRepository = require('../repositories/ChatSessionRepository');
const { resolveBotTemplate } = require('../config/botTemplates');
const { nowColombiaISO } = require('../utils/time');

const formatCOP = (value = 0) => `$${(Number(value) || 0).toLocaleString('es-CO')}`;

const normalizeText = (str = '') =>
  String(str || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();

const PAYMENT_LABELS = {
  contra_entrega: '💵 Contra entrega',
  nequi: '💜 Transferencia Nequi',
  daviplata: '❤️ Daviplata',
  transferencia: '🏦 Transferencia',
  tarjeta: '💳 Tarjeta / Datáfono'
};

const ORDER_STATUS_LABELS = {
  pending: '⏳ Recibido (pendiente de preparación)',
  preparing: '👨‍🍳 En preparación',
  shipped: '🛵 En camino',
  delivered: '✅ Entregado',
  paid: '💳 Pagado',
  cancelled: '❌ Cancelado'
};

const EMPTY_FLOW = () => ({
  step: 'MENU',
  pendingProduct: null,
  cart: [],
  deliveryMode: null,
  address: '',
  paymentMethod: '',
  customerName: '',
  notes: '',
  lastOrderId: null,
  catalogPage: 0
});

/**
 * Motor determinístico híbrido de pedidos (0ms / $0 tokens en pasos guiados)
 * reutilizable por CUALQUIER bot con capability `catalog` (WhatsApp Cloud API y Web).
 * Cualquier pregunta abierta devuelve `null` para delegar a la IA con contexto completo.
 */
class OrderFlowService {
  static calcSubtotal(cart = []) {
    return (cart || []).reduce(
      (sum, item) => sum + (Number(item.unitPrice) || 0) * (Number(item.quantity) || 1),
      0
    );
  }

  static calcDeliveryFee(commerceCfg = {}, subtotal = 0, deliveryMode = 'domicilio') {
    if (deliveryMode === 'retiro') return 0;
    const freeMin = Number(commerceCfg.freeDeliveryMin) || 0;
    const baseFee = Number(commerceCfg.deliveryFee) || 0;
    if (freeMin > 0 && subtotal >= freeMin) return 0;
    return baseFee;
  }

  static formatCartLines(cart = []) {
    return (cart || [])
      .map(
        (i) =>
          `• ${i.quantity}x *${i.name}* — ${formatCOP((Number(i.unitPrice) || 0) * i.quantity)}${
            i.notes ? ` _(${i.notes})_` : ''
          }`
      )
      .join('\n');
  }

  static checkBusinessHours(commerceCfg = {}) {
    const bh = commerceCfg?.businessHours;
    if (!bh || !bh.enabled) {
      return { isOpen: true, scheduleLabel: '' };
    }
    const nowIso = nowColombiaISO();
    const timePart = nowIso.slice(11, 16);
    const dateObj = new Date(nowIso);
    const dayKeys = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
    const todayKey = dayKeys[dateObj.getDay()];
    const closedDays = Array.isArray(bh.closedDays) ? bh.closedDays : [];
    const openTime = bh.openTime || '09:00';
    const closeTime = bh.closeTime || '22:00';
    const scheduleLabel = `${openTime} – ${closeTime}`;

    if (closedDays.includes(todayKey)) {
      return { isOpen: false, scheduleLabel, reason: 'Hoy el establecimiento se encuentra cerrado.' };
    }

    const isOpen =
      closeTime >= openTime
        ? timePart >= openTime && timePart <= closeTime
        : timePart >= openTime || timePart <= closeTime;

    return {
      isOpen,
      scheduleLabel,
      reason: isOpen ? '' : `Nuestro horario de pedidos es de ${openTime} a ${closeTime} (hora Colombia).`
    };
  }

  static async saveFlow(sessionId, flow) {
    if (!sessionId) return;
    await ChatSessionRepository.updateMetadata(sessionId, { orderFlow: flow }).catch(() => {});
  }

  static buildMenuResponse(bot, flow, introOverride = null) {
    const tpl = resolveBotTemplate(bot);
    const cartCount = (flow.cart || []).reduce((s, i) => s + (Number(i.quantity) || 1), 0);
    const items = [
      {
        id: 'ord:start',
        title: '🛒 Hacer un pedido',
        description: `Elegir ${tpl.itemPlural} y armar carrito`,
        value: 'Quiero hacer un pedido'
      },
      {
        id: 'ord:catalog',
        title: `📋 Ver ${tpl.catalogLabel} y precios`,
        description: `Precios actualizados en COP`,
        value: `Quiero ver el ${tpl.catalogLabel} y precios`
      }
    ];

    if (cartCount > 0) {
      items.push({
        id: 'ord:cart',
        title: `🛍️ Ver carrito (${cartCount})`,
        description: `Subtotal: ${formatCOP(this.calcSubtotal(flow.cart))}`,
        value: 'Ver mi carrito'
      });
    }

    if (flow.lastOrderId) {
      items.push({
        id: 'ord:status',
        title: '📦 Estado de mi pedido',
        description: `Consultar orden #${flow.lastOrderId}`,
        value: 'Ver estado de mi pedido'
      });
    }

    const content =
      introOverride ||
      bot.branding?.welcomeMessage ||
      `¡Hola! Bienvenido a *${bot.name}* 👋\n\nUsa los botones para ver nuestro ${tpl.catalogLabel} o armar tu pedido en segundos, o escríbeme cualquier pregunta libre.`;

    return {
      reply: content,
      action: 'ORDER_FLOW_MENU',
      actionData: { step: 'MENU', cartCount },
      interactiveOptions: {
        type: items.length <= 3 ? 'buttons' : 'list',
        buttonLabel: 'Ver opciones',
        sectionTitle: bot.name?.slice(0, 24) || 'Opciones',
        items
      }
    };
  }

  static selectChatProducts(allProducts = [], tpl) {
    const available = (allProducts || []).filter(
      (p) => tpl.skipStockDeduction || p.available || (Number(p.stock) || 0) > 0
    );
    const featured = available.filter((p) => Boolean(p.featured));
    const list = (featured.length > 0 ? featured : available).sort(
      (a, b) => (Number(b.priority) || 0) - (Number(a.priority) || 0) || String(a.name || '').localeCompare(String(b.name || ''))
    );
    return {
      list,
      allAvailable: available,
      isFilteredByFeatured: featured.length > 0 && featured.length < available.length
    };
  }

  static async buildProductPickerResponse(bot, page = 0, introText = null) {
    const tpl = resolveBotTemplate(bot);
    const allProducts = await CatalogService.searchProductsForBot(bot, '', { limit: 60 });
    const { list: available, isFilteredByFeatured } = this.selectChatProducts(allProducts, tpl);

    if (available.length === 0) {
      return {
        reply: `Aún no hay ${tpl.itemPlural} activos en el ${tpl.catalogLabel} de *${bot.name}*.`,
        action: 'ORDER_FLOW_EMPTY_CATALOG',
        actionData: {}
      };
    }

    // Meta WhatsApp permite máx 10 filas por lista. Paginamos de a 9 + 1 botón de "Ver más / Anterior"
    const pageSize = 9;
    const totalPages = Math.max(1, Math.ceil(available.length / pageSize));
    const safePage = Math.max(0, Math.min(page, totalPages - 1));
    const slice = available.slice(safePage * pageSize, (safePage + 1) * pageSize);

    const listItems = slice.map((p) => ({
      id: `ord:prod:${p.sku}`,
      title: String(p.name || p.sku).slice(0, 24),
      description: `${p.priceFormatted || formatCOP(p.price)}${
        p.description ? ` · ${String(p.description).slice(0, 44)}` : ''
      }`,
      value: `Elegir ${p.name}`
    }));

    if (totalPages > 1) {
      const nextPage = (safePage + 1) % totalPages;
      listItems.push({
        id: `ord:page:${nextPage}`,
        title: safePage + 1 < totalPages ? '➡️ Ver más productos' : '⬅️ Volver al inicio',
        description: `Página ${safePage + 1} de ${totalPages} (${available.length} disponibles)`,
        value: 'Ver más productos'
      });
    }

    const extraSearchHint = isFilteredByFeatured
      ? `\n\n_Estos son nuestros ${tpl.itemPlural} destacados ⭐. Si buscas otro, escríbeme su nombre._`
      : '';

    return {
      reply:
        (introText ||
          `Elige el ${tpl.itemLabel} de *${bot.name}* que deseas agregar a tu carrito${
            totalPages > 1 ? ` (página ${safePage + 1}/${totalPages})` : ''
          }:`) + extraSearchHint,
      action: 'ORDER_FLOW_PICK_PRODUCT',
      actionData: { step: 'PICK_PRODUCT', page: safePage, totalProducts: available.length, isFilteredByFeatured },
      interactiveOptions: {
        type: 'list',
        buttonLabel: `Elegir ${tpl.itemLabel}`.slice(0, 20),
        sectionTitle: isFilteredByFeatured ? '⭐ Productos destacados' : `${tpl.catalogTitle} disponible`.slice(0, 24),
        items: listItems
      }
    };
  }

  static buildCartSummaryResponse(bot, flow, prefixText = '') {
    const commerceCfg = bot.commerceConfig || {};
    const subtotal = this.calcSubtotal(flow.cart);
    const freeMin = Number(commerceCfg.freeDeliveryMin) || 0;
    const baseFee = Number(commerceCfg.deliveryFee) || 0;

    let deliveryHint = '';
    if (freeMin > 0 && subtotal >= freeMin) {
      deliveryHint = '\n🎉 ¡Tu pedido califica para *domicilio GRATIS*!';
    } else if (baseFee > 0) {
      deliveryHint = `\n🛵 Domicilio estimado: ${formatCOP(baseFee)}${
        freeMin > 0 ? ` (gratis desde ${formatCOP(freeMin)})` : ''
      }`;
    }

    return {
      reply: `${prefixText ? `${prefixText}\n\n` : ''}🛍️ *Tu carrito en ${bot.name}:*\n\n${this.formatCartLines(
        flow.cart
      )}\n\n*Subtotal:* ${formatCOP(subtotal)}${deliveryHint}`,
      action: 'ORDER_FLOW_CART',
      actionData: { step: 'CART_OPTIONS', subtotal, itemsCount: flow.cart.length },
      interactiveOptions: {
        type: 'buttons',
        buttonLabel: 'Opciones del carrito',
        items: [
          { id: 'ord:checkout', title: '✅ Finalizar pedido', value: 'Finalizar pedido' },
          { id: 'ord:add_more', title: '➕ Agregar otro', value: 'Agregar otro producto' },
          { id: 'ord:clear', title: '🗑️ Vaciar carrito', value: 'Vaciar carrito' }
        ]
      }
    };
  }

  static buildPaymentButtons(commerceCfg = {}) {
    const methods =
      Array.isArray(commerceCfg.paymentMethods) && commerceCfg.paymentMethods.length > 0
        ? commerceCfg.paymentMethods
        : ['contra_entrega', 'nequi'];

    return {
      type: methods.length <= 3 ? 'buttons' : 'list',
      buttonLabel: 'Medio de pago',
      sectionTitle: 'Medios de pago',
      items: methods.slice(0, 3).map((m) => ({
        id: `ord:pay:${m}`,
        title: (PAYMENT_LABELS[m] || m).slice(0, 20),
        value: `Pago con ${m}`
      }))
    };
  }

  static buildConfirmResponse(bot, flow) {
    const tpl = resolveBotTemplate(bot);
    const commerceCfg = bot.commerceConfig || {};
    const subtotal = this.calcSubtotal(flow.cart);
    const deliveryFee = this.calcDeliveryFee(commerceCfg, subtotal, flow.deliveryMode);
    const total = subtotal + deliveryFee;
    const payLabel = PAYMENT_LABELS[flow.paymentMethod] || flow.paymentMethod || 'Contra entrega';

    return {
      reply: `Revisa y confirma tu pedido en *${bot.name}*:\n\n${this.formatCartLines(
        flow.cart
      )}\n\n• *Cliente:* ${flow.customerName || 'Cliente WhatsApp'}\n• *Entrega:* ${
        flow.deliveryMode === 'retiro'
          ? tpl.pickupLabel
          : `Domicilio (${flow.address || 'Por confirmar'})`
      }\n• *Pago:* ${payLabel}${
        flow.paymentMethod === 'nequi' && commerceCfg.nequiNumber
          ? ` (Nequi: ${commerceCfg.nequiNumber})`
          : ''
      }\n• *Subtotal:* ${formatCOP(subtotal)}\n• *Domicilio:* ${
        deliveryFee === 0 ? 'GRATIS' : formatCOP(deliveryFee)
      }\n• *Total a pagar:* *${formatCOP(total)}*`,
      action: 'ORDER_FLOW_CONFIRM',
      actionData: { step: 'CONFIRM', subtotal, deliveryFee, total },
      interactiveOptions: {
        type: 'buttons',
        buttonLabel: 'Confirmar pedido',
        items: [
          { id: 'ord:confirm', title: '✅ Confirmar pedido', value: 'Confirmar pedido' },
          { id: 'ord:add_more', title: '➕ Agregar otro', value: 'Agregar otro producto' },
          { id: 'ord:clear', title: '🗑️ Cancelar', value: 'Vaciar carrito' }
        ]
      }
    };
  }

  /**
   * Intenta resolver el mensaje dentro del flujo guiado determinístico.
   * Devuelve `{ reply, action, actionData, interactiveOptions }` si aplicó,
   * o `null` si es una pregunta libre que debe atender la IA.
   */
  static async tryHandle({ message, bot, session, userContact, channel, sessionId, interactiveReplyId = '' }) {
    // No interferir con bots de BD externa masiva (ej. Caribe Partes 21k SKUs que requieren búsqueda por vehículo/OEM)
    const source = CatalogService.getCatalogSource(bot);
    if (source.originDataType === 'external_db') {
      return null;
    }

    const tpl = resolveBotTemplate(bot);
    const commerceCfg = bot.commerceConfig || {};
    const saved = session?.metadata?.orderFlow || EMPTY_FLOW();
    const flow = {
      ...EMPTY_FLOW(),
      ...saved,
      cart: Array.isArray(saved.cart) ? [...saved.cart] : [],
      customerName:
        saved.customerName || session?.leadData?.name || userContact?.name || ''
    };
    const customerPhone =
      session?.leadData?.phone || userContact?.phone || userContact?.rawIdentifier || '';

    const replyId = String(interactiveReplyId || '').trim();
    const rawText = String(message || '').trim();
    const norm = normalizeText(rawText);

    // 1. Comandos globales determinísticos (botones o frases exactas)
    const isSimpleGreeting =
      /^((hola|holi|holaa+|buenas|buen dia|buenos dias|buenas tardes|buenas noches|hey|hi|hello|saludos)[\s,!?.¡¿]*){1,3}$/i.test(
        norm
      );

    if (
      replyId === 'ord:menu' ||
      norm === 'menu' ||
      norm === 'menu principal' ||
      (isSimpleGreeting && flow.cart.length === 0 && flow.step === 'MENU')
    ) {
      flow.step = 'MENU';
      await this.saveFlow(sessionId, flow);
      return this.buildMenuResponse(bot, flow);
    }

    if (
      replyId === 'ord:catalog' ||
      replyId === 'cat_view' ||
      norm === 'catalogo' ||
      norm === 'ver catalogo' ||
      norm === 'ver catalogo y precios' ||
      norm === 'quiero ver el catalogo y precios' ||
      norm === 'ver menu' ||
      norm === 'ver menu y precios' ||
      norm === 'precios' ||
      norm === 'ver precios'
    ) {
      const products = await CatalogService.searchProductsForBot(bot, '', { limit: 60 });
      const { list: available, isFilteredByFeatured } = this.selectChatProducts(products, tpl);
      flow.step = 'MENU';
      await this.saveFlow(sessionId, flow);

      if (available.length === 0) {
        return {
          reply: `Todavía no hay ${tpl.itemPlural} publicados en *${bot.name}*.`,
          action: 'ORDER_FLOW_CATALOG',
          actionData: {}
        };
      }

      const listText = available
        .map(
          (p) =>
            `• *${p.name}* — ${p.priceFormatted || formatCOP(p.price)}${
              p.description ? `\n  _${p.description}_` : ''
            }`
        )
        .join('\n');

      const extras = [
        commerceCfg.deliveryFee > 0
          ? `*Domicilio:* ${formatCOP(commerceCfg.deliveryFee)}${
              commerceCfg.freeDeliveryMin > 0
                ? ` (gratis desde ${formatCOP(commerceCfg.freeDeliveryMin)})`
                : ''
            }`
          : null,
        tpl.deliveryEta ? `*Entrega:* ${tpl.deliveryEta}` : null,
        commerceCfg.nequiNumber ? `*Nequi:* ${commerceCfg.nequiNumber}` : null
      ]
        .filter(Boolean)
        .join('\n');

      const featuredNote = isFilteredByFeatured
        ? `\n\n_Mostrando nuestros ${available.length} ${tpl.itemPlural} destacados ⭐. Si buscas otro específico, escríbeme su nombre._`
        : '';

      return {
        reply: `Este es el ${tpl.catalogLabel}${isFilteredByFeatured ? ' destacado ⭐' : ''} de *${bot.name}*:\n\n${listText}${
          extras ? `\n\n${extras}` : ''
        }${featuredNote}\n\n¿Deseas agregar ${tpl.itemPlural} a tu pedido?`,
        action: 'ORDER_FLOW_CATALOG',
        actionData: { count: available.length },
        interactiveOptions: {
          type: 'buttons',
          buttonLabel: 'Opciones',
          items: [
            { id: 'ord:start', title: '🛒 Hacer un pedido', value: 'Quiero hacer un pedido' },
            ...(flow.cart.length > 0
              ? [{ id: 'ord:cart', title: `🛍️ Ver carrito (${flow.cart.reduce((s, i) => s + i.quantity, 0)})`, value: 'Ver carrito' }]
              : []),
            { id: 'ord:menu', title: 'Menú principal', value: 'Menú principal' }
          ]
        }
      };
    }

    if (
      replyId === 'ord:start' ||
      replyId === 'ord:add_more' ||
      replyId === 'cat_order' ||
      replyId === 'cart_more' ||
      norm === 'hacer pedido' ||
      norm === 'hacer un pedido' ||
      norm === 'quiero hacer un pedido' ||
      norm === 'agregar otro' ||
      norm === 'agregar otro producto' ||
      norm === 'quiero agregar otro producto' ||
      norm === 'hacer otro pedido'
    ) {
      flow.step = 'PICK_PRODUCT';
      flow.catalogPage = 0;
      await this.saveFlow(sessionId, flow);
      return this.buildProductPickerResponse(bot, 0);
    }

    if (replyId.startsWith('ord:page:')) {
      const page = parseInt(replyId.replace('ord:page:', ''), 10) || 0;
      flow.step = 'PICK_PRODUCT';
      flow.catalogPage = page;
      await this.saveFlow(sessionId, flow);
      return this.buildProductPickerResponse(bot, page);
    }

    if (
      replyId === 'ord:clear' ||
      replyId === 'cart_clear' ||
      norm === 'vaciar carrito' ||
      norm === 'borrar carrito'
    ) {
      const cleared = { ...EMPTY_FLOW(), lastOrderId: flow.lastOrderId, customerName: flow.customerName };
      await this.saveFlow(sessionId, cleared);
      return this.buildMenuResponse(
        bot,
        cleared,
        '🗑️ Tu carrito quedó vacío. ¿Qué te gustaría hacer ahora?'
      );
    }

    if (replyId === 'ord:cart' || norm === 'ver carrito' || norm === 'ver mi carrito' || norm === 'carrito') {
      if (flow.cart.length === 0) {
        flow.step = 'MENU';
        await this.saveFlow(sessionId, flow);
        return {
          reply: `Tu carrito está vacío todavía. ¡Elige un ${tpl.itemLabel} para empezar tu pedido!`,
          action: 'ORDER_FLOW_CART_EMPTY',
          actionData: {},
          interactiveOptions: {
            type: 'buttons',
            items: [
              { id: 'ord:start', title: '🛒 Hacer un pedido', value: 'Quiero hacer un pedido' },
              { id: 'ord:catalog', title: `📋 Ver ${tpl.catalogLabel}`, value: `Ver ${tpl.catalogLabel}` }
            ]
          }
        };
      }
      flow.step = 'CART_OPTIONS';
      await this.saveFlow(sessionId, flow);
      return this.buildCartSummaryResponse(bot, flow);
    }

    if (replyId === 'ord:status' || norm.includes('estado de mi pedido') || norm.includes('estado del pedido')) {
      if (!flow.lastOrderId) {
        return {
          reply: 'Aún no tienes un pedido confirmado en esta conversación. ¿Deseas armar uno ahora?',
          action: 'ORDER_FLOW_NO_ORDER',
          actionData: {},
          interactiveOptions: {
            type: 'buttons',
            items: [
              { id: 'ord:start', title: '🛒 Hacer un pedido', value: 'Quiero hacer un pedido' },
              { id: 'ord:catalog', title: `📋 Ver ${tpl.catalogLabel}`, value: `Ver ${tpl.catalogLabel}` }
            ]
          }
        };
      }
      const order = await CatalogService.findOrderByOrderId(bot.botId, flow.lastOrderId);
      if (!order) {
        return {
          reply: `No encontré el pedido *#${flow.lastOrderId}* en los registros recientes.`,
          action: 'ORDER_FLOW_STATUS_NOT_FOUND',
          actionData: {}
        };
      }
      const statusLabel =
        order.status === 'shipped' && order.deliveryMode === 'retiro'
          ? '🏪 Listo para recoger'
          : ORDER_STATUS_LABELS[order.status] || order.status;
      return {
        reply: `📦 *Estado de tu pedido #${order.orderId}*\n\n• *Estado:* ${statusLabel}\n• *Total:* ${formatCOP(
          order.total
        )}\n• *Entrega:* ${
          order.deliveryMode === 'retiro' ? tpl.pickupLabel : `Domicilio (${order.address || ''})`
        }\n• *Pago:* ${PAYMENT_LABELS[order.paymentMethod] || order.paymentMethod}`,
        action: 'ORDER_FLOW_STATUS',
        actionData: { orderId: order.orderId, status: order.status },
        interactiveOptions: {
          type: 'buttons',
          items: [
            { id: 'ord:start', title: '🛒 Hacer otro pedido', value: 'Quiero hacer un pedido' },
            { id: 'ord:menu', title: 'Menú principal', value: 'Menú principal' }
          ]
        }
      };
    }

    // 2. Selección directa de producto (por botón/lista `ord:prod:<SKU>` o `prod_<SKU>`,
    //    en PICK_PRODUCT, o cuando el cliente escribe directamente "Quiero pedir Berry Coffee" desde MENU/CART_OPTIONS)
    const skuFromBtn = replyId.startsWith('ord:prod:')
      ? replyId.replace('ord:prod:', '')
      : replyId.startsWith('prod_')
      ? replyId.replace('prod_', '')
      : null;

    const looksLikeDirectOrder =
      !rawText.includes('?') &&
      /\b(quiero|pedir|comprar|dame|agregar|agrega|anadir|añadir|necesito|llevo|encargar|apartar)\b/i.test(norm);

    if (
      skuFromBtn ||
      flow.step === 'PICK_PRODUCT' ||
      (looksLikeDirectOrder && (flow.step === 'MENU' || flow.step === 'CART_OPTIONS'))
    ) {
      const allProducts = await CatalogService.searchProductsForBot(bot, '', { limit: 60 });
      const chosen = skuFromBtn
        ? allProducts.find((p) => String(p.sku).toUpperCase() === skuFromBtn.toUpperCase())
        : allProducts.find((p) => {
            const pNorm = normalizeText(p.name);
            return pNorm.length >= 3 && (norm === pNorm || norm.includes(pNorm));
          });

      if (chosen) {
        // Si el cliente ya escribió una cantidad explícita (ej. "Quiero pedir 2 Berry Coffee"), agregar directo al carrito
        const explicitQtyMatch = !skuFromBtn
          ? norm.match(/\b([1-9]\d?)\s+(?:x\s+)?[a-z]/i)
          : null;
        const explicitQty = explicitQtyMatch ? parseInt(explicitQtyMatch[1], 10) : null;

        if (explicitQty && explicitQty > 0 && explicitQty <= 99) {
          const idx = flow.cart.findIndex((i) => i.sku === chosen.sku);
          if (idx >= 0) {
            flow.cart[idx].quantity += explicitQty;
          } else {
            flow.cart.push({
              sku: chosen.sku,
              name: chosen.name,
              unitPrice: Number(chosen.price) || 0,
              quantity: explicitQty
            });
          }
          flow.pendingProduct = null;
          flow.step = 'CART_OPTIONS';
          await this.saveFlow(sessionId, flow);
          return this.buildCartSummaryResponse(
            bot,
            flow,
            `✅ Agregado al carrito: *${explicitQty}x ${chosen.name}*.`
          );
        }

        // Si NO especificó cantidad (ej. "Quiero pedir Berry Coffee"), preguntar cantidad con botones 1 / 2 / 3
        flow.pendingProduct = {
          sku: chosen.sku,
          name: chosen.name,
          unitPrice: Number(chosen.price) || 0,
          description: chosen.description || ''
        };
        flow.step = 'PICK_QTY';
        await this.saveFlow(sessionId, flow);
        return {
          reply: `Elegiste *${chosen.name}* (${formatCOP(chosen.price)}).${
            chosen.description ? `\n_${chosen.description}_` : ''
          }\n\n¿Cuántas unidades deseas agregar? *(Puedes tocar un botón o escribir un número)*`,
          action: 'ORDER_FLOW_PICK_QTY',
          actionData: { step: 'PICK_QTY', sku: chosen.sku },
          interactiveOptions: {
            type: 'buttons',
            buttonLabel: 'Cantidad',
            items: [
              { id: 'ord:qty:1', title: '1 unidad', value: '1 unidad' },
              { id: 'ord:qty:2', title: '2 unidades', value: '2 unidades' },
              { id: 'ord:qty:3', title: '3 unidades', value: '3 unidades' }
            ]
          }
        };
      }
      // Si escribió una pregunta abierta en PICK_PRODUCT, dejar pasar a la IA
      if (rawText.includes('?')) return null;
    }

    // 3. Selección de cantidad
    if (flow.step === 'PICK_QTY' && flow.pendingProduct) {
      let qty = null;
      if (replyId.startsWith('ord:qty:')) {
        qty = parseInt(replyId.replace('ord:qty:', ''), 10);
      } else {
        const match = norm.match(/^(\d{1,2})\b/) || norm.match(/\b(\d{1,2})\s*(unidad|unidades|und|cajas?|frascos?)?\b/);
        if (match && !rawText.includes('?')) {
          qty = parseInt(match[1], 10);
        }
      }

      if (qty && qty > 0 && qty <= 99) {
        const prod = flow.pendingProduct;
        const idx = flow.cart.findIndex((i) => i.sku === prod.sku);
        if (idx >= 0) {
          flow.cart[idx].quantity += qty;
        } else {
          flow.cart.push({
            sku: prod.sku,
            name: prod.name,
            unitPrice: prod.unitPrice,
            quantity: qty
          });
        }
        flow.pendingProduct = null;
        flow.step = 'CART_OPTIONS';
        await this.saveFlow(sessionId, flow);
        return this.buildCartSummaryResponse(bot, flow, `✅ Agregado al carrito: *${qty}x ${prod.name}*.`);
      }
      if (rawText.includes('?')) return null;
    }

    // 4. Finalizar pedido -> elegir entrega
    if (
      replyId === 'ord:checkout' ||
      (flow.step === 'CART_OPTIONS' && (norm.includes('finalizar') || norm.includes('pagar') || norm === 'listo'))
    ) {
      if (flow.cart.length === 0) {
        flow.step = 'PICK_PRODUCT';
        await this.saveFlow(sessionId, flow);
        return this.buildProductPickerResponse(bot, 0, 'Primero elige al menos un producto para tu pedido:');
      }

      const hours = this.checkBusinessHours(commerceCfg);
      if (!hours.isOpen) {
        return {
          reply: `⏰ En este momento *${bot.name}* está cerrado para recibir pedidos.\n\n${hours.reason}\n\nGuardamos tu carrito para cuando volvamos a abrir.`,
          action: 'OUTSIDE_BUSINESS_HOURS',
          actionData: { scheduleLabel: hours.scheduleLabel }
        };
      }

      const subtotal = this.calcSubtotal(flow.cart);
      const delFee = this.calcDeliveryFee(commerceCfg, subtotal, 'domicilio');
      flow.step = 'PICK_DELIVERY';
      await this.saveFlow(sessionId, flow);

      return {
        reply: `¡Genial! Vamos a confirmar tu entrega en *${bot.name}*.\n\n*Paso 1 de 3:* ¿Cómo deseas recibir tu pedido?`,
        action: 'ORDER_FLOW_PICK_DELIVERY',
        actionData: { step: 'PICK_DELIVERY' },
        interactiveOptions: {
          type: 'buttons',
          buttonLabel: 'Entrega',
          items: [
            {
              id: 'ord:delivery:domicilio',
              title: delFee === 0 ? '🛵 Domicilio (GRATIS)' : `🛵 Domicilio (${formatCOP(delFee)})`.slice(0, 20),
              value: 'Prefiero envío a domicilio'
            },
            {
              id: 'ord:delivery:retiro',
              title: `🏪 ${tpl.pickupLabel}`.slice(0, 20),
              value: `Prefiero ${tpl.pickupLabel}`
            }
          ]
        }
      };
    }

    // 5. Elegir modalidad de entrega
    if (
      replyId === 'ord:delivery:domicilio' ||
      replyId === 'del_domicilio' ||
      replyId === 'ord:delivery:retiro' ||
      replyId === 'del_retiro' ||
      flow.step === 'PICK_DELIVERY'
    ) {
      const isPickup =
        replyId === 'ord:delivery:retiro' ||
        replyId === 'del_retiro' ||
        norm.includes('recoger') ||
        norm.includes('retiro') ||
        norm.includes('tienda') ||
        norm.includes('local');
      const isDelivery =
        replyId === 'ord:delivery:domicilio' ||
        replyId === 'del_domicilio' ||
        norm.includes('domicilio') ||
        norm.includes('envio');

      if (isPickup && flow.cart.length > 0) {
        flow.deliveryMode = 'retiro';
        flow.address = commerceCfg.pickupAddress || tpl.pickupLabel;
        flow.step = 'PICK_PAYMENT';
        await this.saveFlow(sessionId, flow);
        return {
          reply: `Perfecto, queda para *${tpl.pickupLabel}* ($0 envío).\n\n*Paso 2 de 3:* ¿Cuál será tu medio de pago?`,
          action: 'ORDER_FLOW_PICK_PAYMENT',
          actionData: { step: 'PICK_PAYMENT' },
          interactiveOptions: this.buildPaymentButtons(commerceCfg)
        };
      }

      if (isDelivery && flow.cart.length > 0) {
        flow.deliveryMode = 'domicilio';
        flow.step = 'ASK_ADDRESS';
        await this.saveFlow(sessionId, flow);
        return {
          reply: '📍 Escribe tu *dirección completa, barrio y ciudad* para el domicilio:',
          action: 'ORDER_FLOW_ASK_ADDRESS',
          actionData: { step: 'ASK_ADDRESS' }
        };
      }
    }

    // 6. Capturar dirección
    if (flow.step === 'ASK_ADDRESS') {
      if (rawText.includes('?')) return null;
      if (rawText.length >= 5) {
        flow.address = rawText;
        flow.step = 'PICK_PAYMENT';
        await this.saveFlow(sessionId, flow);
        return {
          reply: `Dirección registrada: *${rawText}*.\n\n*Paso 2 de 3:* Elige tu medio de pago:`,
          action: 'ORDER_FLOW_PICK_PAYMENT',
          actionData: { step: 'PICK_PAYMENT' },
          interactiveOptions: this.buildPaymentButtons(commerceCfg)
        };
      }
    }

    // 7. Elegir medio de pago
    if (
      replyId.startsWith('ord:pay:') ||
      replyId === 'pay_contraentrega' ||
      replyId === 'pay_nequi' ||
      flow.step === 'PICK_PAYMENT'
    ) {
      let chosenPay = null;
      if (replyId.startsWith('ord:pay:')) {
        chosenPay = replyId.replace('ord:pay:', '');
      } else if (replyId === 'pay_contraentrega' || norm.includes('contra') || norm.includes('efectivo')) {
        chosenPay = 'contra_entrega';
      } else if (replyId === 'pay_nequi' || norm.includes('nequi')) {
        chosenPay = 'nequi';
      } else if (norm.includes('daviplata')) {
        chosenPay = 'daviplata';
      } else if (norm.includes('transfer')) {
        chosenPay = 'transferencia';
      } else if (norm.includes('tarjeta') || norm.includes('datafono')) {
        chosenPay = 'tarjeta';
      }

      if (chosenPay && flow.cart.length > 0) {
        flow.paymentMethod = chosenPay;
        if (flow.customerName && flow.customerName !== 'Visitante Demo') {
          flow.step = 'CONFIRM';
          await this.saveFlow(sessionId, flow);
          return this.buildConfirmResponse(bot, flow);
        }
        flow.step = 'ASK_NAME';
        await this.saveFlow(sessionId, flow);
        return {
          reply: '*Paso 3 de 3:* Por último, escribe tu *nombre completo* para generar el resumen de tu pedido:',
          action: 'ORDER_FLOW_ASK_NAME',
          actionData: { step: 'ASK_NAME' }
        };
      }
    }

    // 8. Capturar nombre del cliente
    if (flow.step === 'ASK_NAME') {
      if (rawText.includes('?')) return null;
      if (rawText.length >= 2) {
        flow.customerName = rawText;
        flow.step = 'CONFIRM';
        await this.saveFlow(sessionId, flow);
        return this.buildConfirmResponse(bot, flow);
      }
    }

    // 9. Confirmación final -> crear pedido en DynamoDB + comanda a cocina/despacho
    if (
      flow.step === 'CONFIRM' &&
      (replyId === 'ord:confirm' ||
        replyId === 'order_confirm' ||
        /^(si|sí|confirmo|confirmar|confirmar pedido|dale|listo|ok|perfecto)[!.,\s]*$/i.test(norm))
    ) {
      if (flow.cart.length === 0) return null;

      try {
        const order = await CatalogService.createOrderWithStockDeduction(bot, {
          items: flow.cart.map((i) => ({
            sku: i.sku,
            name: i.name,
            quantity: i.quantity,
            unitPrice: i.unitPrice,
            ...(i.notes ? { notes: i.notes } : {})
          })),
          customerName: flow.customerName || 'Cliente WhatsApp',
          customerPhone,
          deliveryMode: flow.deliveryMode || 'domicilio',
          address: flow.address || '',
          paymentMethod: flow.paymentMethod || 'contra_entrega',
          notes: flow.notes || '',
          channel,
          sessionId
        });

        const resetFlow = {
          ...EMPTY_FLOW(),
          customerName: flow.customerName,
          lastOrderId: order.orderId
        };
        await this.saveFlow(sessionId, resetFlow);

        const itemsLines = order.items
          .map(
            (i) =>
              `• ${i.quantity}x *${i.name}* — ${formatCOP(i.lineTotal)}${
                i.notes ? ` _(${i.notes})_` : ''
              }`
          )
          .join('\n');
        const deliveryLine = order.deliveryFee > 0 ? formatCOP(order.deliveryFee) : 'GRATIS';
        const etaLine = tpl.deliveryEta ? `\n• *Entrega estimada:* ${tpl.deliveryEta}` : '';

        return {
          reply: `✅ *¡Pedido confirmado en ${bot.name}!*\n\n• *Orden:* #${order.orderId}\n${itemsLines}\n• *Subtotal:* ${formatCOP(
            order.subtotal
          )}\n• *Domicilio:* ${deliveryLine}\n• *Total:* *${formatCOP(order.total)}*\n• *Entrega:* ${
            order.deliveryMode === 'retiro' ? tpl.pickupLabel : `Domicilio (${order.address || ''})`
          }\n• *Pago:* ${PAYMENT_LABELS[order.paymentMethod] || order.paymentMethod}${etaLine}\n\n${
            tpl.confirmClosing
          }`,
          action: 'ORDER_CREATED',
          actionData: { order },
          interactiveOptions: {
            type: 'buttons',
            buttonLabel: '¿Qué deseas hacer?',
            items: [
              { id: 'ord:status', title: '📦 Estado del pedido', value: 'Ver estado de mi pedido' },
              { id: 'ord:start', title: '🛒 Hacer otro pedido', value: 'Quiero hacer un pedido' }
            ]
          }
        };
      } catch (orderErr) {
        if (orderErr.code === 'INSUFFICIENT_STOCK') {
          return {
            reply: `⚠️ ${orderErr.message} ¿Deseas ajustar tu carrito?`,
            action: 'INSUFFICIENT_STOCK',
            actionData: { error: orderErr.message },
            interactiveOptions: {
              type: 'buttons',
              items: [
                { id: 'ord:clear', title: '🗑️ Vaciar carrito', value: 'Vaciar carrito' },
                { id: 'ord:start', title: '🛒 Elegir otro', value: 'Quiero hacer un pedido' }
              ]
            }
          };
        }
        throw orderErr;
      }
    }

    return null;
  }
}

module.exports = OrderFlowService;
