// src/services/orchestrator/handlers/catalogHandler.js
/**
 * Módulo Modular de Catálogo, Stock y Pedidos asistido por IA.
 * Comparte exactamente el mismo estado de carrito (`CartStateService`) y el mismo perfil
 * declarativo (`botConfig.commerceProfile`) que `OrderFlowService`, y consume el módulo IA
 * centralizado vía `AgentAIClient`.
 */
const CatalogService = require('../../CatalogService');
const AgentAIClient = require('../AgentAIClient');
const CartStateService = require('../CartStateService');
const { compressHistory, compressProductsTable, compactJson } = require('../../../utils/promptCompressor');

async function handleCatalog({
  botConfig,
  message,
  history = [],
  intent,
  entities = {},
  session,
  userContact,
  channel,
  sessionId
}) {
  const { bot, template, commerceProfile: profile } = botConfig;
  const opCfg = AgentAIClient.getOperationConfig(botConfig, 'catalog');
  const hoursStatus = CartStateService.checkBusinessHours(bot.commerceConfig || {});

  // Cargar carrito unificado (compartido con OrderFlowService)
  const cartState = CartStateService.load(session, userContact);

  const customerName =
    entities.customerName ||
    cartState.customerName ||
    session?.leadData?.name ||
    userContact?.name ||
    '';
  const customerPhone =
    entities.customerPhone ||
    session?.leadData?.phone ||
    userContact?.phone ||
    '';

  // 0. Vaciar carrito si el cliente lo solicita explícitamente
  const cleanLower = String(message || '').toLowerCase();
  if (
    entities.cartAction === 'clear' ||
    cleanLower.includes('vaciar carrito') ||
    cleanLower.includes('borrar carrito')
  ) {
    await CartStateService.clear(sessionId, cartState);
    return {
      reply:
        profile.messages?.cartCleared ||
        `🗑️ Tu carrito en *${bot.name}* quedó vacío. Cuando quieras armar un nuevo pedido, dime qué deseas ver del ${template?.catalogLabel || 'catálogo'}.`,
      action: 'CART_CLEARED',
      actionData: {},
      interactiveOptions: null
    };
  }

  // 1. Actualizar carrito unificado con cualquier ítem o dato nuevo detectado por la IA
  const resolvedDelivery = entities.deliveryMode
    ? CartStateService.resolveDeliveryMode(profile, entities.deliveryMode)
    : null;
  const resolvedPayment = entities.paymentMethod
    ? CartStateService.resolvePaymentMethod(profile, entities.paymentMethod)
    : null;

  if (resolvedDelivery) cartState.deliveryMode = resolvedDelivery.id;
  if (entities.address) cartState.address = entities.address;
  if (resolvedPayment) cartState.paymentMethod = resolvedPayment.id;
  if (customerName) cartState.customerName = customerName;
  if (entities.orderNotes) {
    cartState.notes = [cartState.notes, entities.orderNotes].filter(Boolean).join(' | ');
  }

  const incomingItems = [];
  if (Array.isArray(entities.items) && entities.items.length > 0) {
    for (const it of entities.items) {
      if (it && (it.sku || it.productName)) {
        incomingItems.push({
          sku: it.sku || null,
          name: it.productName || it.sku,
          quantity: Math.max(1, Number(it.quantity) || 1),
          notes: it.notes || ''
        });
      }
    }
  } else if (intent === 'ORDER' && (entities.sku || entities.productName)) {
    incomingItems.push({
      sku: entities.sku || null,
      name: entities.productName || entities.sku,
      quantity: Math.max(1, Number(entities.quantity) || 1),
      notes: entities.orderNotes || ''
    });
  }

  let cartUpdated = false;
  if (incomingItems.length > 0 && entities.cartAction !== 'confirm') {
    for (const reqItem of incomingItems) {
      try {
        const matches = await CatalogService.searchProductsForBot(
          bot,
          reqItem.sku || reqItem.name || '',
          { limit: 1 }
        );
        const matched = matches[0];
        if (matched && (profile.skipStockDeduction || matched.available || (Number(matched.stock) || 0) > 0)) {
          CartStateService.addItem(cartState, {
            sku: matched.sku,
            name: matched.name,
            unitPrice: Number(matched.price) || 0,
            quantity: reqItem.quantity,
            notes: reqItem.notes || ''
          });
          cartState.step = 'CART_OPTIONS';
          cartUpdated = true;
        }
      } catch (resolveErr) {
        console.warn('[CatalogHandler] No se pudo resolver ítem para carrito:', resolveErr.message);
      }
    }
  }

  if (
    sessionId &&
    (cartUpdated ||
      resolvedDelivery ||
      entities.address ||
      resolvedPayment ||
      entities.orderNotes ||
      entities.customerName)
  ) {
    await CartStateService.save(sessionId, cartState);
  }

  // 2. Confirmación directa de pedido con validación declarativa de entrega y horario
  if (intent === 'ORDER' && entities.confirmAction && cartState.items.length > 0) {
    if (!hoursStatus.isOpen) {
      return {
        reply:
          profile.messages?.closed ||
          `⏰ En este momento *${bot.name}* está cerrado para recibir pedidos.\n\n${hoursStatus.reason}\n\nGuardamos tu carrito para que puedas confirmarlo apenas abramos.`,
        action: 'OUTSIDE_BUSINESS_HOURS',
        actionData: { scheduleLabel: hoursStatus.scheduleLabel },
        interactiveOptions: null
      };
    }

    const activeDeliveryObj =
      CartStateService.resolveDeliveryMode(profile, cartState.deliveryMode) ||
      profile.deliveryModes[0] ||
      null;

    if (activeDeliveryObj?.requiresAddress && !cartState.address) {
      return {
        reply:
          profile.messages?.askAddress ||
          `¡Casi listo! Para confirmar tu pedido (${activeDeliveryObj.shortLabel}) en *${bot.name}*, indícame por favor tu *dirección completa y barrio* 📍.`,
        action: 'NEED_ADDRESS',
        actionData: { cartState },
        interactiveOptions: null
      };
    }

    const defaultPaymentId = profile.paymentMethods[0]?.id || 'contra_entrega';

    try {
      const order = await CatalogService.createOrderWithStockDeduction(bot, {
        items: cartState.items,
        customerName: cartState.customerName || 'Cliente WhatsApp',
        customerPhone,
        deliveryMode: activeDeliveryObj?.id || 'domicilio',
        address: cartState.address || activeDeliveryObj?.pickupAddress || '',
        paymentMethod: cartState.paymentMethod || defaultPaymentId,
        notes: cartState.notes || message,
        channel,
        sessionId
      });

      await CartStateService.completeOrder(sessionId, cartState, order.orderId);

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
      const etaLine = profile.deliveryEta ? `\n• *Tiempo estimado:* ${profile.deliveryEta}` : '';
      const payObj = CartStateService.resolvePaymentMethod(profile, order.paymentMethod);
      const closingLine = profile.messages?.confirmClosing || template?.confirmClosing || '';

      return {
        reply: `✅ *¡Pedido registrado en ${bot.name}!*\n\n• *Pedido:* #${order.orderId}\n${itemsLines}\n• *Subtotal:* ${CartStateService.formatMoney(
          order.subtotal,
          profile
        )}\n• *Envío:* ${deliveryLine}\n• *Total:* *${CartStateService.formatMoney(
          order.total,
          profile
        )}*\n• *Entrega:* ${activeDeliveryObj?.shortLabel || order.deliveryMode}${
          order.address ? ` (${order.address})` : ''
        }\n• *Pago:* ${payObj?.label || order.paymentMethod}${etaLine}\n\n${closingLine}`,
        action: 'ORDER_CREATED',
        actionData: { order },
        interactiveOptions: null
      };
    } catch (orderErr) {
      if (orderErr.code === 'INSUFFICIENT_STOCK') {
        return {
          reply: `⚠️ ${orderErr.message} ¿Deseas ajustar la cantidad o ver otro producto disponible?`,
          action: 'INSUFFICIENT_STOCK',
          actionData: { error: orderErr.message },
          interactiveOptions: null
        };
      }
      console.warn('[CatalogHandler] No se pudo crear pedido directo:', orderErr.message);
    }
  }

  // 3. Búsqueda determinista unificada vía adaptador (BotRecords o BD externa)
  const searchTerm = entities.query || entities.productName || entities.sku || message;
  const source = CatalogService.getCatalogSource(bot);
  let products = [];
  try {
    products = await CatalogService.searchProductsForBot(bot, searchTerm, {
      vehicle: entities.vehicle || '',
      partType: entities.partType || '',
      limit: profile.isRestaurantMode ? 8 : 5
    });
    if (products.length === 0 && source.originDataType !== 'external_db') {
      products = await CatalogService.searchProductsForBot(bot, '', {
        limit: profile.isRestaurantMode ? 10 : 6
      });
    }
  } catch (prodErr) {
    console.warn('[CatalogHandler] Error buscando productos:', prodErr.message);
  }

  const catalogText =
    products.length > 0
      ? compressProductsTable(products, profile.isRestaurantMode ? 10 : 6)
      : source.originDataType === 'external_db'
      ? 'No se encontraron coincidencias exactas en inventario externo para los términos actuales. NO inventes referencias ni precios: solicita amablemente confirmar el modelo exacto, año/cilindraje o código del producto para verificarlo.'
      : 'No hay productos registrados todavía en el catálogo de este bot.';

  const cartSubtotal = CartStateService.calcSubtotal(cartState.items);
  const cartSummaryText =
    cartState.items.length > 0
      ? `Carrito actual del cliente:\n${cartState.items
          .map(
            (i) =>
              `- ${i.quantity}x ${i.name} (${CartStateService.formatMoney(
                (Number(i.unitPrice) || 0) * i.quantity,
                profile
              )})${i.notes ? ` [Nota: ${i.notes}]` : ''}`
          )
          .join('\n')}\nSubtotal carrito: ${CartStateService.formatMoney(cartSubtotal, profile)} | Entrega: ${
          cartState.deliveryMode || 'Por definir'
        } | Dirección: ${cartState.address || 'Por definir'} | Pago: ${
          cartState.paymentMethod || 'Por definir'
        }`
      : 'Carrito actual: vacío.';

  const deliveryModesText = profile.deliveryModes
    .map((m) => `${m.shortLabel}${m.fee > 0 ? ` (${CartStateService.formatMoney(m.fee, profile)})` : ''}`)
    .join(', ');
  const paymentMethodsText = profile.paymentMethods
    .map((m) => `${m.label}${m.instructions ? ` (${m.instructions})` : ''}`)
    .join(', ');

  const paymentInfo = [
    deliveryModesText ? `Entregas: ${deliveryModesText}` : null,
    paymentMethodsText ? `Medios de pago: ${paymentMethodsText}` : null,
    profile.freeDeliveryMin > 0
      ? `Envío GRATIS desde ${CartStateService.formatMoney(profile.freeDeliveryMin, profile)}`
      : null,
    profile.deliveryEta ? `Tiempo estimado: ${profile.deliveryEta}` : null,
    !hoursStatus.isOpen
      ? `ESTADO ACTUAL: CERRADO (${hoursStatus.reason})`
      : hoursStatus.scheduleLabel
      ? `Horario: ${hoursStatus.scheduleLabel}`
      : null
  ]
    .filter(Boolean)
    .join(' | ');

  const styleDirectives = AgentAIClient.buildStyleDirectives(botConfig);

  const prompt = `Eres el asesor de pedidos oficial de "${bot.name}"${profile.isRestaurantMode ? ' (Restaurante / Comidas)' : ''}.
Canal: ${channel}.
Moneda: ${profile.currency}.
${paymentInfo ? `Condiciones comerciales: ${paymentInfo}` : ''}${styleDirectives}

=== ${profile.isRestaurantMode ? 'MENÚ DISPONIBLE' : 'INVENTARIO REAL'} (USA EXCLUSIVAMENTE ESTOS PRODUCTOS Y PRECIOS) ===
${catalogText}

=== ESTADO DEL CARRITO EN ESTA SESIÓN ===
${cartSummaryText}

Entidades detectadas: ${compactJson(entities)}
Cliente: ${customerName || 'Aún no indicado'} | Teléfono: ${customerPhone || 'Aún no indicado'}

Historial reciente:
${compressHistory(history, { maxMessages: opCfg.historyWindow || 5, maxCharsPerMsg: 220 })}

Último mensaje del cliente: "${message}"

Instrucciones obligatorias:
1. Usa EXCLUSIVAMENTE los productos y precios mostrados arriba. NUNCA inventes productos ni precios.
2. ${profile.isRestaurantMode ? 'Acepta múltiples productos en el mismo pedido y notas de preparación (ej: sin cebolla, mitad y mitad). Si estamos CERRADOS, indícalo amablemente con el horario.' : 'Si un producto tiene stock 0 y el comercio controla stock, indica claramente que está agotado o bajo pedido.'}
3. Si el carrito ya tiene productos, muéstrale un resumen breve con subtotal y guíalo al siguiente dato faltante según las condiciones comerciales configuradas, y pídele confirmar el pedido.
4. Usa *asterisco simple* para negritas en WhatsApp, nunca **doble**. Sé claro, cordial y directo.`;

  // Opciones interactivas declarativas basadas en `profile.deliveryModes` y `profile.paymentMethods`
  const availableProducts = products.filter(
    (p) => profile.skipStockDeduction || (Number(p.stock) || 0) > 0 || p.available
  );
  let interactiveOptions = null;

  const selectedDeliveryObj = CartStateService.resolveDeliveryMode(profile, cartState.deliveryMode);
  const needsDeliveryChoice = profile.deliveryModes.length > 1 && !selectedDeliveryObj;
  const needsAddress = Boolean(selectedDeliveryObj?.requiresAddress) && !cartState.address;
  const needsPaymentChoice = profile.paymentMethods.length > 0 && !cartState.paymentMethod;

  if (cartState.items.length > 0 && needsDeliveryChoice) {
    interactiveOptions = {
      type: profile.deliveryModes.length <= 2 ? 'buttons' : 'list',
      buttonLabel: 'Modalidad de entrega',
      sectionTitle: 'Entrega',
      items: [
        ...profile.deliveryModes.slice(0, 2).map((m) => ({
          id: `ord:delivery:${m.id}`,
          title: m.label.slice(0, 20),
          value: `Prefiero ${m.shortLabel}`
        })),
        { id: 'ord:add_more', title: '➕ Agregar otro', value: 'Quiero agregar otro producto' }
      ]
    };
  } else if (cartState.items.length > 0 && !needsAddress && needsPaymentChoice) {
    interactiveOptions = {
      type: profile.paymentMethods.length <= 3 ? 'buttons' : 'list',
      buttonLabel: 'Medio de pago',
      sectionTitle: 'Medios de pago',
      items: profile.paymentMethods.slice(0, 10).map((m) => ({
        id: `ord:pay:${m.id}`,
        title: m.label.slice(0, profile.paymentMethods.length <= 3 ? 20 : 24),
        value: `Pago con ${m.label}`
      }))
    };
  } else if (cartState.items.length > 0 && !needsDeliveryChoice && !needsAddress && !needsPaymentChoice) {
    interactiveOptions = {
      type: 'buttons',
      buttonLabel: 'Confirmar pedido',
      items: [
        { id: 'ord:confirm', title: '✅ Confirmar pedido', value: 'Confirmar pedido' },
        { id: 'ord:add_more', title: '➕ Agregar otro', value: 'Quiero agregar otro producto' },
        { id: 'ord:clear', title: '🗑️ Vaciar carrito', value: 'Vaciar carrito' }
      ]
    };
  } else if (availableProducts.length > 0) {
    interactiveOptions = {
      type: availableProducts.length <= 3 ? 'buttons' : 'list',
      buttonLabel: profile.isRestaurantMode ? 'Elegir del menú' : 'Elegir producto',
      sectionTitle: profile.isRestaurantMode ? 'Menú disponible' : 'Productos disponibles',
      items: availableProducts.slice(0, 10).map((p) => ({
        id: `ord:prod:${p.sku}`,
        title: String(p.name || p.sku).slice(0, 24),
        description: profile.isRestaurantMode
          ? `${p.priceFormatted || CartStateService.formatMoney(p.price, profile)}${p.description ? ` · ${p.description.slice(0, 42)}` : ''}`
          : `${p.priceFormatted || CartStateService.formatMoney(p.price, profile)}${p.brand ? ` · ${p.brand}` : ''} · Stock: ${p.stock}`,
        value: `Quiero agregar 1 ${p.name} (Código ${p.sku})`
      }))
    };
  }

  try {
    const reply = await AgentAIClient.generateText({
      botConfig,
      operation: 'catalog',
      prompt,
      userId: session?.metadata?.userId || userContact?.userId || 'system',
      resourceType: 'bot'
    });
    return {
      reply,
      action: 'CATALOG_RESPONSE',
      actionData: { productsCount: products.length },
      interactiveOptions
    };
  } catch (err) {
    return {
      reply: `Con gusto te ayudo con los productos de *${bot.name}*. ¿Qué producto y cantidad estás buscando?`,
      action: 'CATALOG_RESPONSE',
      actionData: { productsCount: 0 },
      interactiveOptions
    };
  }
}

module.exports = { handleCatalog };
