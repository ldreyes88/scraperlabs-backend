// src/services/orchestrator/handlers/catalogHandler.js
/**
 * Módulo Modular de Catálogo, Stock y Pedidos asistido por IA
 * (Tiendas, E-commerce, Distribuidores y Restaurantes).
 * Reutiliza `OrderFlowService.checkBusinessHours` y `CatalogService` sin duplicar lógica.
 */
const CatalogService = require('../../CatalogService');
const OrderFlowService = require('../../OrderFlowService');
const AIService = require('../../AIService');
const ChatSessionRepository = require('../../../repositories/ChatSessionRepository');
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
  const { bot, template } = botConfig;
  const commerceCfg = bot.commerceConfig || {};
  const isRestaurantMode = Boolean(commerceCfg.restaurantMode) || template?.id === 'restaurant';
  const skipStock = Boolean(template?.skipStockDeduction) || isRestaurantMode;
  const hoursStatus = OrderFlowService.checkBusinessHours(commerceCfg);

  const existingOrder = session?.metadata?.pendingOrder || {
    items: [],
    deliveryMode: null,
    address: '',
    paymentMethod: '',
    customerName: '',
    notes: ''
  };

  const customerName =
    entities.customerName ||
    existingOrder.customerName ||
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
    if (sessionId) {
      ChatSessionRepository.updateMetadata(sessionId, { pendingOrder: null }).catch(() => {});
    }
    return {
      reply: `🗑️ Tu carrito en *${bot.name}* quedó vacío. Cuando quieras armar un nuevo pedido, dime qué deseas ver del ${template?.catalogLabel || (isRestaurantMode ? 'menú' : 'catálogo')}.`,
      action: 'CART_CLEARED',
      actionData: {},
      interactiveOptions: null
    };
  }

  // 1. Actualizar borrador del carrito multi-producto
  const draftOrder = {
    items: Array.isArray(existingOrder.items) ? [...existingOrder.items] : [],
    deliveryMode: entities.deliveryMode || existingOrder.deliveryMode || null,
    address: entities.address || existingOrder.address || '',
    paymentMethod: entities.paymentMethod || existingOrder.paymentMethod || '',
    customerName: customerName || existingOrder.customerName || '',
    notes: entities.orderNotes
      ? [existingOrder.notes, entities.orderNotes].filter(Boolean).join(' | ')
      : existingOrder.notes || ''
  };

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
        if (matched && (skipStock || matched.available || (Number(matched.stock) || 0) > 0)) {
          const idx = draftOrder.items.findIndex(
            (i) => i.sku === matched.sku && (i.notes || '') === (reqItem.notes || '')
          );
          if (idx >= 0) {
            draftOrder.items[idx].quantity += reqItem.quantity;
          } else {
            draftOrder.items.push({
              sku: matched.sku,
              name: matched.name,
              unitPrice: Number(matched.price) || 0,
              quantity: reqItem.quantity,
              ...(reqItem.notes ? { notes: reqItem.notes } : {})
            });
          }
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
      entities.deliveryMode ||
      entities.address ||
      entities.paymentMethod ||
      entities.orderNotes ||
      entities.customerName)
  ) {
    ChatSessionRepository.updateMetadata(sessionId, { pendingOrder: draftOrder }).catch(() => {});
  }

  // 2. Confirmación directa de pedido con validación de horario y dirección
  if (intent === 'ORDER' && entities.confirmAction && draftOrder.items.length > 0) {
    if (!hoursStatus.isOpen) {
      return {
        reply: `⏰ En este momento *${bot.name}* está cerrado para recibir pedidos.\n\n${hoursStatus.reason}\n\nGuardamos tu carrito para que puedas confirmarlo apenas abramos.`,
        action: 'OUTSIDE_BUSINESS_HOURS',
        actionData: { scheduleLabel: hoursStatus.scheduleLabel },
        interactiveOptions: null
      };
    }

    const finalDeliveryMode = draftOrder.deliveryMode || 'domicilio';
    if (finalDeliveryMode === 'domicilio' && !draftOrder.address) {
      return {
        reply: `¡Casi listo! Para confirmar tu pedido a *domicilio* en *${bot.name}*, indícame por favor tu *dirección completa y barrio* 📍.`,
        action: 'NEED_ADDRESS',
        actionData: { pendingOrder: draftOrder },
        interactiveOptions: null
      };
    }

    try {
      const order = await CatalogService.createOrderWithStockDeduction(bot, {
        items: draftOrder.items,
        customerName: draftOrder.customerName || 'Cliente WhatsApp',
        customerPhone,
        deliveryMode: finalDeliveryMode,
        address: draftOrder.address || '',
        paymentMethod: draftOrder.paymentMethod || 'contra_entrega',
        notes: draftOrder.notes || message,
        channel,
        sessionId
      });

      if (sessionId) {
        ChatSessionRepository.updateMetadata(sessionId, { pendingOrder: null }).catch(() => {});
      }

      const itemsLines = order.items
        .map(
          (i) =>
            `• ${i.quantity}x *${i.name}* — $${i.lineTotal.toLocaleString('es-CO')}${
              i.notes ? ` _(${i.notes})_` : ''
            }`
        )
        .join('\n');
      const deliveryLine = order.deliveryFee > 0 ? `$${order.deliveryFee.toLocaleString('es-CO')}` : 'GRATIS';
      const etaLine = commerceCfg.deliveryEta ? `\n• *Tiempo estimado:* ${commerceCfg.deliveryEta}` : '';
      const closingLine =
        template?.confirmClosing ||
        (isRestaurantMode
          ? 'Tu pedido ya pasó a cocina/despacho 🍕🔥. ¡Gracias por tu compra!'
          : 'Nuestro equipo ya recibió tu pedido y coordinará tu entrega.');

      return {
        reply: `✅ *¡Pedido registrado en ${bot.name}!*\n\n• *Pedido:* #${order.orderId}\n${itemsLines}\n• *Subtotal:* $${order.subtotal.toLocaleString('es-CO')}\n• *Domicilio:* ${deliveryLine}\n• *Total:* *$${order.total.toLocaleString('es-CO')}*\n• *Entrega:* ${order.deliveryMode}${order.address ? ` (${order.address})` : ''}\n• *Pago:* ${order.paymentMethod}${etaLine}\n\n${closingLine}`,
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
      limit: isRestaurantMode ? 8 : 5
    });
    if (products.length === 0 && source.originDataType !== 'external_db') {
      products = await CatalogService.searchProductsForBot(bot, '', { limit: isRestaurantMode ? 10 : 6 });
    }
  } catch (prodErr) {
    console.warn('[CatalogHandler] Error buscando productos:', prodErr.message);
  }

  const catalogText =
    products.length > 0
      ? compressProductsTable(products, isRestaurantMode ? 10 : 6)
      : source.originDataType === 'external_db'
      ? 'No se encontraron coincidencias exactas en inventario externo para los términos actuales. NO inventes referencias ni precios: solicita amablemente confirmar el modelo exacto, año/cilindraje o código del producto para verificarlo.'
      : 'No hay productos registrados todavía en el catálogo de este bot.';

  const cartSubtotal = draftOrder.items.reduce(
    (sum, i) => sum + (Number(i.unitPrice) || 0) * (Number(i.quantity) || 1),
    0
  );
  const freeMin = Number(commerceCfg.freeDeliveryMin) || 0;
  const cartSummaryText =
    draftOrder.items.length > 0
      ? `Carrito actual del cliente:\n${draftOrder.items
          .map(
            (i) =>
              `- ${i.quantity}x ${i.name} ($${((Number(i.unitPrice) || 0) * i.quantity).toLocaleString('es-CO')})${
                i.notes ? ` [Nota: ${i.notes}]` : ''
              }`
          )
          .join('\n')}\nSubtotal carrito: $${cartSubtotal.toLocaleString('es-CO')} | Entrega: ${
          draftOrder.deliveryMode || 'Por definir'
        } | Dirección: ${draftOrder.address || 'Por definir'} | Pago: ${
          draftOrder.paymentMethod || 'Por definir'
        }`
      : 'Carrito actual: vacío.';

  const paymentInfo = [
    commerceCfg.nequiNumber ? `Nequi oficial: ${commerceCfg.nequiNumber}` : null,
    commerceCfg.pickupAddress ? `Retiro en local: ${commerceCfg.pickupAddress}` : null,
    commerceCfg.deliveryFee > 0 ? `Costo domicilio: $${Number(commerceCfg.deliveryFee).toLocaleString('es-CO')}` : null,
    freeMin > 0 ? `Domicilio GRATIS desde $${freeMin.toLocaleString('es-CO')}` : null,
    commerceCfg.deliveryEta ? `Tiempo estimado: ${commerceCfg.deliveryEta}` : null,
    !hoursStatus.isOpen
      ? `ESTADO ACTUAL: CERRADO (${hoursStatus.reason})`
      : hoursStatus.scheduleLabel
      ? `Horario: ${hoursStatus.scheduleLabel}`
      : null
  ]
    .filter(Boolean)
    .join(' | ');

  const prompt = `Eres el asesor de pedidos oficial de "${bot.name}"${isRestaurantMode ? ' (Restaurante / Comidas)' : ''}.
Canal: ${channel}.
${paymentInfo ? `Condiciones comerciales: ${paymentInfo}` : ''}

=== ${isRestaurantMode ? 'MENÚ DISPONIBLE' : 'INVENTARIO REAL'} (USA EXCLUSIVAMENTE ESTOS PRODUCTOS Y PRECIOS) ===
${catalogText}

=== ESTADO DEL CARRITO EN ESTA SESIÓN ===
${cartSummaryText}

Entidades detectadas: ${compactJson(entities)}
Cliente: ${customerName || 'Aún no indicado'} | Teléfono: ${customerPhone || 'Aún no indicado'}

Historial reciente:
${compressHistory(history, { maxMessages: 5, maxCharsPerMsg: 220 })}

Último mensaje del cliente: "${message}"

Instrucciones obligatorias:
1. Usa EXCLUSIVAMENTE los productos y precios mostrados arriba. NUNCA inventes productos ni precios.
2. ${isRestaurantMode ? 'Acepta múltiples productos en el mismo pedido y notas de preparación (ej: sin cebolla, mitad y mitad). Si estamos CERRADOS, indícalo amablemente con el horario.' : 'Si un producto tiene stock 0, indica claramente que está agotado o bajo pedido.'}
3. Si el carrito ya tiene productos, muéstrale un resumen breve con subtotal y guíalo al siguiente dato faltante: modalidad (*domicilio* o *retiro en local*), *dirección* (si es domicilio), *medio de pago* (*contra entrega* o *Nequi*${commerceCfg.nequiNumber ? ` al ${commerceCfg.nequiNumber}` : ''}), y pídele confirmar el pedido.
4. Usa *asterisco simple* para negritas en WhatsApp, nunca **doble**. Sé claro, cordial y directo.`;

  const availableProducts = products.filter((p) => skipStock || (Number(p.stock) || 0) > 0 || p.available);
  let interactiveOptions = null;

  if (draftOrder.items.length > 0 && !draftOrder.deliveryMode) {
    interactiveOptions = {
      type: 'buttons',
      buttonLabel: 'Modalidad de entrega',
      items: [
        { id: 'del_domicilio', title: '🛵 Envío a domicilio', value: 'Prefiero envío a domicilio' },
        { id: 'del_retiro', title: '🏪 Retiro en local', value: 'Prefiero retiro en local' },
        { id: 'cart_more', title: '➕ Ver más del menú', value: 'Quiero agregar otro producto del menú' }
      ]
    };
  } else if (draftOrder.items.length > 0 && draftOrder.deliveryMode && !draftOrder.paymentMethod) {
    interactiveOptions = {
      type: 'buttons',
      buttonLabel: 'Medio de pago',
      items: [
        { id: 'pay_contraentrega', title: '💵 Contra entrega', value: 'Pago contra entrega' },
        { id: 'pay_nequi', title: '💜 Transferencia Nequi', value: 'Pago por transferencia Nequi' }
      ]
    };
  } else if (
    draftOrder.items.length > 0 &&
    draftOrder.deliveryMode &&
    draftOrder.paymentMethod &&
    (draftOrder.deliveryMode === 'retiro' || Boolean(draftOrder.address))
  ) {
    interactiveOptions = {
      type: 'buttons',
      buttonLabel: 'Confirmar pedido',
      items: [
        { id: 'order_confirm', title: '✅ Confirmar pedido', value: 'Confirmar pedido' },
        { id: 'cart_more', title: '➕ Agregar otro', value: 'Quiero agregar otro producto' },
        { id: 'cart_clear', title: '🗑️ Vaciar carrito', value: 'Vaciar carrito' }
      ]
    };
  } else if (availableProducts.length > 0) {
    interactiveOptions = {
      type: availableProducts.length <= 3 ? 'buttons' : 'list',
      buttonLabel: isRestaurantMode ? 'Elegir del menú' : 'Elegir producto',
      sectionTitle: isRestaurantMode ? 'Menú disponible' : 'Productos disponibles',
      items: availableProducts.slice(0, 10).map((p) => ({
        id: `prod_${p.sku}`,
        title: String(p.name || p.sku).slice(0, 24),
        description: isRestaurantMode
          ? `${p.priceFormatted || `$${Number(p.price || 0).toLocaleString('es-CO')}`}${p.description ? ` · ${p.description.slice(0, 42)}` : ''}`
          : `${p.priceFormatted || `$${Number(p.price || 0).toLocaleString('es-CO')}`}${p.brand ? ` · ${p.brand}` : ''} · Stock: ${p.stock}`,
        value: `Quiero agregar 1 ${p.name} (Código ${p.sku})`
      }))
    };
  }

  try {
    const reply = await AIService.generateContent(
      prompt,
      'gemini-flash-lite-latest',
      {
        temperature: 0.35,
        max_output_tokens: 550
      },
      {
        clientId: bot?.clientId || 'scraperlabs',
        userId: session?.metadata?.userId || userContact?.userId || 'system',
        resourceType: 'bot',
        resourceId: bot?.botId || 'bot',
        resourceName: bot?.name || bot?.botId || 'Bot',
        operation: 'modular_catalog'
      }
    );
    return {
      reply: reply.trim(),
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
