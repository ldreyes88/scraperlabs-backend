// src/services/orchestrator/flow/BotFlowCompiler.js
/**
 * Compilador declarativo de flujos conversacionales a partir de `botConfig` (template + capabilities)
 * y validador estructural de grafos de flujo (`bot.flow`).
 *
 * Garantiza que cualquier bot existente muestre sus pasos reales desde el día 1 y que
 * toda edición desde el panel quede validada antes de persistirse en DynamoDB.
 */

const NODE_CATALOG = [
  {
    type: 'CHANNEL_TRIGGER',
    label: 'Entrada (WhatsApp / Web)',
    shortLabel: 'Entrada',
    category: 'entry',
    waitsForInput: false,
    deletable: false,
    description: 'Recibe el mensaje entrante desde WhatsApp Cloud API o el chat Web.'
  },
  {
    type: 'GREETING',
    label: 'Saludo de bienvenida',
    shortLabel: 'Saludo',
    category: 'entry',
    waitsForInput: true,
    deletable: true,
    description: 'Envía el saludo inicial (opcionalmente solo en el primer mensaje) con botones rápidos.'
  },
  {
    type: 'ROUTER',
    label: 'Decidir cómo responder (Router)',
    shortLabel: 'Decisión',
    category: 'decision',
    waitsForInput: false,
    deletable: false,
    description: 'Evalúa botones/palabras clave (0 tokens) o intención con IA y elige la ruta adecuada.'
  },
  {
    type: 'SHOW_CATALOG',
    label: 'Vitrina: Productos o Servicios ⭐',
    shortLabel: 'Vitrina ⭐',
    category: 'showcase',
    waitsForInput: true,
    deletable: true,
    description: 'Lista productos o servicios destacados (⭐) en el chat; el resto sigue disponible al preguntar por su nombre.'
  },
  {
    type: 'RAG_ANSWER',
    label: 'Responder con conocimiento (RAG)',
    shortLabel: 'RAG / FAQs',
    category: 'knowledge',
    waitsForInput: true,
    deletable: true,
    description: 'Responde preguntas con la base de conocimiento del negocio e itera hasta lograr la acción.'
  },
  {
    type: 'ASK_INPUT',
    label: 'Hacer una pregunta y guardar dato',
    shortLabel: 'Preguntar',
    category: 'input',
    waitsForInput: true,
    deletable: true,
    description: 'Solicita un dato al cliente (texto, número, correo, teléfono u opción) y lo guarda en variables.'
  },
  {
    type: 'SEND_MESSAGE',
    label: 'Enviar mensaje, imagen o PDF (0 tokens)',
    shortLabel: 'Mensaje / Media',
    category: 'knowledge',
    waitsForInput: false,
    deletable: true,
    description: 'Envía texto informativo, imagen, catálogo PDF o enlace sin consumir tokens IA.'
  },
  {
    type: 'CONDITION',
    label: 'Condición / Bifurcación',
    shortLabel: 'Condición',
    category: 'decision',
    waitsForInput: false,
    deletable: true,
    description: 'Evalúa una regla sin código (canal, variable, intención) y toma una ruta u otra.'
  },
  {
    type: 'ACTION_MODULE',
    label: 'Acción de negocio (Citas / Pedido / Lead / Pago / Humano)',
    shortLabel: 'Acción',
    category: 'action',
    waitsForInput: true,
    deletable: true,
    description: 'Ejecuta un módulo probado del sistema como un bloque único configurable.'
  },
  {
    type: 'RUN_PIPELINE',
    label: 'Ejecutar Pipeline de Datos / API',
    shortLabel: 'Pipeline',
    category: 'automation',
    waitsForInput: false,
    deletable: true,
    description: 'Dispara un pipeline de ScraperLab-Pipelines (scraping, CRM, correo o webhook) y guarda el resultado.'
  }
];

const SUPPORTED_NODE_TYPES = new Set(NODE_CATALOG.map((n) => n.type));

/**
 * Construye el flujo declarativo estándar de 5-7 nodos equivalente a la configuración
 * actual del bot (`template` + `capabilities` + `branding` + `channels`).
 */
