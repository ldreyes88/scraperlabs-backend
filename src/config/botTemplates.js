// src/config/botTemplates.js
/**
 * Plantillas reutilizables y declarativas para bots modulares.
 * Permiten compartir comportamiento, vocabulario y valores por defecto por vertical
 * sin hardcodear lógica por botId.
 */
const BOT_TEMPLATES = {
  ecommerce: {
    id: 'ecommerce',
    label: 'Tienda / Catálogo',
    description: 'Catálogo con carrito multi-producto, control de stock y pedidos por WhatsApp.',
    defaultCapabilities: ['catalog'],
    catalogLabel: 'catálogo',
    catalogTitle: 'Catálogo',
    itemLabel: 'producto',
    itemPlural: 'productos',
    pickupLabel: 'Recoger en tienda',
    dispatchLabel: 'despacho',
    confirmClosing: 'Nuestro equipo ya recibió tu pedido y coordinará tu entrega 📦. ¡Gracias por tu compra!',
    skipStockDeduction: false,
    defaultDeliveryEta: '1 a 3 días hábiles'
  },
  distributor: {
    id: 'distributor',
    label: 'Distribuidor / Catálogo (ej. HGW, Salud y Bienestar)',
    description: 'Venta consultiva + carrito multi-producto sin stock finito, envíos nacionales y recompra.',
    defaultCapabilities: ['catalog'],
    catalogLabel: 'catálogo',
    catalogTitle: 'Catálogo',
    itemLabel: 'producto',
    itemPlural: 'productos',
    pickupLabel: 'Recoger en punto',
    dispatchLabel: 'asesor de despacho',
    confirmClosing: 'Tu pedido ya fue enviado a nuestro asesor de despacho 🌿. ¡Gracias por tu compra!',
    skipStockDeduction: true,
    defaultDeliveryEta: '1 a 3 días hábiles a toda Colombia'
  },
  restaurant: {
    id: 'restaurant',
    label: 'Restaurante / Pizzería / Comidas',
    description: 'Menú interactivo, carrito multi-plato, notas de preparación, horario de cocina y comanda a WhatsApp.',
    defaultCapabilities: ['catalog'],
    catalogLabel: 'menú',
    catalogTitle: 'Menú',
    itemLabel: 'plato',
    itemPlural: 'platos',
    pickupLabel: 'Recoger en local',
    dispatchLabel: 'cocina/despacho',
    confirmClosing: 'Tu pedido ya pasó a cocina/despacho 🔥. ¡Gracias por tu compra!',
    skipStockDeduction: true,
    defaultDeliveryEta: '30 a 45 min'
  },
  barbershop: {
    id: 'barbershop',
    label: 'Citas y Reservas (Barbería / Salud / Spa)',
    description: 'Agenda multi-especialista con bloqueo atómico, almuerzos y festivos de Colombia.',
    defaultCapabilities: ['appointments'],
    catalogLabel: 'servicios',
    catalogTitle: 'Servicios',
    itemLabel: 'servicio',
    itemPlural: 'servicios',
    pickupLabel: 'En sede',
    dispatchLabel: 'recepción',
    confirmClosing: 'Tu cita quedó confirmada.',
    skipStockDeduction: true,
    defaultDeliveryEta: ''
  }
};

function resolveBotTemplate(bot = {}) {
  const rawTemplate = String(bot?.template || '').trim().toLowerCase();
  const commerceCfg = bot?.commerceConfig || {};

  // Si explícitamente es distributor o restaurant, usarlo; si es ecommerce pero tiene restaurantMode activo
  // y no es distributor, respetar compatibilidad hacia atrás con restaurant.
  let key = BOT_TEMPLATES[rawTemplate] ? rawTemplate : 'ecommerce';
  if (key === 'ecommerce' && commerceCfg.restaurantMode && !commerceCfg.skipStockDeduction) {
    key = 'restaurant';
  }

  const tpl = BOT_TEMPLATES[key] || BOT_TEMPLATES.ecommerce;
  const skipStockDeduction =
    commerceCfg.skipStockDeduction !== undefined
      ? Boolean(commerceCfg.skipStockDeduction)
      : commerceCfg.restaurantMode !== undefined
      ? Boolean(commerceCfg.restaurantMode)
      : tpl.skipStockDeduction;

  return {
    ...tpl,
    skipStockDeduction,
    deliveryEta: commerceCfg.deliveryEta || tpl.defaultDeliveryEta
  };
}

module.exports = {
  BOT_TEMPLATES,
  resolveBotTemplate
};
