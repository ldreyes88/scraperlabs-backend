// src/services/OrderFlowService.js
/**
 * Motor determinístico híbrido de pedidos (0ms / $0 tokens en pasos guiados)
 * 100% declarativo y compartido con el agente IA a través de `CartStateService`.
 *
 * Lee toda su configuración desde `bot.commerceConfig` / `bot.commerceConfig.orderFlow`:
 * - Moneda y locale (`currency`, `locale`, `currencySymbol`)
 * - Modalidades de entrega (`deliveryModes[]`) con tarifa y umbral de envío gratis
 * - Medios de pago (`paymentMethods[]`) con etiquetas, keywords e instrucciones
 * - Pasos de checkout ordenados (`checkoutSteps[]`: delivery, address, payment, notes, customerName, confirm)
 * - Presets de cantidad (`quantityPresets[]`, `maxQuantity`, `unitLabel`/`unitPlural`)
 * - Paginación y destacados (`catalogPicker`) y textos personalizables (`messages`)
 */
const CatalogService = require('./CatalogService');
const CartStateService = require('./orchestrator/CartStateService');
const { resolveBotTemplate } = require('../config/botTemplates');

const normalizeText = CartStateService.normalizeText;

class OrderFlowService {
  static calcSubtotal(cart = []) {
    return CartStateService.calcSubtotal(cart);
  }

  static calcDeliveryFee(commerceCfgOrProfile = {}, subtotal = 0, deliveryMode = 'domicilio') {
    return CartStateService.calcDeliveryFee(commerceCfgOrProfile, subtotal, deliveryMode);
  }

  static formatCartLines(cart = [], commerceProfile = null) {
    return CartStateService.formatCartLines(cart, commerceProfile);
  }

  static checkBusinessHours(commerceCfg = {}) {
    return CartStateService.checkBusinessHours(commerceCfg);
  }

  static resolveProfile(bot, botConfig = null) {
    if (botConfig?.commerceProfile) return botConfig.commerceProfile;
    const tpl = botConfig?.template || resolveBotTemplate(bot);
    return CartStateService.buildCommerceProfile(bot, tpl);
  }

