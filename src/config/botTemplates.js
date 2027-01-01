// src/config/botTemplates.js
/**
 * Plantillas reutilizables y declarativas para bots modulares.
 * Permiten compartir comportamiento, vocabulario y valores por defecto por vertical
 * sin hardcodear lógica por botId en el motor de orquestación.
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
    defaultDeliveryEta: '1 a 3 días hábiles',
    restrictedReplyTemplate:
      'Como asistente oficial de {{botName}}, únicamente puedo ayudarte con consultas sobre nuestro catálogo, precios y pedidos. ¿Qué producto estás buscando hoy?',
    defaultSuggestions: [
      'Ver catálogo y precios',
      'Hacer un pedido',
      'Hablar con un asesor'
    ],
    suggestionsByIntent: {}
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
    defaultDeliveryEta: '1 a 3 días hábiles a toda Colombia',
    restrictedReplyTemplate:
      'Como asistente oficial de {{botName}}, únicamente puedo ayudarte con información de nuestros productos, precios y pedidos. ¿En qué producto te puedo orientar?',
    defaultSuggestions: [
      'Ver catálogo y precios',
      'Hacer un pedido',
      'Hablar con un asesor'
    ],
    suggestionsByIntent: {}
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
    defaultDeliveryEta: '30 a 45 min',
    restrictedReplyTemplate:
      'Como asistente oficial de {{botName}}, únicamente puedo ayudarte con nuestro menú, precios, horarios y pedidos. ¿Qué te gustaría ordenar hoy?',
    defaultSuggestions: [
      'Ver menú y precios',
      'Hacer un pedido',
      'Consultar horario'
    ],
    suggestionsByIntent: {}
  },
  barbershop: {
    id: 'barbershop',
    label: 'Atención y Citas',
    description: 'Agenda multi-profesional con bloqueo atómico, almuerzos y festivos de Colombia.',
    defaultCapabilities: ['appointments'],
    catalogLabel: 'servicios',
    catalogTitle: 'Servicios',
    itemLabel: 'servicio',
    itemPlural: 'servicios',
    pickupLabel: 'En sede',
    dispatchLabel: 'recepción',
    confirmClosing: 'Tu cita quedó confirmada.',
    skipStockDeduction: true,
    defaultDeliveryEta: '',
    restrictedReplyTemplate:
      'Como asistente oficial de {{botName}}, únicamente puedo ayudarte con nuestros servicios, disponibilidad y agendamiento de citas. ¿Para qué día deseas agendar?',
    defaultSuggestions: [
      'Ver servicios y precios',
      'Agendar una cita',
      'Cambiar o cancelar cita'
    ],
    suggestionsByIntent: {}
  },
  live_commerce: {
    id: 'live_commerce',
    label: 'Comparador de Precios & Asesor de Regalos',
    description: 'Búsqueda multi-tienda en tiempo real vía HunterService y asesoría personalizada de regalos.',
    defaultCapabilities: ['live_price_compare', 'gift_advisor'],
    catalogLabel: 'ofertas',
    catalogTitle: 'Ofertas',
    itemLabel: 'producto',
    itemPlural: 'productos',
    pickupLabel: 'En tienda',
    dispatchLabel: 'tienda',
    confirmClosing: '',
    skipStockDeduction: true,
    defaultDeliveryEta: '',
    liveMarketplaces: ['exito', 'alkosto'],
    restrictedReplyTemplate:
      'Como asistente de {{botName}}, únicamente puedo responder preguntas sobre productos, mejores precios, ofertas y el funcionamiento de nuestra plataforma. ¿Hay algún producto o precio que desees consultar?',
    defaultSuggestions: [
      '¿Qué celular tiene mejor descuento?',
      '¿Cómo compara tiendas {{botName}}?',
      'Comparar precios de televisores',
      'Buscar un regalo'
    ],
    suggestionsByIntent: {
      GIFT_ADVICE: [
        'Amigo secreto hasta $50.000',
        'Regalo tecnológico para novio',
        'Kit de café o cocina para mamá',
        'Opciones hasta $150.000'
      ]
    }
  },
  lead_sales: {
    id: 'lead_sales',
    label: 'Comercial / Captura de Leads B2B',
    description: 'Asistente consultivo con base de conocimiento RAG, calificación de leads y alertas comerciales.',
    defaultCapabilities: ['lead_capture'],
    catalogLabel: 'servicios',
    catalogTitle: 'Servicios',
    itemLabel: 'solución',
    itemPlural: 'soluciones',
    pickupLabel: 'En línea',
    dispatchLabel: 'equipo comercial',
    confirmClosing: 'Nuestro equipo comercial recibió tus datos y te contactará pronto.',
    skipStockDeduction: true,
    defaultDeliveryEta: '',
    whatsappFormatHint:
      'Si muestra interés en cotizar, pídele sus datos (nombre, empresa/proyecto, sitio web objetivo y correo) para que nuestro equipo le prepare una propuesta.',
    restrictedReplyTemplate:
      'Como asistente oficial de {{botName}}, mi función exclusiva es brindarte información sobre nuestras soluciones y ayudarte a cotizar o estructurar tu proyecto. Por políticas de uso y seguridad, no respondo consultas de cultura general, tareas ni compartimos detalles técnicos internos. ¿Tienes algún proyecto en mente que desees cotizar?',
    defaultSuggestions: [
      '¿Qué servicios ofrecen?',
      'Cotizar un proyecto',
      'Hablar con un asesor'
    ],
    suggestionsByIntent: {
      LEAD: [
        'Hablar por WhatsApp',
        'Ver modelos de precios',
        '¿Cómo funciona el servicio?'
      ],
      WHATSAPP: [
        '¿Qué servicios ofrecen?',
        'Cotizar un proyecto',
        'Ver casos de éxito'
      ]
    }
  },
  hybrid: {
    id: 'hybrid',
    label: 'Híbrido (Catálogo + Citas)',
    description: 'Combina catálogo/pedidos con agenda de citas en el mismo asistente.',
    defaultCapabilities: ['catalog', 'appointments'],
    catalogLabel: 'catálogo',
    catalogTitle: 'Catálogo',
    itemLabel: 'producto',
    itemPlural: 'productos',
    pickupLabel: 'Recoger en sede',
    dispatchLabel: 'despacho',
    confirmClosing: '¡Listo! Hemos registrado tu solicitud.',
    skipStockDeduction: false,
    defaultDeliveryEta: '1 a 3 días hábiles',
    restrictedReplyTemplate:
      'Como asistente oficial de {{botName}}, únicamente puedo ayudarte con nuestros productos, pedidos y agendamiento de citas. ¿Cómo te puedo ayudar hoy?',
    defaultSuggestions: [
      'Ver catálogo y precios',
      'Agendar una cita',
      'Hacer un pedido'
    ],
    suggestionsByIntent: {}
  }
};

/**
 * Aliases de compatibilidad con los nombres de plantilla definidos en `src/config/plans.js`
 * (`services`, `store`, `hybrid`, etc.).
 */
