// src/services/CatalogService.js
const BotRecordRepository = require('../repositories/BotRecordRepository');
const { resolveBotTemplate } = require('../config/botTemplates');

const normalizeText = (text = '') =>
  String(text || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();

const formatCOP = (value = 0) => `$${(Number(value) || 0).toLocaleString('es-CO')}`;

class CatalogService {
  /**
   * Resuelve el origen de catálogo configurado en `bot.commerceConfig`:
   * - originDataType: 'bot_records' (default, ScraperLab-BotRecords) | 'external_db' (ej. Caribe Partes 21k SKUs)
   * - productSource: { adapter: 'caribe_partes', catalogId: 'caribe-partes' | 'lubricantes-caribe' }
   */
  static getCatalogSource(bot) {
    const cfg = bot?.commerceConfig || {};
    const originDataType = cfg.originDataType || 'bot_records';
    const productSource = cfg.productSource || {};
    return {
      originDataType,
      adapter: productSource.adapter || null,
      catalogId: productSource.catalogId || bot?.botId || null
    };
  }

  /**
   * Búsqueda unificada por adaptador (soporta tabla única BotRecords y BDs externas como Caribe Partes).
   * Siempre devuelve el mismo esquema normalizado: { sku, name, category, brand, price, stock, unit, description, externalSource }
   */
  static async searchProductsForBot(bot, query = '', { vehicle = '', partType = '', limit = 6 } = {}) {
    const source = this.getCatalogSource(bot);

    if (source.originDataType === 'external_db' && source.adapter === 'caribe_partes') {
      const CaribePartesRepository = require('../repositories/CaribePartesRepository');
      const matched = await CaribePartesRepository.searchProducts({
        query,
        vehicle,
        partType,
        catalogId: source.catalogId || bot.botId,
        limit
      });

      return matched.map((p) => ({
        sku: p.codigo,
        referenciaOEM: p.referenciaOEM || '',
        name: p.nombreLimpio || CaribePartesRepository.cleanProductDisplayName(p.nombreOriginal),
        brand: p.marca || '',
        category: p.grupo || 'Repuestos',
        price: Number(p.precio) || 0,
        priceFormatted: p.precioFormato || formatCOP(p.precio),
        stock: Number(p.stockTotal) || 0,
        available: Boolean(p.disponible),
        unit: 'und',
        description: [p.marca, p.referenciaOEM ? `OEM: ${p.referenciaOEM}` : ''].filter(Boolean).join(' · '),
        externalSource: true
      }));
    }

    const localProducts = await this.searchProducts(bot.botId, query, limit);
    const tpl = resolveBotTemplate(bot);
    return localProducts.map((p) => ({
      ...p,
      priceFormatted: formatCOP(p.price),
      available: tpl.skipStockDeduction ? p.active !== false : (Number(p.stock) || 0) > 0,
      externalSource: false
    }));
  }

  /**
   * Búsqueda determinista de productos por botId (sin alucinaciones de precio ni stock).
   */
  static async searchProducts(botId, query = '', limit = 6) {
    const allProducts = await BotRecordRepository.listProducts(botId, { onlyActive: true });
    if (!query || !String(query).trim()) {
      return allProducts.slice(0, limit);
    }

    const tokens = normalizeText(query)
      .split(/\s+/)
      .filter((t) => t.length >= 2);

    if (tokens.length === 0) {
      return allProducts.slice(0, limit);
    }

    const scored = allProducts
      .map((product) => {
        const haystack = normalizeText(
          `${product.sku} ${product.name} ${product.category} ${product.description}`
        );
        let score = 0;
        for (const token of tokens) {
          if (normalizeText(product.sku) === token) score += 10;
          else if (normalizeText(product.name).includes(token)) score += 5;
          else if (haystack.includes(token)) score += 2;
        }
        if (product.stock > 0 && score > 0) score += 1;
        return { product, score };
      })
      .filter((item) => item.score > 0)
      .sort((a, b) => b.score - a.score || (b.product.stock || 0) - (a.product.stock || 0));

    return scored.slice(0, limit).map((s) => s.product);
  }

  /**
   * Crea un pedido descontando stock de forma atómica si usa 'bot_records'.
   * Si el bot usa 'external_db' (ej. Caribe Partes ERP), valida contra el adaptador externo
   * y registra el pedido unificado en ScraperLab-BotRecords para gestión en /manage.
   */
  static async createOrderWithStockDeduction(bot, orderPayload) {
    const {
      items = [],
      customerName = '',
      customerPhone = '',
      deliveryMode = 'domicilio',
      address = '',
      paymentMethod = 'contra_entrega',
      notes = '',
      channel = 'whatsapp',
      sessionId = null
    } = orderPayload || {};

    if (!Array.isArray(items) || items.length === 0) {
      throw new Error('El pedido debe incluir al menos un producto');
    }

    const source = this.getCatalogSource(bot);
    const isExternal = source.originDataType === 'external_db';
    const tpl = resolveBotTemplate(bot);
    const skipStock = tpl.skipStockDeduction;
    const decremented = [];
    const resolvedItems = [];

    try {
      for (const reqItem of items) {
        const qty = Math.max(1, Number(reqItem.quantity) || 1);
        const itemNotes = reqItem.notes ? String(reqItem.notes).trim() : '';
        let product = null;

        if (isExternal) {
          const matches = await this.searchProductsForBot(
            bot,
            reqItem.sku || reqItem.name || '',
            { limit: 1 }
          );
          product = matches[0] || {
            sku: reqItem.sku || 'EXT-ITEM',
            name: reqItem.name || reqItem.sku || 'Producto',
            price: Number(reqItem.unitPrice) || 0
          };
          resolvedItems.push({
            sku: product.sku,
            name: product.name,
            quantity: qty,
            unitPrice: Number(product.price) || 0,
            lineTotal: (Number(product.price) || 0) * qty,
            ...(itemNotes ? { notes: itemNotes } : {})
          });
          continue;
        }

        if (reqItem.sku) {
          product = await BotRecordRepository.getProduct(bot.botId, reqItem.sku);
        }
        if (!product && reqItem.name) {
          const matches = await this.searchProducts(bot.botId, reqItem.name, 1);
          product = matches[0] || null;
        }

        if (!product || product.active === false) {
          throw new Error(`Producto no encontrado o inactivo: ${reqItem.sku || reqItem.name}`);
        }

        // En modo restaurante o distribuidor (sin stock finito), solo se valida que el producto esté activo
        if (!skipStock) {
          // Descuento atómico en DynamoDB: falla si stock < qty
          try {
            await BotRecordRepository.decrementProductStock(bot.botId, product.sku, qty);
          } catch (stockErr) {
            if (stockErr.name === 'ConditionalCheckFailedException') {
              const err = new Error(
                `Stock insuficiente para "${product.name}" (SKU ${product.sku}). Disponibles: ${product.stock}.`
              );
              err.code = 'INSUFFICIENT_STOCK';
              throw err;
            }
            throw stockErr;
          }
          decremented.push({ sku: product.sku, quantity: qty });
        }

        resolvedItems.push({
          sku: product.sku,
          name: product.name,
          quantity: qty,
          unitPrice: Number(product.price) || 0,
          lineTotal: (Number(product.price) || 0) * qty,
          ...(itemNotes ? { notes: itemNotes } : {})
        });
      }
    } catch (err) {
      // Rollback de cualquier producto que ya se hubiera descontado en este pedido
      for (const d of decremented) {
        await BotRecordRepository.incrementProductStock(bot.botId, d.sku, d.quantity).catch(() => {});
      }
      throw err;
    }

    const subtotal = resolvedItems.reduce((sum, i) => sum + i.lineTotal, 0);
    const freeDeliveryMin = Number(bot?.commerceConfig?.freeDeliveryMin) || 0;
    const baseDeliveryFee = Number(bot?.commerceConfig?.deliveryFee) || 0;
    const deliveryFee =
      deliveryMode === 'domicilio'
        ? freeDeliveryMin > 0 && subtotal >= freeDeliveryMin
          ? 0
          : baseDeliveryFee
        : 0;
    const total = subtotal + deliveryFee;

    const order = await BotRecordRepository.createOrder(bot.botId, {
      items: resolvedItems,
      subtotal,
      deliveryFee,
      total,
      customerName,
      customerPhone,
      deliveryMode,
      address,
      paymentMethod,
      notes,
      channel,
      sessionId
    });

    // Notificación directa tipo comanda/ticket a cocina o despacho por WhatsApp
    const dispatchNumber = String(bot?.commerceConfig?.dispatchWhatsappNumber || '').replace(/\D/g, '');
    if (dispatchNumber) {
      try {
        const WhatsAppService = require('./WhatsAppService');
        const ticketItems = resolvedItems
          .map(
            (i) =>
              `• ${i.quantity}x *${i.name}* (${formatCOP(i.lineTotal)})${
                i.notes ? `\n   _${i.notes}_` : ''
              }`
          )
          .join('\n');
        const deliveryLabel =
          deliveryMode === 'retiro'
            ? '🏪 Retiro en local'
            : `🛵 Domicilio${address ? `: ${address}` : ''}`;
        const ticketText = [
          `🔔 *NUEVO PEDIDO #${order.orderId}* — ${bot.name}`,
          ``,
          `*Cliente:* ${customerName || 'Cliente WhatsApp'}${customerPhone ? ` (+${String(customerPhone).replace(/\D/g, '')})` : ''}`,
          `*Entrega:* ${deliveryLabel}`,
          `*Pago:* ${paymentMethod}`,
          ``,
          `*Productos:*`,
          ticketItems,
          notes ? `\n*Notas:* ${notes}` : null,
          ``,
          `*Subtotal:* ${formatCOP(subtotal)}`,
          `*Domicilio:* ${deliveryFee === 0 ? 'GRATIS' : formatCOP(deliveryFee)}`,
          `*TOTAL:* *${formatCOP(total)}*`
        ]
          .filter((line) => line !== null)
          .join('\n');

        await WhatsAppService.sendInteractiveMessage({
          to: dispatchNumber,
          text: ticketText,
          interactiveOptions: {
            type: 'buttons',
            items: [
              { id: `ordst|preparing|${order.orderId}`, title: '👨‍🍳 Preparando' },
              {
                id: `ordst|shipped|${order.orderId}`,
                title: deliveryMode === 'retiro' ? '🏪 Listo recoger' : '🛵 En camino'
              },
              { id: `ordst|delivered|${order.orderId}`, title: '✅ Entregado' }
            ]
          },
          bot
        });
      } catch (dispatchErr) {
        console.warn('[CatalogService] Advertencia enviando comanda a cocina/despacho:', dispatchErr.message);
      }
    } else if (bot?.channels?.whatsapp?.notifyLeads || bot?.channels?.whatsapp?.leadNotificationNumber) {
      try {
        const WhatsAppService = require('./WhatsAppService');
        const itemsSummary = resolvedItems
          .map((i) => `${i.quantity}x ${i.name} (${formatCOP(i.lineTotal)})`)
          .join(', ');
        await WhatsAppService.sendLeadNotification({
          bot,
          sessionId: sessionId || order.orderId,
          channel,
          leadData: {
            name: customerName || 'Cliente',
            phone: customerPhone || null,
            projectSummary: `Pedido ${order.orderId} (${formatCOP(total)}): ${itemsSummary} | ${deliveryMode}${address ? ` - ${address}` : ''} | Pago: ${paymentMethod}`
          },
          lastMessage: notes || itemsSummary,
          reason: 'lead_captured'
        });
      } catch (notifyErr) {
        console.warn('[CatalogService] Advertencia enviando alerta de pedido:', notifyErr.message);
      }
    }

    return order;
  }

  /**
   * Busca un pedido reciente por orderId (usado cuando cocina toca un botón en WhatsApp).
   */
  static async findOrderByOrderId(botId, orderId) {
    if (!botId || !orderId) return null;
    const recent = await BotRecordRepository.listOrders(botId, 60);
    return recent.find((o) => o.orderId === orderId) || null;
  }

  /**
   * Envía notificación automática al cliente por WhatsApp al cambiar el estado del pedido.
   */
  static async notifyCustomerOrderStatus(bot, order, nextStatus) {
    const toPhone = String(order?.customerPhone || '').replace(/\D/g, '');
    if (!toPhone || !bot) return { sent: false, reason: 'Sin teléfono de cliente' };

    const customerName = order.customerName || 'Cliente';
    const isPickup = order.deliveryMode === 'retiro';
    const etaNote = bot?.commerceConfig?.deliveryEta
      ? `\n⏱️ Tiempo estimado: *${bot.commerceConfig.deliveryEta}*`
      : '';
    const pickupNote = bot?.commerceConfig?.pickupAddress
      ? ` en *${bot.commerceConfig.pickupAddress}*`
      : '';

    let text = '';
    if (nextStatus === 'preparing') {
      text = `👨‍🍳 *¡Tu pedido #${order.orderId} ya está en preparación!*\n\nHola ${customerName}, en *${bot.name}* ya empezamos a preparar tu pedido.${etaNote}`;
    } else if (nextStatus === 'shipped') {
      text = isPickup
        ? `🏪 *¡Tu pedido #${order.orderId} está listo para recoger!*\n\nHola ${customerName}, ya puedes pasar por tu pedido en *${bot.name}*${pickupNote}. Total: *${formatCOP(order.total)}*.`
        : `🛵 *¡Tu pedido #${order.orderId} ya va en camino!*\n\nHola ${customerName}, tu domiciliario salió de *${bot.name}* hacia *${order.address || 'tu dirección'}*.\nTotal: *${formatCOP(order.total)}* (${order.paymentMethod || 'contra_entrega'}).`;
    } else if (nextStatus === 'delivered') {
      text = `✅ *¡Pedido #${order.orderId} entregado!*\n\nGracias por tu compra en *${bot.name}*, ${customerName}. ¡Que lo disfrutes! 🙌`;
    } else if (nextStatus === 'cancelled') {
      text = `❌ *Pedido #${order.orderId} cancelado*\n\nHola ${customerName}, tu pedido en *${bot.name}* fue cancelado. Si necesitas ayuda o quieres hacer uno nuevo, escríbenos por aquí.`;
    } else {
      return { sent: false, reason: `Estado ${nextStatus} sin notificación automática` };
    }

    try {
      const WhatsAppService = require('./WhatsAppService');
      const res = await WhatsAppService.sendTextMessage({ to: toPhone, text, bot });
      return { sent: Boolean(res?.success), result: res };
    } catch (err) {
      console.warn('[CatalogService] Error notificando estado al cliente:', err.message);
      return { sent: false, error: err.message };
    }
  }

  /**
   * Cambia estado de pedido; devuelve stock si pasa a 'cancelled' (en modo no-restaurante)
   * y notifica automáticamente al cliente por WhatsApp.
   */
  static async updateOrderStatus(botId, sk, nextStatus, { bot = null, notifyCustomer = true } = {}) {
    const existing = await BotRecordRepository.getOrder(botId, sk);
    if (!existing) {
      throw new Error('Pedido no encontrado');
    }

    const updated = await BotRecordRepository.updateOrderStatus(botId, sk, nextStatus);

    let resolvedBot = bot;
    if (!resolvedBot) {
      try {
        const BotRepository = require('../repositories/BotRepository');
        resolvedBot = await BotRepository.getById(botId);
      } catch {
        resolvedBot = null;
      }
    }

    const isRestaurantMode = Boolean(resolvedBot?.commerceConfig?.restaurantMode);

    if (
      !isRestaurantMode &&
      existing.status !== 'cancelled' &&
      nextStatus === 'cancelled' &&
      Array.isArray(existing.items)
    ) {
      for (const item of existing.items) {
        if (item.sku && item.quantity > 0) {
          await BotRecordRepository.incrementProductStock(botId, item.sku, item.quantity).catch(() => {});
        }
      }
    }

    let customerNotification = { sent: false };
    if (notifyCustomer && existing.status !== nextStatus && resolvedBot) {
      customerNotification = await this.notifyCustomerOrderStatus(resolvedBot, updated, nextStatus);
    }

    return {
      ...updated,
      customerNotified: Boolean(customerNotification.sent)
    };
  }
}

module.exports = CatalogService;