  static buildMenuResponse(bot, flow, profile, tpl, introOverride = null) {
    const cartCount = (flow.items || []).reduce((s, i) => s + (Number(i.quantity) || 1), 0);
    const items = [
      {
        id: 'ord:start',
        title: '🛒 Hacer un pedido',
        description: `Elegir ${tpl.itemPlural} y armar carrito`,
        value: 'Quiero hacer un pedido'
      },
      {
        id: 'ord:catalog',
        title: `📋 Ver ${tpl.catalogLabel} y precios`.slice(0, 24),
        description: `Precios actualizados (${profile.currency})`,
        value: `Quiero ver el ${tpl.catalogLabel} y precios`
      }
    ];

    if (cartCount > 0) {
      items.push({
        id: 'ord:cart',
        title: `🛍️ Ver carrito (${cartCount})`.slice(0, 24),
        description: `Subtotal: ${CartStateService.formatMoney(this.calcSubtotal(flow.items), profile)}`,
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
      profile.messages?.welcome ||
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

  static selectChatProducts(allProducts = [], profile) {
    const available = (allProducts || []).filter(
      (p) => profile.skipStockDeduction || p.available || (Number(p.stock) || 0) > 0
    );
    const featured = profile.catalogPicker.prioritizeFeatured
      ? available.filter((p) => Boolean(p.featured))
      : [];
    const list = (featured.length > 0 ? featured : available).sort(
      (a, b) =>
        (Number(b.priority) || 0) - (Number(a.priority) || 0) ||
        String(a.name || '').localeCompare(String(b.name || ''))
    );
    return {
      list,
      allAvailable: available,
      isFilteredByFeatured: featured.length > 0 && featured.length < available.length
    };
  }

  static async buildProductPickerResponse(bot, profile, tpl, page = 0, introText = null) {
    const allProducts = await CatalogService.searchProductsForBot(bot, '', {
      limit: profile.catalogPicker.maxItems
    });
    const { list: available, isFilteredByFeatured } = this.selectChatProducts(allProducts, profile);

    if (available.length === 0) {
      return {
        reply:
          profile.messages?.emptyCatalog ||
          `Aún no hay ${tpl.itemPlural} activos en el ${tpl.catalogLabel} de *${bot.name}*.`,
        action: 'ORDER_FLOW_EMPTY_CATALOG',
        actionData: {}
      };
    }

    const pageSize = profile.catalogPicker.pageSize;
    const totalPages = Math.max(1, Math.ceil(available.length / pageSize));
    const safePage = Math.max(0, Math.min(page, totalPages - 1));
    const slice = available.slice(safePage * pageSize, (safePage + 1) * pageSize);

    const listItems = slice.map((p) => ({
      id: `ord:prod:${p.sku}`,
      title: String(p.name || p.sku).slice(0, 24),
      description: `${p.priceFormatted || CartStateService.formatMoney(p.price, profile)}${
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
      actionData: {
        step: 'PICK_PRODUCT',
        page: safePage,
        totalProducts: available.length,
        isFilteredByFeatured
      },
      interactiveOptions: {
        type: 'list',
        buttonLabel: `Elegir ${tpl.itemLabel}`.slice(0, 20),
        sectionTitle: isFilteredByFeatured
          ? '⭐ Productos destacados'
          : `${tpl.catalogTitle} disponible`.slice(0, 24),
        items: listItems
      }
    };
  }

  static buildCartSummaryResponse(bot, flow, profile, prefixText = '') {
    const subtotal = this.calcSubtotal(flow.items);
    const primaryShipping = profile.deliveryModes.find((m) => m.requiresAddress) || null;
    const freeMin = Number(primaryShipping?.freeMin ?? profile.freeDeliveryMin) || 0;
    const baseFee = Number(primaryShipping?.fee ?? profile.deliveryFee) || 0;

    let deliveryHint = '';
    if (primaryShipping) {
      if (freeMin > 0 && subtotal >= freeMin) {
        deliveryHint = '\n🎉 ¡Tu pedido califica para *envío GRATIS*!';
      } else if (baseFee > 0) {
        deliveryHint = `\n🛵 Envío estimado: ${CartStateService.formatMoney(baseFee, profile)}${
          freeMin > 0 ? ` (gratis desde ${CartStateService.formatMoney(freeMin, profile)})` : ''
        }`;
      }
    }

    return {
      reply: `${prefixText ? `${prefixText}\n\n` : ''}🛍️ *Tu carrito en ${bot.name}:*\n\n${this.formatCartLines(
        flow.items,
        profile
      )}\n\n*Subtotal:* ${CartStateService.formatMoney(subtotal, profile)}${deliveryHint}`,
      action: 'ORDER_FLOW_CART',
      actionData: { step: 'CART_OPTIONS', subtotal, itemsCount: flow.items.length },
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

  static buildDeliveryOptions(profile, subtotal) {
    const modes = profile.deliveryModes || [];
    return {
      type: modes.length <= 3 ? 'buttons' : 'list',
      buttonLabel: 'Entrega',
      sectionTitle: 'Modalidad de entrega',
      items: modes.slice(0, 10).map((m) => {
        const fee = CartStateService.calcDeliveryFee(profile, subtotal, m.id);
        const feeTag = m.requiresAddress
          ? fee === 0
            ? ' (GRATIS)'
            : ` (${CartStateService.formatMoney(fee, profile)})`
          : '';
        return {
          id: `ord:delivery:${m.id}`,
          title: `${m.label}${feeTag}`.slice(0, modes.length <= 3 ? 20 : 24),
          ...(modes.length > 3 ? { description: m.pickupAddress || (fee === 0 ? 'Sin costo' : CartStateService.formatMoney(fee, profile)) } : {}),
          value: `Prefiero ${m.shortLabel}`
        };
      })
    };
  }

  static buildPaymentButtons(profile) {
    const methods = profile.paymentMethods || [];
    return {
      type: methods.length <= 3 ? 'buttons' : 'list',
      buttonLabel: 'Medio de pago',
      sectionTitle: 'Medios de pago',
      items: methods.slice(0, 10).map((m) => ({
        id: `ord:pay:${m.id}`,
        title: String(m.label || m.id).slice(0, methods.length <= 3 ? 20 : 24),
        ...(methods.length > 3 && m.instructions ? { description: m.instructions.slice(0, 60) } : {}),
        value: `Pago con ${m.label || m.id}`
      }))
    };
  }

  static buildConfirmResponse(bot, flow, profile, tpl) {
    const subtotal = this.calcSubtotal(flow.items);
    const deliveryModeObj = CartStateService.resolveDeliveryMode(profile, flow.deliveryMode);
    const deliveryFee = deliveryModeObj
      ? CartStateService.calcDeliveryFee(profile, subtotal, deliveryModeObj.id)
      : 0;
    const total = subtotal + deliveryFee;
    const payObj = CartStateService.resolvePaymentMethod(profile, flow.paymentMethod);
    const payLabel = payObj?.label || flow.paymentMethod || 'Por definir';
    const payInstructions = payObj?.instructions ? ` (${payObj.instructions})` : '';

    const deliveryLine = deliveryModeObj
      ? `\n• *Entrega:* ${
          deliveryModeObj.requiresAddress
            ? `${deliveryModeObj.shortLabel} (${flow.address || 'Por confirmar'})`
            : `${deliveryModeObj.shortLabel}${deliveryModeObj.pickupAddress ? ` (${deliveryModeObj.pickupAddress})` : ''}`
        }`
      : '';
    const notesLine = flow.notes ? `\n• *Notas:* ${flow.notes}` : '';
    const feeLine =
      profile.deliveryModes.length > 0
        ? `\n• *Envío:* ${deliveryFee === 0 ? 'GRATIS' : CartStateService.formatMoney(deliveryFee, profile)}`
        : '';

    const header =
      profile.messages?.confirmHeader || `Revisa y confirma tu pedido en *${bot.name}*:`;

    return {
      reply: `${header}\n\n${this.formatCartLines(flow.items, profile)}\n\n• *Cliente:* ${
        flow.customerName || 'Cliente'
      }${deliveryLine}\n• *Pago:* ${payLabel}${payInstructions}${notesLine}\n• *Subtotal:* ${CartStateService.formatMoney(
        subtotal,
        profile
      )}${feeLine}\n• *Total a pagar:* *${CartStateService.formatMoney(total, profile)}*`,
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
   * Avanza automáticamente por `profile.checkoutSteps`, saltando pasos ya completos
   * o que no aplican (ej. entrega única, producto digital sin dirección, nombre ya conocido).
   */
  static async advanceCheckoutStep(bot, flow, profile, tpl, sessionId, prefixText = '') {
    const steps = profile.checkoutSteps || ['delivery', 'address', 'payment', 'customerName', 'confirm'];
    const subtotal = this.calcSubtotal(flow.items);

    for (const step of steps) {
      if (step === 'delivery') {
        const modes = profile.deliveryModes || [];
        if (modes.length === 0) continue;
        if (!flow.deliveryMode) {
          if (modes.length === 1) {
            flow.deliveryMode = modes[0].id;
            if (!modes[0].requiresAddress && modes[0].pickupAddress) {
              flow.address = modes[0].pickupAddress;
            }
            continue;
          }
          flow.step = 'PICK_DELIVERY';
          await CartStateService.save(sessionId, flow);
          return {
            reply: `${prefixText ? `${prefixText}\n\n` : ''}¿Cómo deseas recibir tu pedido en *${bot.name}*?`,
            action: 'ORDER_FLOW_PICK_DELIVERY',
            actionData: { step: 'PICK_DELIVERY' },
            interactiveOptions: this.buildDeliveryOptions(profile, subtotal)
          };
        }
      }

      if (step === 'address') {
        const modeObj = CartStateService.resolveDeliveryMode(profile, flow.deliveryMode);
        if (!modeObj || !modeObj.requiresAddress) continue;
        if (!flow.address) {
          flow.step = 'ASK_ADDRESS';
          await CartStateService.save(sessionId, flow);
          return {
            reply:
              `${prefixText ? `${prefixText}\n\n` : ''}` +
              (profile.messages?.askAddress ||
                '📍 Escribe tu *dirección completa, barrio y ciudad* para el envío:'),
            action: 'ORDER_FLOW_ASK_ADDRESS',
            actionData: { step: 'ASK_ADDRESS' }
          };
        }
      }

      if (step === 'payment') {
        const methods = profile.paymentMethods || [];
        if (methods.length === 0) continue;
        if (!flow.paymentMethod) {
          if (methods.length === 1) {
            flow.paymentMethod = methods[0].id;
            continue;
          }
          flow.step = 'PICK_PAYMENT';
          await CartStateService.save(sessionId, flow);
          return {
            reply: `${prefixText ? `${prefixText}\n\n` : ''}Elige tu *medio de pago*:`,
            action: 'ORDER_FLOW_PICK_PAYMENT',
            actionData: { step: 'PICK_PAYMENT' },
            interactiveOptions: this.buildPaymentButtons(profile)
          };
        }
      }

      if (step === 'notes') {
        if (!flow.notesAsked && !flow.notes) {
          flow.step = 'ASK_NOTES';
          await CartStateService.save(sessionId, flow);
          return {
            reply:
              `${prefixText ? `${prefixText}\n\n` : ''}` +
              (profile.messages?.askNotes ||
                '📝 ¿Deseas agregar alguna *nota o indicación especial* para tu pedido? (Escribe tu nota o toca *Sin notas*)'),
            action: 'ORDER_FLOW_ASK_NOTES',
            actionData: { step: 'ASK_NOTES' },
            interactiveOptions: {
              type: 'buttons',
              buttonLabel: 'Notas',
              items: [{ id: 'ord:notes:skip', title: '⏭️ Sin notas', value: 'Sin notas' }]
            }
          };
        }
      }

      if (step === 'customerName') {
        if (!flow.customerName || flow.customerName === 'Visitante Demo') {
          flow.step = 'ASK_NAME';
          await CartStateService.save(sessionId, flow);
          return {
            reply:
              `${prefixText ? `${prefixText}\n\n` : ''}` +
              (profile.messages?.askName ||
                'Por último, escribe tu *nombre completo* para generar el resumen de tu pedido:'),
            action: 'ORDER_FLOW_ASK_NAME',
            actionData: { step: 'ASK_NAME' }
          };
        }
      }

      if (step === 'confirm') {
        flow.step = 'CONFIRM';
        await CartStateService.save(sessionId, flow);
        return this.buildConfirmResponse(bot, flow, profile, tpl);
      }
    }

    flow.step = 'CONFIRM';
    await CartStateService.save(sessionId, flow);
    return this.buildConfirmResponse(bot, flow, profile, tpl);
  }

  /**
   * Intenta resolver el mensaje dentro del flujo guiado determinístico.
   * Devuelve `{ reply, action, actionData, interactiveOptions }` si aplicó,
   * o `null` si es una pregunta libre que debe atender la IA.
   */
  static async tryHandle({
    message,
    bot,
    botConfig = null,
    session,
    userContact,
    channel,
    sessionId,
    interactiveReplyId = ''
  }) {
    const tpl = botConfig?.template || resolveBotTemplate(bot);
    const profile = this.resolveProfile(bot, botConfig);
    if (!profile.orderFlow.enabled) {
      return null;
    }

    const flow = CartStateService.load(session, userContact);
    const customerPhone =
      session?.leadData?.phone || userContact?.phone || userContact?.rawIdentifier || '';

    const replyId = String(interactiveReplyId || '').trim();
    const rawText = String(message || '').trim();
    const norm = normalizeText(rawText);

    // 1. Comandos globales determinísticos
    const isSimpleGreeting =
      /^((hola|holi|holaa+|buenas|buen dia|buenos dias|buenas tardes|buenas noches|hey|hi|hello|saludos)[\s,!?.¡¿]*){1,3}$/i.test(
        norm
      );

    if (
      replyId === 'ord:menu' ||
      norm === 'menu' ||
      norm === 'menu principal' ||
      (isSimpleGreeting && flow.items.length === 0 && flow.step === 'MENU')
    ) {
      flow.step = 'MENU';
      await CartStateService.save(sessionId, flow);
      return this.buildMenuResponse(bot, flow, profile, tpl);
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
      const products = await CatalogService.searchProductsForBot(bot, '', {
        limit: profile.catalogPicker.maxItems
      });
      const { list: available, isFilteredByFeatured } = this.selectChatProducts(products, profile);
      flow.step = 'MENU';
      await CartStateService.save(sessionId, flow);

      if (available.length === 0) {
        return {
          reply:
            profile.messages?.emptyCatalog ||
            `Todavía no hay ${tpl.itemPlural} publicados en *${bot.name}*.`,
          action: 'ORDER_FLOW_CATALOG',
          actionData: {}
        };
      }

      const listText = available
        .map(
          (p) =>
            `• *${p.name}* — ${p.priceFormatted || CartStateService.formatMoney(p.price, profile)}${
              p.description ? `\n  _${p.description}_` : ''
            }`
        )
        .join('\n');

      const primaryShipping = profile.deliveryModes.find((m) => m.requiresAddress);
      const extras = [
        primaryShipping && primaryShipping.fee > 0
          ? `*Envío:* ${CartStateService.formatMoney(primaryShipping.fee, profile)}${
              primaryShipping.freeMin > 0
                ? ` (gratis desde ${CartStateService.formatMoney(primaryShipping.freeMin, profile)})`
                : ''
            }`
          : null,
        profile.deliveryEta ? `*Entrega:* ${profile.deliveryEta}` : null,
        profile.paymentMethods.length > 0
          ? `*Pagos:* ${profile.paymentMethods.map((m) => m.label).join(', ')}`
          : null
      ]
        .filter(Boolean)
        .join('\n');

      const featuredNote = isFilteredByFeatured
        ? `\n\n_Mostrando nuestros ${available.length} ${tpl.itemPlural} destacados ⭐. Si buscas otro específico, escríbeme su nombre._`
        : '';

      const totalQty = flow.items.reduce((s, i) => s + (Number(i.quantity) || 1), 0);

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
            ...(totalQty > 0
              ? [{ id: 'ord:cart', title: `🛍️ Ver carrito (${totalQty})`.slice(0, 20), value: 'Ver carrito' }]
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
      await CartStateService.save(sessionId, flow);
      return this.buildProductPickerResponse(bot, profile, tpl, 0);
    }

    if (replyId.startsWith('ord:page:')) {
      const page = parseInt(replyId.replace('ord:page:', ''), 10) || 0;
      flow.step = 'PICK_PRODUCT';
      flow.catalogPage = page;
      await CartStateService.save(sessionId, flow);
      return this.buildProductPickerResponse(bot, profile, tpl, page);
    }

    if (
      replyId === 'ord:clear' ||
      replyId === 'cart_clear' ||
      norm === 'vaciar carrito' ||
      norm === 'borrar carrito'
    ) {
      const cleared = await CartStateService.clear(sessionId, flow);
      return this.buildMenuResponse(
        bot,
        cleared,
        profile,
        tpl,
        profile.messages?.cartCleared || '🗑️ Tu carrito quedó vacío. ¿Qué te gustaría hacer ahora?'
      );
    }

    if (replyId === 'ord:cart' || norm === 'ver carrito' || norm === 'ver mi carrito' || norm === 'carrito') {
      if (flow.items.length === 0) {
        flow.step = 'MENU';
        await CartStateService.save(sessionId, flow);
        return {
          reply: `Tu carrito está vacío todavía. ¡Elige un ${tpl.itemLabel} para empezar tu pedido!`,
          action: 'ORDER_FLOW_CART_EMPTY',
          actionData: {},
          interactiveOptions: {
            type: 'buttons',
            items: [
              { id: 'ord:start', title: '🛒 Hacer un pedido', value: 'Quiero hacer un pedido' },
              { id: 'ord:catalog', title: `📋 Ver ${tpl.catalogLabel}`.slice(0, 20), value: `Ver ${tpl.catalogLabel}` }
            ]
          }
        };
      }
      flow.step = 'CART_OPTIONS';
      await CartStateService.save(sessionId, flow);
      return this.buildCartSummaryResponse(bot, flow, profile);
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
              { id: 'ord:catalog', title: `📋 Ver ${tpl.catalogLabel}`.slice(0, 20), value: `Ver ${tpl.catalogLabel}` }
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
      const modeObj = CartStateService.resolveDeliveryMode(profile, order.deliveryMode);
      const payObj = CartStateService.resolvePaymentMethod(profile, order.paymentMethod);
      const statusLabel =
        order.status === 'shipped' && modeObj && !modeObj.requiresAddress
          ? '🏪 Listo para recoger'
          : profile.statusLabels[order.status] || order.status;

      return {
        reply: `📦 *Estado de tu pedido #${order.orderId}*\n\n• *Estado:* ${statusLabel}\n• *Total:* ${CartStateService.formatMoney(
          order.total,
          profile
        )}\n• *Entrega:* ${
          modeObj
            ? modeObj.requiresAddress
              ? `${modeObj.shortLabel} (${order.address || ''})`
              : modeObj.shortLabel
            : order.deliveryMode
        }\n• *Pago:* ${payObj?.label || order.paymentMethod}`,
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

    // 2. Selección directa de producto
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
      const allProducts = await CatalogService.searchProductsForBot(bot, '', {
        limit: profile.catalogPicker.maxItems
      });
      const chosen = skuFromBtn
        ? allProducts.find((p) => String(p.sku).toUpperCase() === skuFromBtn.toUpperCase())
        : allProducts.find((p) => {
            const pNorm = normalizeText(p.name);
            return pNorm.length >= 3 && (norm === pNorm || norm.includes(pNorm));
          });

      if (chosen) {
        const explicitQtyMatch = !skuFromBtn
          ? norm.match(/\b([1-9]\d?)\s+(?:x\s+)?[a-z]/i)
          : null;
        const explicitQty = explicitQtyMatch ? parseInt(explicitQtyMatch[1], 10) : null;

        if (explicitQty && explicitQty > 0 && explicitQty <= profile.maxQuantity) {
          CartStateService.addItem(flow, {
            sku: chosen.sku,
            name: chosen.name,
            unitPrice: Number(chosen.price) || 0,
            quantity: explicitQty
          });
          flow.pendingProduct = null;
          flow.step = 'CART_OPTIONS';
          await CartStateService.save(sessionId, flow);
          return this.buildCartSummaryResponse(
            bot,
            flow,
            profile,
            `✅ Agregado al carrito: *${explicitQty}x ${chosen.name}*.`
          );
        }

        flow.pendingProduct = {
          sku: chosen.sku,
          name: chosen.name,
          unitPrice: Number(chosen.price) || 0,
          description: chosen.description || ''
        };
        flow.step = 'PICK_QTY';
        await CartStateService.save(sessionId, flow);

        const qtyButtons = profile.quantityPresets.map((q) => ({
          id: `ord:qty:${q}`,
          title: `${q} ${q === 1 ? profile.unitLabel : profile.unitPlural}`.slice(0, 20),
          value: `${q} ${q === 1 ? profile.unitLabel : profile.unitPlural}`
        }));

        if (profile.allowCustomQuantity !== false) {
          qtyButtons.push({
            id: 'ord:qty:custom',
            title: '✏️ Otra cantidad',
            description: `Escribe el número de ${profile.unitPlural} (máx. ${profile.maxQuantity})`,
            value: 'Otra cantidad'
          });
        }

        const isList = qtyButtons.length > 3;

        return {
          reply: `Elegiste *${chosen.name}* (${CartStateService.formatMoney(chosen.price, profile)}).${
            chosen.description ? `\n_${chosen.description}_` : ''
          }\n\n¿Cuántas ${profile.unitPlural} deseas agregar? *(Elige una opción o escribe el número)*`,
          action: 'ORDER_FLOW_PICK_QTY',
          actionData: { step: 'PICK_QTY', sku: chosen.sku },
          interactiveOptions: {
            type: isList ? 'list' : 'buttons',
            buttonLabel: 'Elegir cantidad',
            sectionTitle: 'Cantidad',
            items: qtyButtons
          }
        };
      }
      if (rawText.includes('?')) return null;
    }

    // 3. Selección de cantidad (preset o "✏️ Otra cantidad" esperando número)
    if ((flow.step === 'PICK_QTY' || flow.step === 'PICK_QTY_CUSTOM') && flow.pendingProduct) {
      const wantsCustomQty =
        replyId === 'ord:qty:custom' ||
        norm === 'otra cantidad' ||
        norm === 'otra' ||
        norm === 'otro numero' ||
        norm === 'mas cantidad';

      if (wantsCustomQty) {
        flow.step = 'PICK_QTY_CUSTOM';
        await CartStateService.save(sessionId, flow);
        return {
          reply: `Perfecto ✏️ ¿Cuántas *${profile.unitPlural}* de *${flow.pendingProduct.name}* deseas agregar?\n\nEscribe solo el número (ej. 4, 6 o 12; máximo ${profile.maxQuantity}).`,
          action: 'ORDER_FLOW_PICK_QTY_CUSTOM',
          actionData: { step: 'PICK_QTY_CUSTOM', sku: flow.pendingProduct.sku }
        };
      }

      let qty = null;
      if (replyId.startsWith('ord:qty:') && replyId !== 'ord:qty:custom') {
        qty = parseInt(replyId.replace('ord:qty:', ''), 10);
      } else {
        const match =
          norm.match(/^(\d{1,4})\b/) ||
          norm.match(/\b(\d{1,4})\s*(unidad|unidades|und|cajas?|frascos?|paquetes?)?\b/);
        if (match && !rawText.includes('?')) {
          qty = parseInt(match[1], 10);
        }
      }

      if (qty && qty > profile.maxQuantity) {
        return {
          reply: `La cantidad máxima por producto es de *${profile.maxQuantity} ${profile.unitPlural}*. Por favor escribe un número entre 1 y ${profile.maxQuantity}:`,
          action: 'ORDER_FLOW_PICK_QTY_INVALID',
          actionData: { step: flow.step, maxQuantity: profile.maxQuantity }
        };
      }

      if (qty && qty > 0 && qty <= profile.maxQuantity) {
        const prod = flow.pendingProduct;
        CartStateService.addItem(flow, {
          sku: prod.sku,
          name: prod.name,
          unitPrice: prod.unitPrice,
          quantity: qty
        });
        flow.pendingProduct = null;
        flow.step = 'CART_OPTIONS';
        await CartStateService.save(sessionId, flow);
        return this.buildCartSummaryResponse(
          bot,
          flow,
          profile,
          `✅ Agregado al carrito: *${qty}x ${prod.name}*.`
        );
      }

      if (flow.step === 'PICK_QTY_CUSTOM' && !rawText.includes('?')) {
        return {
          reply: `Por favor escribe solo el número de *${profile.unitPlural}* que deseas de *${flow.pendingProduct.name}* (ej. 5):`,
          action: 'ORDER_FLOW_PICK_QTY_CUSTOM',
          actionData: { step: 'PICK_QTY_CUSTOM', sku: flow.pendingProduct.sku }
        };
      }
      if (rawText.includes('?')) return null;
    }

    // 4. Finalizar pedido -> motor declarativo de pasos (`checkoutSteps`)
    if (
      replyId === 'ord:checkout' ||
      (flow.step === 'CART_OPTIONS' && (norm.includes('finalizar') || norm.includes('pagar') || norm === 'listo'))
    ) {
      if (flow.items.length === 0) {
        flow.step = 'PICK_PRODUCT';
        await CartStateService.save(sessionId, flow);
        return this.buildProductPickerResponse(
          bot,
          profile,
          tpl,
          0,
          'Primero elige al menos un producto para tu pedido:'
        );
      }

      const hours = CartStateService.checkBusinessHours(bot.commerceConfig || {});
      if (!hours.isOpen) {
        return {
          reply:
            profile.messages?.closed ||
            `⏰ En este momento *${bot.name}* está cerrado para recibir pedidos.\n\n${hours.reason}\n\nGuardamos tu carrito para cuando volvamos a abrir.`,
          action: 'OUTSIDE_BUSINESS_HOURS',
          actionData: { scheduleLabel: hours.scheduleLabel }
        };
      }

      return this.advanceCheckoutStep(bot, flow, profile, tpl, sessionId, '¡Genial! Vamos a confirmar tu pedido.');
    }

    // 5. Elegir modalidad de entrega (declarativo desde `profile.deliveryModes`)
    if (
      replyId.startsWith('ord:delivery:') ||
      replyId.startsWith('del_') ||
      flow.step === 'PICK_DELIVERY'
    ) {
      const candidate = replyId.startsWith('ord:delivery:')
        ? replyId.replace('ord:delivery:', '')
        : replyId.startsWith('del_')
        ? replyId.replace('del_', '')
        : norm;

      const matchedMode = CartStateService.resolveDeliveryMode(profile, candidate);
      if (matchedMode && flow.items.length > 0) {
        flow.deliveryMode = matchedMode.id;
        if (!matchedMode.requiresAddress) {
          flow.address = matchedMode.pickupAddress || matchedMode.shortLabel;
        }
        const prefix = !matchedMode.requiresAddress
          ? `Perfecto, queda para *${matchedMode.shortLabel}* (${CartStateService.formatMoney(matchedMode.fee, profile)} envío).`
          : `Perfecto, seleccionado *${matchedMode.shortLabel}*.`;
        return this.advanceCheckoutStep(bot, flow, profile, tpl, sessionId, prefix);
      }
    }

    // 6. Capturar dirección
    if (flow.step === 'ASK_ADDRESS') {
      if (rawText.includes('?')) return null;
      if (rawText.length >= 5) {
        flow.address = rawText;
        return this.advanceCheckoutStep(bot, flow, profile, tpl, sessionId, `Dirección registrada: *${rawText}*.`);
      }
    }

    // 7. Elegir medio de pago (declarativo desde `profile.paymentMethods`)
    if (
      replyId.startsWith('ord:pay:') ||
      replyId.startsWith('pay_') ||
      flow.step === 'PICK_PAYMENT'
    ) {
      const rawPayCandidate = replyId.startsWith('ord:pay:')
        ? replyId.replace('ord:pay:', '')
        : replyId === 'pay_contraentrega'
        ? 'contra_entrega'
        : replyId.startsWith('pay_')
        ? replyId.replace('pay_', '')
        : norm;

      const matchedPay = CartStateService.resolvePaymentMethod(profile, rawPayCandidate);
      if (matchedPay && flow.items.length > 0) {
        flow.paymentMethod = matchedPay.id;
        return this.advanceCheckoutStep(bot, flow, profile, tpl, sessionId);
      }
    }

    // 8. Capturar notas opcionales del pedido (si `notes` está en `checkoutSteps`)
    if (flow.step === 'ASK_NOTES') {
      if (rawText.includes('?')) return null;
      flow.notesAsked = true;
      if (replyId !== 'ord:notes:skip' && norm !== 'sin notas' && norm !== 'ninguna' && norm !== 'no') {
        flow.notes = rawText;
      }
      return this.advanceCheckoutStep(bot, flow, profile, tpl, sessionId);
    }

    // 9. Capturar nombre del cliente
    if (flow.step === 'ASK_NAME') {
      if (rawText.includes('?')) return null;
      if (rawText.length >= 2) {
        flow.customerName = rawText;
        return this.advanceCheckoutStep(bot, flow, profile, tpl, sessionId);
      }
    }

    // 10. Confirmación final -> crear pedido en DynamoDB + limpiar carrito unificado
    if (
      flow.step === 'CONFIRM' &&
      (replyId === 'ord:confirm' ||
        replyId === 'order_confirm' ||
        /^(si|sí|confirmo|confirmar|confirmar pedido|dale|listo|ok|perfecto)[!.,\s]*$/i.test(norm))
    ) {
      if (flow.items.length === 0) return null;

      const defaultDelivery = profile.deliveryModes[0]?.id || 'domicilio';
      const defaultPayment = profile.paymentMethods[0]?.id || 'contra_entrega';

      try {
        const order = await CatalogService.createOrderWithStockDeduction(bot, {
          items: flow.items.map((i) => ({
            sku: i.sku,
            name: i.name,
            quantity: i.quantity,
            unitPrice: i.unitPrice,
            ...(i.notes ? { notes: i.notes } : {})
          })),
          customerName: flow.customerName || 'Cliente WhatsApp',
          customerPhone,
          deliveryMode: flow.deliveryMode || defaultDelivery,
          address: flow.address || '',
          paymentMethod: flow.paymentMethod || defaultPayment,
          notes: flow.notes || '',
          channel,
          sessionId
        });

        await CartStateService.completeOrder(sessionId, flow, order.orderId);

        // Integración agnóstica opcional con PaymentService si el bot tiene pasarela habilitada
        let paymentIntent = null;
        const payObj = CartStateService.resolvePaymentMethod(profile, order.paymentMethod);
        const paymentProvider =
          payObj?.provider ||
          (bot.paymentConfig?.enabled && ['wompi', 'bold'].includes(order.paymentMethod)
            ? order.paymentMethod
            : bot.paymentConfig?.enabled && payObj?.online
            ? bot.paymentConfig.provider
            : null);

        if (bot.paymentConfig?.enabled && paymentProvider && Number(order.total) > 0) {
          try {
            const PaymentService = require('./PaymentService');
            const { registerBotPaymentListeners } = require('./orchestrator/paymentListeners');
            registerBotPaymentListeners();
            paymentIntent = await PaymentService.createPaymentIntent({
              tenantId: bot.clientId || bot.botId,
              botId: bot.botId,
              provider: paymentProvider,
              paymentConfig: bot.paymentConfig,
              referenceType: 'bot_order',
              referenceId: order.orderId,
              amount: order.total,
              currency: profile.currency || 'COP',
              title: `Pedido #${order.orderId} - ${bot.name}`,
              description: order.items.map((i) => `${i.quantity}x ${i.name}`).join(', '),
              customer: {
                name: order.customerName,
                phone: customerPhone
              }
            });
          } catch (payErr) {
            console.warn('[OrderFlowService] Advertencia generando link de pago:', payErr.message);
          }
        }

        const itemsLines = order.items
          .map(
            (i) =>
              `• ${i.quantity}x *${i.name}* — ${CartStateService.formatMoney(i.lineTotal, profile)}${
                i.notes ? ` _(${i.notes})_` : ''
              }`
          )
          .join('\n');
        const deliveryLine =
          order.deliveryFee > 0 ? CartStateService.formatMoney(order.deliveryFee, profile) : 'GRATIS';
        const etaLine = profile.deliveryEta ? `\n• *Entrega estimada:* ${profile.deliveryEta}` : '';
        const modeObj = CartStateService.resolveDeliveryMode(profile, order.deliveryMode);
        const closingLine = profile.messages?.confirmClosing || tpl.confirmClosing;
        const paymentLinkLine = paymentIntent?.paymentUrl
          ? `\n\n💳 *Paga en línea de forma segura aquí:*\n👉 ${paymentIntent.paymentUrl}`
          : paymentIntent?.instructions
          ? `\n\n💳 *Instrucciones de pago (Ref. ${paymentIntent.paymentId}):*\n${paymentIntent.instructions}`
          : '';

        return {
          reply: `✅ *¡Pedido confirmado en ${bot.name}!*\n\n• *Orden:* #${order.orderId}\n${itemsLines}\n• *Subtotal:* ${CartStateService.formatMoney(
            order.subtotal,
            profile
          )}\n• *Envío:* ${deliveryLine}\n• *Total:* *${CartStateService.formatMoney(
            order.total,
            profile
          )}*\n• *Entrega:* ${
            modeObj
              ? modeObj.requiresAddress
                ? `${modeObj.shortLabel} (${order.address || ''})`
                : modeObj.shortLabel
              : order.deliveryMode
          }\n• *Pago:* ${payObj?.label || order.paymentMethod}${etaLine}${paymentLinkLine}\n\n${closingLine}`,
          action: 'ORDER_CREATED',
          actionData: { order, ...(paymentIntent ? { paymentIntent } : {}) },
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