function buildDefaultFlowFromBot(botConfig = {}) {
  const bot = botConfig?.bot || botConfig || {};
  const capabilities = Array.isArray(botConfig?.capabilities)
    ? botConfig.capabilities
    : Array.isArray(bot.capabilities)
    ? bot.capabilities
    : [];
  const tpl = botConfig?.template || {};

  const hasCatalog = capabilities.includes('catalog');
  const hasAppointments = capabilities.includes('appointments');
  const hasLiveCommerce = capabilities.includes('live_price_compare') || capabilities.includes('gift_advisor');
  const hasLeadCapture = capabilities.includes('lead_capture') || (!hasCatalog && !hasAppointments && !hasLiveCommerce);
  const useAI = botConfig?.aiConfig ? botConfig.aiConfig.enabled && botConfig.aiConfig.mode !== 'off' : bot.aiEnabled !== false;

  const activeChannels = [];
  if (bot.channels?.whatsapp?.enabled !== false) activeChannels.push('whatsapp');
  if (bot.channels?.web?.enabled !== false) activeChannels.push('web');
  if (activeChannels.length === 0) activeChannels.push('whatsapp', 'web');

  const catalogLabel = tpl.catalogLabel || 'catálogo';
  const itemPlural = tpl.itemPlural || 'productos';
  const servicePlural = bot.bookingConfig?.terminology?.servicePlural || 'servicios';
  const appointmentLabel = bot.bookingConfig?.terminology?.appointmentLabel || 'cita';

  const greetingButtons = [];
  if (hasCatalog) {
    greetingButtons.push({
      id: 'greet_showcase_catalog',
      title: `⭐ Ver ${catalogLabel}`.slice(0, 20),
      targetNode: 'catalog_showcase',
      value: `Ver ${catalogLabel} y precios`
    });
    greetingButtons.push({
      id: 'greet_order',
      title: '🛒 Hacer pedido',
      targetNode: 'action_order',
      value: 'Quiero hacer un pedido'
    });
  }
  if (hasAppointments) {
    greetingButtons.push({
      id: 'greet_showcase_services',
      title: `⭐ Ver ${servicePlural}`.slice(0, 20),
      targetNode: 'services_showcase',
      value: `Ver ${servicePlural} y precios`
    });
    greetingButtons.push({
      id: 'greet_booking',
      title: `📅 Agendar ${appointmentLabel}`.slice(0, 20),
      targetNode: 'action_booking',
      value: `Quiero agendar una ${appointmentLabel}`
    });
  }
  if (!hasCatalog && !hasAppointments && hasLiveCommerce) {
    greetingButtons.push({
      id: 'greet_live_compare',
      title: '🔍 Comparar precios',
      targetNode: 'action_live_commerce',
      value: 'Quiero comparar precios de un producto'
    });
    greetingButtons.push({
      id: 'greet_gift',
      title: '🎁 Buscar regalo',
      targetNode: 'action_live_commerce',
      value: 'Ayúdame a buscar un regalo'
    });
  }
  if (!hasCatalog && !hasAppointments && !hasLiveCommerce) {
    greetingButtons.push({
      id: 'greet_services',
      title: '⭐ Ver soluciones',
      targetNode: 'services_showcase',
      value: '¿Qué servicios ofrecen?'
    });
    greetingButtons.push({
      id: 'greet_quote',
      title: '💼 Cotizar proyecto',
      targetNode: 'action_lead',
      value: 'Quiero cotizar un proyecto'
    });
  }
  if (greetingButtons.length < 3) {
    greetingButtons.push({
      id: 'greet_human',
      title: '👤 Hablar con asesor',
      targetNode: 'handoff_human',
      value: 'Quiero hablar con un asesor'
    });
  }

  const routerRules = [];
  const ragCtaButtons = [];

  if (hasCatalog) {
    routerRules.push({
      id: 'rule_show_catalog',
      label: `Ver ${catalogLabel} o destacados`,
      keywords: ['catalogo', 'catálogo', 'menu', 'menú', 'ver productos', 'lista de precios', 'destacados', 'favoritos'],
      intents: [],
      next: 'catalog_showcase'
    });
    routerRules.push({
      id: 'rule_order',
      label: 'Comprar o armar pedido',
      keywords: ['hacer pedido', 'quiero pedir', 'ordenar', 'comprar', 'mi carrito', 'ver carrito'],
      intents: ['ORDER', 'CATALOG'],
      next: 'action_order'
    });
    ragCtaButtons.push({
      id: 'cta_catalog',
      title: `⭐ Ver ${catalogLabel}`.slice(0, 20),
      targetNode: 'catalog_showcase',
      value: `Ver ${catalogLabel}`
    });
    ragCtaButtons.push({
      id: 'cta_order',
      title: '🛒 Hacer pedido',
      targetNode: 'action_order',
      value: 'Quiero hacer un pedido'
    });
  }

  if (hasAppointments) {
    routerRules.push({
      id: 'rule_show_services',
      label: `Ver ${servicePlural} y precios`,
      keywords: ['ver servicios', 'servicios', 'precios', 'lista de servicios', 'destacados', 'favoritos'],
      intents: [],
      next: 'services_showcase'
    });
    routerRules.push({
      id: 'rule_booking',
      label: `Agendar / gestionar ${appointmentLabel}`,
      keywords: ['agendar', 'reservar', 'cita', 'horario', 'disponibilidad', 'cancelar cita'],
      intents: ['BOOKING'],
      next: 'action_booking'
    });
    if (ragCtaButtons.length < 3) {
      ragCtaButtons.push({
        id: 'cta_services',
        title: `⭐ Ver ${servicePlural}`.slice(0, 20),
        targetNode: 'services_showcase',
        value: `Ver ${servicePlural}`
      });
    }
    if (ragCtaButtons.length < 3) {
      ragCtaButtons.push({
        id: 'cta_book',
        title: `📅 Agendar ${appointmentLabel}`.slice(0, 20),
        targetNode: 'action_booking',
        value: `Quiero agendar una ${appointmentLabel}`
      });
    }
  }

  if (hasLiveCommerce) {
    routerRules.push({
      id: 'rule_live_commerce',
      label: 'Comparar precios o buscar regalo',
      keywords: ['comparar', 'oferta', 'descuento', 'regalo', 'amigo secreto'],
      intents: ['PRODUCT', 'GIFT_ADVICE'],
      next: 'action_live_commerce'
    });
  }

  if (hasLeadCapture) {
    if (!hasCatalog && !hasAppointments) {
      routerRules.push({
        id: 'rule_show_knowledge_services',
        label: 'Ver servicios principales',
        keywords: ['ver servicios', 'soluciones', 'que ofrecen', 'qué ofrecen', 'servicios'],
        intents: [],
        next: 'services_showcase'
      });
    }
    routerRules.push({
      id: 'rule_lead',
      label: 'Cotizar o dejar datos',
      keywords: ['cotizar', 'propuesta', 'presupuesto', 'precio proyecto', 'demo'],
      intents: ['LEAD'],
      next: 'action_lead'
    });
    if (ragCtaButtons.length < 2) {
      ragCtaButtons.push({
        id: 'cta_lead',
        title: '💼 Cotizar proyecto',
        targetNode: 'action_lead',
        value: 'Quiero cotizar un proyecto'
      });
    }
  }

  routerRules.push({
    id: 'rule_handoff',
    label: 'Hablar con un asesor humano',
    keywords: ['asesor', 'humano', 'persona real', 'soporte', 'hablar con alguien'],
    intents: ['WHATSAPP'],
    next: 'handoff_human'
  });

  const nodes = [
    {
      id: 'trigger_in',
      type: 'CHANNEL_TRIGGER',
      label: 'Entrada (WhatsApp y Web)',
      enabled: true,
      config: {
        channels: activeChannels
      },
      next: 'greeting'
    },
    {
      id: 'greeting',
      type: 'GREETING',
      label: 'Saludo inicial',
      enabled: true,
      config: {
        onlyFirstMessage: true,
        message:
          bot.branding?.welcomeMessage ||
          `¡Hola! Soy *${bot.name || 'tu asistente'}* 👋\n\n¿En qué te puedo ayudar hoy?`,
        buttons: greetingButtons.slice(0, 3)
      },
      next: 'router'
    },
    {
      id: 'router',
      type: 'ROUTER',
      label: 'Determinar cómo responder',
      enabled: true,
      config: {
        useAI,
        rules: routerRules,
        defaultNext: 'rag_loop'
      }
    }
  ];

  if (hasCatalog) {
    nodes.push({
      id: 'catalog_showcase',
      type: 'SHOW_CATALOG',
      label: `Vitrina de ${itemPlural} ⭐`,
      enabled: true,
      config: {
        source: 'catalog',
        prioritizeFeatured: bot.commerceConfig?.orderFlow?.catalogPicker?.prioritizeFeatured !== false,
        pageSize: Number(bot.commerceConfig?.orderFlow?.catalogPicker?.pageSize) || 8,
        showPrice: true,
        allowFreeTextSearch: true,
        introText: `Estos son nuestros ${itemPlural} destacados de *{{bot.name}}* ⭐. Elige uno o escríbeme el nombre de lo que buscas:`
      },
      onSelect: 'action_order',
      onQuestion: 'rag_loop',
      next: 'router'
    });
  }

  if (hasAppointments) {
    nodes.push({
      id: 'services_showcase',
      type: 'SHOW_CATALOG',
      label: `Vitrina de ${servicePlural} ⭐`,
      enabled: true,
      config: {
        source: 'booking_services',
        prioritizeFeatured: bot.bookingConfig?.bookingFlow?.prioritizeFeatured !== false,
        pageSize: 8,
        showPrice: true,
        allowFreeTextSearch: true,
        introText: `Estos son nuestros ${servicePlural} destacados en *{{bot.name}}* ⭐. Elige uno o escríbeme cuál deseas:`
      },
      onSelect: 'action_booking',
      onQuestion: 'rag_loop',
      next: 'router'
    });
  } else if (!hasCatalog && hasLeadCapture) {
    nodes.push({
      id: 'services_showcase',
      type: 'SHOW_CATALOG',
      label: 'Servicios principales ⭐',
      enabled: true,
      config: {
        source: 'knowledge_services',
        prioritizeFeatured: true,
        pageSize: 8,
        showPrice: false,
        allowFreeTextSearch: true,
        introText: `Estas son las soluciones principales de *{{bot.name}}*:`
      },
      onSelect: 'action_lead',
      onQuestion: 'rag_loop',
      next: 'router'
    });
  }

  nodes.push({
    id: 'rag_loop',
    type: 'RAG_ANSWER',
    label: 'Responder dudas con RAG',
    enabled: true,
    config: {
      useKnowledgeBase: true,
      goalHint: hasCatalog
        ? `Responde con precisión usando la base de conocimiento e invita suavemente a ver el ${catalogLabel} o realizar su pedido.`
        : hasAppointments
        ? `Responde con precisión usando la base de conocimiento e invita suavemente a agendar su ${appointmentLabel}.`
        : 'Responde con precisión usando la base de conocimiento e invita suavemente a cotizar o dejar sus datos.',
      ctaButtons: ragCtaButtons.slice(0, 3)
    },
    next: 'router'
  });

  if (hasCatalog) {
    nodes.push({
      id: 'action_order',
      type: 'ACTION_MODULE',
      label: 'Tomar pedido y carrito',
      enabled: true,
      config: {
        module: 'order'
      },
      onComplete: null,
      next: 'router'
    });
  }

  if (hasAppointments) {
    nodes.push({
      id: 'action_booking',
      type: 'ACTION_MODULE',
      label: `Agendar ${appointmentLabel}`,
      enabled: true,
      config: {
        module: 'booking'
      },
      onComplete: null,
      next: 'router'
    });
  }

  if (hasLiveCommerce) {
    nodes.push({
      id: 'action_live_commerce',
      type: 'ACTION_MODULE',
      label: 'Comparador de precios / Regalos',
      enabled: true,
      config: {
        module: 'live_commerce'
      },
      next: 'router'
    });
  }

  if (hasLeadCapture) {
    nodes.push({
      id: 'action_lead',
      type: 'ACTION_MODULE',
      label: 'Capturar lead y cotización',
      enabled: true,
      config: {
        module: 'lead_capture'
      },
      onComplete: null,
      next: 'router'
    });
  }

  nodes.push({
    id: 'handoff_human',
    type: 'ACTION_MODULE',
    label: 'Escalar a asesor humano',
    enabled: true,
    config: {
      module: 'human_handoff'
    },
    next: 'router'
  });

  return {
    enabled: false,
    version: 1,
    source: 'template',
    templateKey: tpl.id || bot.template || 'lead_sales',
    startNodeId: 'trigger_in',
    nodes
  };
}