const TEMPLATE_ALIASES = {
  services: 'lead_sales',
  store: 'ecommerce',
  shop: 'ecommerce',
  clinic: 'barbershop',
  spa: 'barbershop'
};

/**
 * Puentes de compatibilidad para bots históricos mientras sus campos declarativos
 * (capabilities, greetingConfig, interactiveTriggers) se sincronizan en ScraperLab-Bots.
 * Cualquier campo presente en DynamoDB tiene prioridad absoluta sobre estos defaults.
 */
const LEGACY_BOT_PROFILES = {
  oferty: {
    template: 'live_commerce',
    defaultCapabilities: ['live_price_compare', 'gift_advisor'],
    defaultAdminPanels: { aiEngine: true, payments: true },
    fallbackBot: {
      botId: 'oferty',
      name: 'Oferty',
      clientId: 'oferty',
      template: 'live_commerce',
      capabilities: ['live_price_compare', 'gift_advisor'],
      avatarUrl: '/images/logo-oferty.png',
      branding: {
        primaryColor: '#4f46e5',
        secondaryColor: '#f97316',
        bubbleText: '¡Hola! Pregúntale a Oferty',
        welcomeMessage:
          '¡Hola! Soy Oferty, tu asistente de compras inteligentes 🛍️\n\nPuedo ayudarte a encontrar los mejores precios, comparar productos entre tiendas como Falabella, Mercado Libre, Éxito y Alkosto, o explicarte cómo funciona nuestra plataforma.\n\n¿Qué producto estás buscando hoy?',
        quickSuggestions: [
          '¿Qué celular tiene mejor descuento?',
          '¿Cómo compara tiendas Oferty?',
          'Comparar precios de televisores',
          '¿Qué tiendas monitorea Oferty?'
        ]
      },
      channels: {
        web: { enabled: true, allowedDomains: ['*'] },
        whatsapp: { enabled: true, phoneNumber: '573053206465' }
      }
    }
  },
  agenty: {
    template: 'lead_sales',
    defaultCapabilities: ['lead_capture'],
    defaultAdminPanels: { aiEngine: true, payments: true },
    whatsappFirstGreeting: {
      textTemplate:
        '¡Hola{{firstName}}! Soy *{{botName}}*, el asistente oficial de *AgentyLabs* 🤖\n\nPuedo ayudarte a activar agentes de IA en WhatsApp Cloud API y Web (citas, catálogo con stock o soporte), monitoreo de precios y entrega de datos estructurados en Excel, CSV o JSON.\n\n¿En qué te puedo colaborar hoy?',
      interactiveOptions: {
        type: 'buttons',
        buttonLabel: 'Opciones',
        items: [
          { id: 'agenty_services', title: 'Ver soluciones', value: '¿Qué soluciones ofrece AgentyLabs?' },
          { id: 'agenty_quote', title: 'Cotizar proyecto', value: 'Quiero cotizar un proyecto' }
        ]
      }
    },
    interactiveTriggers: [
      {
        matchAny: [
          'tipo de negocio',
          'agentes-ia/citas',
          'agentes-ia/pedidos',
          'plan negocio pro',
          'plan starter'
        ],
        excludeAny: [
          'correo electrónico',
          'tu correo',
          'compartes tu correo'
        ],
        skipIfLeadField: 'company',
        oncePerSession: true,
        interactiveOptions: {
          type: 'list',
          buttonLabel: 'Elegir mi negocio',
          sectionTitle: 'Tipo de negocio',
          items: [
            {
              id: 'biz_barberia',
              title: 'Barbería / Peluquería',
              description: 'Agenda multi-barbero, almuerzos y festivos',
              value: 'Tengo una barbería o peluquería y quiero el Agente IA de citas'
            },
            {
              id: 'biz_salud',
              title: 'Odontología / Médico',
              description: 'Citas con especialistas, cambios y cancelación',
              value: 'Tengo un consultorio odontológico o médico y quiero el Agente IA'
            },
            {
              id: 'biz_spa',
              title: 'Spa / Estética',
              description: 'Reservas por terapeuta y recordatorios 12h',
              value: 'Tengo un spa o centro de estética y quiero el Agente IA de citas'
            },
            {
              id: 'biz_tienda',
              title: 'Tienda / Catálogo',
              description: 'Catálogo con stock, CSV y pedidos por WhatsApp',
              value: 'Tengo una tienda y quiero un Agente IA con catálogo y stock'
            },
            {
              id: 'biz_datos',
              title: 'Datos / Monitoreo',
              description: 'Monitoreo de precios, SECOP II o extracción a medida',
              value: 'Quiero cotizar un proyecto de datos estructurados o monitoreo de precios'
            }
          ]
        }
      }
    ],
    fallbackBot: {
      botId: 'agenty',
      name: 'Agenty',
      clientId: 'agentylabs',
      template: 'lead_sales',
      capabilities: ['lead_capture'],
      hideArchitecture: true,
      restrictOffTopic: true,
      channels: {
        whatsapp: {
          enabled: true,
          phoneNumber: '573219662703',
          humanSupportNumber: '573188793159',
          agentPhoneNumber: '573188793159',
          leadNotificationNumber: '573188793159',
          notifyLeads: true
        }
      }
    }
  }
};