/**
 * Valida la estructura de un flujo conversacional antes de guardarlo en DynamoDB.
 */
function validateFlowDefinition(flow) {
  const errors = [];
  const warnings = [];

  if (!flow || typeof flow !== 'object') {
    return { valid: false, errors: ['El flujo debe ser un objeto válido.'], warnings, normalizedFlow: null };
  }

  const rawNodes = Array.isArray(flow.nodes) ? flow.nodes : [];
  if (rawNodes.length === 0) {
    return { valid: false, errors: ['El flujo debe contener al menos un nodo.'], warnings, normalizedFlow: null };
  }

  const idSet = new Set();
  const normalizedNodes = [];

  for (let i = 0; i < rawNodes.length; i++) {
    const n = rawNodes[i];
    if (!n || typeof n !== 'object') {
      errors.push(`El nodo en posición ${i} es inválido.`);
      continue;
    }
    const id = String(n.id || '').trim();
    const type = String(n.type || '').trim().toUpperCase();

    if (!id) {
      errors.push(`El nodo en posición ${i} no tiene id.`);
      continue;
    }
    if (idSet.has(id)) {
      errors.push(`ID de nodo duplicado: "${id}".`);
      continue;
    }
    if (!SUPPORTED_NODE_TYPES.has(type)) {
      errors.push(`Tipo de nodo no soportado en "${id}": "${type}".`);
      continue;
    }

    idSet.add(id);
    normalizedNodes.push({
      id,
      type,
      label: String(n.label || NODE_CATALOG.find((c) => c.type === type)?.label || id).trim(),
      enabled: n.enabled !== false,
      config: n.config && typeof n.config === 'object' ? n.config : {},
      ...(n.next !== undefined ? { next: n.next || null } : {}),
      ...(n.onSelect !== undefined ? { onSelect: n.onSelect || null } : {}),
      ...(n.onQuestion !== undefined ? { onQuestion: n.onQuestion || null } : {}),
      ...(n.onTrue !== undefined ? { onTrue: n.onTrue || null } : {}),
      ...(n.onFalse !== undefined ? { onFalse: n.onFalse || null } : {}),
      ...(n.onComplete !== undefined ? { onComplete: n.onComplete || null } : {}),
      ...(Array.isArray(n.branches) ? { branches: n.branches } : {})
    });
  }

  const startNodeId = String(flow.startNodeId || normalizedNodes[0]?.id || '').trim();
  if (!startNodeId || !idSet.has(startNodeId)) {
    errors.push(`startNodeId "${startNodeId}" no existe en la lista de nodos.`);
  }

  const checkRef = (sourceId, fieldName, targetId) => {
    if (!targetId) return;
    if (!idSet.has(targetId)) {
      errors.push(`El nodo "${sourceId}" apunta en "${fieldName}" a un nodo inexistente: "${targetId}".`);
    }
  };

  for (const node of normalizedNodes) {
    checkRef(node.id, 'next', node.next);
    checkRef(node.id, 'onSelect', node.onSelect);
    checkRef(node.id, 'onQuestion', node.onQuestion);
    checkRef(node.id, 'onTrue', node.onTrue);
    checkRef(node.id, 'onFalse', node.onFalse);
    checkRef(node.id, 'onComplete', node.onComplete);

    if (node.type === 'ROUTER') {
      checkRef(node.id, 'config.defaultNext', node.config?.defaultNext);
      if (Array.isArray(node.config?.rules)) {
        for (const r of node.config.rules) {
          checkRef(node.id, `rule(${r?.id || r?.label || ''})`, r?.next);
        }
      }
    }

    if (node.type === 'GREETING' && Array.isArray(node.config?.buttons)) {
      for (const b of node.config.buttons) {
        if (b?.targetNode) checkRef(node.id, `button(${b.title || b.id})`, b.targetNode);
      }
    }

    if (node.type === 'RAG_ANSWER' && Array.isArray(node.config?.ctaButtons)) {
      for (const b of node.config.ctaButtons) {
        if (b?.targetNode) checkRef(node.id, `ctaButton(${b.title || b.id})`, b.targetNode);
      }
    }

    if (Array.isArray(node.branches)) {
      for (const br of node.branches) {
        checkRef(node.id, 'branch', br?.next);
      }
    }

    if (node.type === 'RUN_PIPELINE' && !node.config?.pipelineId) {
      warnings.push(`El nodo "${node.label}" no tiene un pipelineId seleccionado todavía.`);
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
    normalizedFlow: {
      enabled: Boolean(flow.enabled),
      version: Number(flow.version) || 1,
      source: flow.source || 'custom',
      templateKey: flow.templateKey || null,
      startNodeId,
      nodes: normalizedNodes
    }
  };
}

module.exports = {
  NODE_CATALOG,
  SUPPORTED_NODE_TYPES,
  buildDefaultFlowFromBot,
  validateFlowDefinition
};