function inferTemplateKey(bot = {}) {
  const rawTemplate = String(bot?.template || '').trim().toLowerCase();
  const aliasedTemplate = TEMPLATE_ALIASES[rawTemplate] || rawTemplate;
  if (BOT_TEMPLATES[aliasedTemplate]) {
    const commerceCfg = bot?.commerceConfig || {};
    if (aliasedTemplate === 'ecommerce' && commerceCfg.restaurantMode && !commerceCfg.skipStockDeduction) {
      return 'restaurant';
    }
    return aliasedTemplate;
  }

  const caps = Array.isArray(bot?.capabilities) ? bot.capabilities : [];
  const commerceCfg = bot?.commerceConfig || {};

  if (caps.includes('catalog')) {
    return commerceCfg.restaurantMode && !commerceCfg.skipStockDeduction ? 'restaurant' : 'ecommerce';
  }
  if (caps.includes('appointments')) return 'barbershop';
  if (caps.includes('live_price_compare') || caps.includes('gift_advisor')) return 'live_commerce';
  if (caps.includes('lead_capture')) return 'lead_sales';

  const legacyKey = LEGACY_BOT_PROFILES[bot?.botId]?.template || LEGACY_BOT_PROFILES[bot?.clientId]?.template;
  if (legacyKey && BOT_TEMPLATES[legacyKey]) return legacyKey;

  if (commerceCfg.restaurantMode) return 'restaurant';
  return 'ecommerce';
}

function resolveBotTemplate(bot = {}) {
  const commerceCfg = bot?.commerceConfig || {};
  const key = inferTemplateKey(bot);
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

function resolveAdminPanels(bot = {}) {
  const legacyDefaults =
    LEGACY_BOT_PROFILES[bot?.botId]?.defaultAdminPanels ||
    LEGACY_BOT_PROFILES[bot?.clientId]?.defaultAdminPanels ||
    {};
  const saved = bot?.adminPanels && typeof bot.adminPanels === 'object' ? bot.adminPanels : {};
  return {
    aiEngine:
      typeof saved.aiEngine === 'boolean'
        ? saved.aiEngine
        : Boolean(legacyDefaults.aiEngine),
    payments:
      typeof saved.payments === 'boolean'
        ? saved.payments
        : Boolean(legacyDefaults.payments)
  };
}

module.exports = {
  BOT_TEMPLATES,
  TEMPLATE_ALIASES,
  LEGACY_BOT_PROFILES,
  resolveBotTemplate,
  resolveAdminPanels
};
