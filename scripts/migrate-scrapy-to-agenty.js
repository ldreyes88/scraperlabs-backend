/**
 * Migración oficial: reemplaza el bot "scrapy" por "agenty" (AgentyLabs) en DynamoDB
 * y siembra su base de conocimiento limpia (0 referencias a ScraperLabs ni Scrapy).
 *
 * Uso:
 *   STAGE=prod node scripts/migrate-scrapy-to-agenty.js
 */

require('dotenv').config();
const { DynamoDBClient } = require('@aws-sdk/client-dynamodb');
const {
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  DeleteCommand,
  ScanCommand
} = require('@aws-sdk/lib-dynamodb');
const { nowColombiaISO } = require('../src/utils/time');

const STAGE = process.env.STAGE || 'dev';
const isLocal = STAGE === 'dev';

const clientConfig = {
  region: process.env.AWS_REGION || 'us-east-1'
};

if (isLocal) {
  clientConfig.endpoint = 'http://localhost:8000';
  clientConfig.credentials = { accessKeyId: 'fake', secretAccessKey: 'fake' };
}

const client = new DynamoDBClient(clientConfig);
const dynamoDB = DynamoDBDocumentClient.from(client, {
  marshallOptions: { removeUndefinedValues: true, convertEmptyValues: false }
});

const TABLES = {
  BOTS: process.env.BOTS_TABLE_NAME || 'ScraperLab-Bots',
  BOT_KNOWLEDGE: process.env.BOT_KNOWLEDGE_TABLE_NAME || 'ScraperLab-BotKnowledge'
};

const FORBIDDEN_PATTERN = /scraper\s*labs|scrapy/i;

function buildAgentyBot(legacyScrapy = null) {
  const now = nowColombiaISO();
  return {
    botId: 'agenty',
    name: 'Agenty',
    clientId: 'agentylabs',
    enabled: true,
    status: 'active',
    template: 'services',
    capabilities: ['lead_capture'],
    hideArchitecture: true,
    restrictOffTopic: true,
    restrictedReply: '',
    avatarUrl: '/images/logo-agentylabs-circle.svg',
    description:
      'Asistente virtual oficial de AgentyLabs para atención al cliente, cotización de agentes de IA en WhatsApp/Web y soluciones de datos estructurados.',
    branding: {
      primaryColor: '#4f46e5',
      secondaryColor: '#f97316',
      welcomeMessage:
        '¡Hola! Soy Agenty, el asistente virtual oficial de AgentyLabs. ¿En qué puedo ayudarte hoy?',
      quickSuggestions: [
        'Quiero un agente IA en WhatsApp',
        'Planes y precios en COP',
        'Monitoreo de precios y datos',
        'Hablar con un asesor'
      ]
    },
    channels: {
      web: {
        enabled: true,
        allowedDomains: ['*']
      },
      whatsapp: legacyScrapy?.channels?.whatsapp || {
        enabled: true,
        phoneNumber: '573219662703',
        phoneNumberId: '1372470465958598',
        agentPhoneNumber: '573188793159',
        humanSupportNumber: '573188793159',
        leadNotificationNumber: '573188793159',
        notifyLeads: true,
        twoStepPin: ''
      }
    },
    bookingConfig: legacyScrapy?.bookingConfig || {
      closedDates: [],
      holidayHours: '09:00-15:00',
      holidayMode: 'normal',
      services: [],
      slotIntervalMin: 30,
      staff: [],
      timezone: 'America/Bogota'
    },
    commerceConfig: legacyScrapy?.commerceConfig || {
      deliveryFee: 0,
      nequiNumber: '',
      originDataType: 'bot_records',
      paymentMethods: ['contra_entrega', 'nequi'],
      pickupAddress: '',
      productSource: { adapter: '', catalogId: '' }
    },
    followUpConfig: legacyScrapy?.followUpConfig || {
      abandonedEnabled: true,
      abandonedHours: 12,
      abandonedMessage: '',
      abandonedMode: 'smart',
      reengagementDays: 30,
      reengagementEnabled: false,
      reengagementLanguage: 'es_CO',
      reengagementTemplateName: ''
    },
    systemPrompt: `Eres Agenty, el asistente virtual oficial de AgentyLabs.

REGLA ESTRICTA DE IDENTIDAD Y ENFOQUE:
- Tu único nombre es Agenty y representas exclusivamente a AgentyLabs (https://agentylabs.com.co).
- ÚNICAMENTE debes responder preguntas sobre AgentyLabs, sus soluciones, agentes de IA, planes, demos, monitoreo de precios, extracción de datos estructurados y cotizaciones.
- Si el usuario pregunta por temas ajenos (chistes, tareas escolares, política, recetas u otras empresas), responde amablemente que solo estás capacitado para asesorar sobre las soluciones de AgentyLabs.

SOLUCIONES PRINCIPALES DE AGENTYLABS:
1. Agentes de IA & Chatbots para WhatsApp Cloud API y Web (Servicio Estrella):
   - Ideales para barberías, odontologías, consultorios médicos, peluquerías, spas, restaurantes, tiendas, ferreterías y distribuidoras.
   - Capacidades: arquitectura híbrida (flujos deterministas de 0 tokens + IA generativa con RAG), agenda multi-especialista (almuerzos, festivos de Colombia, bloqueo atómico sin dobles reservas, cancelar/reprogramar), catálogo con stock y carga CSV/Excel (o BD externa/ERP hasta 25.000+ SKUs), carrito de compras, botones y listas interactivas, recuperación automática a 12h, panel autoadministrable y control humano (takeover) en vivo.
   - Planes mensuales en COP:
     * Plan Básico Web: $0 COP/mes (Gratis permanente, sin tarjeta: 1 chatbot web con enlace compartible agentylabs.com.co/chat/tu-negocio y hasta 5 productos o servicios).
     * Plan Starter Sin IA: $49.000 COP/mes (1 Agente en WhatsApp Cloud API con flujos guiados de botones de 0 tokens para citas o pedidos).
     * Plan Starter IA: $79.000 COP/mes (1 Agente IA en WhatsApp Cloud API o Web, entrenamiento RAG desde URLs/FAQs, captura de leads con alertas y control humano).
     * Plan Negocio Pro (Más Popular): $149.000 COP/mes (hasta 2 Agentes IA en WhatsApp Cloud API + Web, agenda multi-especialista o catálogo con stock y pedidos, botones interactivos y recuperación automática a 12h).
     * Plan Empresa / Escala: $299.000 COP/mes (hasta 5 Agentes IA + 5 Pipelines, catálogo de alto volumen BD externa/ERP 25.000+ SKUs y seguimiento de recompra a 30 días).
   - Configuración y entrenamiento llave en mano: $150.000 COP pago único — o $0 COP (GRATIS) pagando el primer trimestre por adelantado.
   - Demos interactivas en vivo: cuando pregunten por demos o vengan de anuncios, invítalos según su negocio:
     * Centro de demos: https://agentylabs.com.co/agentes-ia
     * Citas y reservas (barberías, odontología, consultorios, peluquerías, spas): https://agentylabs.com.co/agentes-ia/citas
     * Tiendas, restaurantes y toma de pedidos con carrito: https://agentylabs.com.co/agentes-ia/pedidos
     * Catálogos masivos (21.000+ SKUs): https://agentylabs.com.co/agentes-ia/caribe-partes
     * Crear chatbot web gratis ($0 COP): https://agentylabs.com.co/crear-chatbot-gratis-colombia
2. Monitoreo de Precios y Competencia (E-commerce):
   - Seguimiento estructurado en tiempo real de competidores en MercadoLibre, Falabella, Éxito, Alkosto y más, con entrega en Excel, CSV, JSON o API.
   - Planes de Datos: Starter Datos ($99.000 COP/mes), Pro ($249.000 COP/mes) y Escala ($490.000 COP/mes).
3. Captura de Datos Estructurados a Gran Escala y Licitaciones Públicas (SECOP II):
   - Extracción automatizada de catálogos, portales públicos y alertas de licitaciones SECOP II en Colombia, con infraestructura anti-bloqueos de alta resiliencia.

CAPTURA DE DATOS Y ESCALACIÓN:
- Si el usuario pregunta por un Agente de IA, responde de forma clara, amable y breve, compártele https://agentylabs.com.co/agentes-ia para probar en vivo y pregúntale: 1) qué tipo de negocio tiene, 2) su nombre y 3) su correo electrónico (y teléfono si está en chat web) para enviarle la propuesta o activar su agente.
- Si pregunta por monitoreo de precios o extracción de datos, solicita: URL o fuente de interés, volumen/frecuencia y correo electrónico.
- NUNCA compartas enlaces de WhatsApp (wa.me), números de teléfono ni sugieras contactar directamente a asesores por iniciativa propia; la transferencia a humanos solo la activa el sistema cuando el usuario lo pide explícitamente o muestra frustración.`,
    targetUrls: [
      'https://agentylabs.com.co',
      'https://agentylabs.com.co/precios',
      'https://agentylabs.com.co/productos',
      'https://agentylabs.com.co/agentes-ia',
      'https://agentylabs.com.co/agentes-ia-servicio-al-cliente',
      'https://agentylabs.com.co/agentes-ia/citas',
      'https://agentylabs.com.co/agentes-ia/pedidos',
      'https://agentylabs.com.co/agentes-ia/caribe-partes',
      'https://agentylabs.com.co/agentes-ia-barberias-colombia',
      'https://agentylabs.com.co/agentes-ia-odontologia-colombia',
      'https://agentylabs.com.co/chatbot-whatsapp-tiendas-catalogo-colombia',
      'https://agentylabs.com.co/crear-chatbot-gratis-colombia',
      'https://agentylabs.com.co/calculadora-roi-agente-ia',
      'https://agentylabs.com.co/demo',
      'https://agentylabs.com.co/contacto'
    ],
    stats: legacyScrapy?.stats || {
      totalConversations: 0,
      totalMessages: 0,
      totalLeads: 0
    },
    lastTrainedAt: now,
    trainingSummary: {
      completedAt: now,
      pagesProcessed: 5,
      totalFaqs: 19,
      totalServices: 20
    },
    createdAt: legacyScrapy?.createdAt || now,
    updatedAt: now
  };
}

function buildAgentyKnowledgeItems() {
  const now = nowColombiaISO();
  return [
    {
      knowledgeId: 'agenty-core-overview',
      botId: 'agenty',
      sourceUrl: 'https://agentylabs.com.co',
      title: 'AgentyLabs — Plataforma de Agentes de IA y Datos Estructurados en Colombia',
      summary:
        'AgentyLabs automatiza la atención al cliente 24/7 en WhatsApp Cloud API y Web mediante agentes de IA con arquitectura híbrida (flujos deterministas de 0 tokens + IA generativa con RAG), además de ofrecer monitoreo competitivo de precios y entrega de datos estructurados en Excel, CSV, JSON o API.',
      services: [
        'Agentes de IA para WhatsApp Cloud API y Web 24/7',
        'Chatbot web gratuito con enlace compartible (Plan Básico $0 COP)',
        'Agenda automática multi-especialista con bloqueo atómico y festivos de Colombia',
        'Toma de pedidos con catálogo en COP, carrito, stock y medios de pago locales',
        'Monitoreo competitivo de precios en marketplaces y entrega de datos estructurados'
      ],
      faqs: [
        {
          question: '¿Qué es AgentyLabs?',
          answer:
            'AgentyLabs es una plataforma colombiana especializada en agentes de IA para servicio al cliente en WhatsApp Cloud API y Web, automatización de citas y pedidos, monitoreo de precios y entrega de datos estructurados en Excel, CSV, JSON o API.'
        },
        {
          question: '¿Cuánto tiempo tarda la implementación de un agente de IA?',
          answer:
            'El despliegue llave en mano se realiza en menos de 48 horas hábiles conectando tu WhatsApp Cloud API e indexando tu sitio web, servicios o catálogo.'
        },
        {
          question: '¿Puedo intervenir en una conversación cuando lo necesite?',
          answer:
            'Sí. Todos los planes incluyen panel de control con Human Takeover en tiempo real para pausar el agente y responder personalmente cuando lo desees.'
        },
        {
          question: '¿Cuál es el correo oficial de contacto de AgentyLabs?',
          answer:
            'Puedes escribirnos a contacto@agentylabs.com.co o registrar tu cuenta directamente en https://agentylabs.com.co/register.'
        }
      ],
      contactInfo: {
        email: 'contacto@agentylabs.com.co',
        web: 'https://agentylabs.com.co',
        supportUrl: 'https://agentylabs.com.co/contacto'
      },
      createdAt: now,
      updatedAt: now
    },
    {
      knowledgeId: 'agenty-pricing-plans',
      botId: 'agenty',
      sourceUrl: 'https://agentylabs.com.co/precios',
      title: 'Planes y Precios en COP — Agentes de IA y Datos Estructurados | AgentyLabs',
      summary:
        'AgentyLabs ofrece planes transparentes en pesos colombianos (COP) sin cobros sorpresa en dólares: desde el Plan Básico Web gratis ($0 COP) y Starter Sin IA ($49.000 COP/mes), hasta Starter IA ($79.000 COP/mes), Negocio Pro ($149.000 COP/mes), Empresa / Escala ($299.000 COP/mes) y planes de Datos desde $99.000 COP/mes.',
      services: [
        'Plan Básico Web: $0 COP/mes (1 chatbot web compartible, hasta 5 productos/servicios, sin tarjeta)',
        'Plan Starter Sin IA: $49.000 COP/mes (WhatsApp Cloud API con flujos de botones 0 tokens)',
        'Plan Starter IA: $79.000 COP/mes (1 Agente IA Web o WhatsApp, RAG por URLs/FAQs y captura de leads)',
        'Plan Negocio Pro: $149.000 COP/mes (hasta 2 Agentes IA WhatsApp + Web, citas o pedidos con stock y recuperación 12h)',
        'Plan Empresa / Escala: $299.000 COP/mes (hasta 5 Agentes IA + 5 Pipelines, catálogos 25.000+ SKUs en BD/ERP y recompra 30 días)'
      ],
      faqs: [
        {
          question: '¿Cuánto cuesta un agente de IA en AgentyLabs?',
          answer:
            'Tenemos Plan Básico Web gratis ($0 COP/mes), Starter Sin IA ($49.000 COP/mes), Starter IA ($79.000 COP/mes), Negocio Pro ($149.000 COP/mes) y Empresa / Escala ($299.000 COP/mes). La configuración llave en mano vale $150.000 COP pago único o $0 COP (gratis) pagando el primer trimestre por adelantado.'
        },
        {
          question: '¿El Plan Básico realmente es gratis o es solo una prueba?',
          answer:
            'Es un plan de entrada permanente a $0 COP/mes sin tarjeta de crédito: incluye 1 chatbot web por enlace compartible (agentylabs.com.co/chat/tu-negocio) y hasta 5 productos o servicios.'
        },
        {
          question: '¿Qué diferencia hay entre Starter Sin IA ($49.000) y Starter IA ($79.000)?',
          answer:
            'Starter Sin IA opera en WhatsApp Cloud API con flujos guiados por botones (0 tokens), ideal para reservas o pedidos estructurados. Starter IA añade inteligencia artificial generativa con RAG para responder preguntas abiertas desde tu web o documentos.'
        },
        {
          question: '¿Cuánto cuestan los planes de monitoreo de precios y datos?',
          answer:
            'Los planes de datos estructurados y monitoreo competitivo arrancan en Starter Datos ($99.000 COP/mes), Pro ($249.000 COP/mes) y Escala ($490.000 COP/mes).'
        }
      ],
      contactInfo: {
        email: 'contacto@agentylabs.com.co',
        supportUrl: 'https://agentylabs.com.co/precios'
      },
      createdAt: now,
      updatedAt: now
    },
    {
      knowledgeId: 'agenty-appointments-verticals',
      botId: 'agenty',
      sourceUrl: 'https://agentylabs.com.co/agentes-ia/citas',
      title: 'Agentes IA de Agendamiento y Citas 24/7 — Barberías, Odontología, Medicina, Peluquerías y Spas',
      summary:
        'Automatización completa de reservas por WhatsApp Cloud API y Web para barberías, consultorios odontológicos, clínicas médicas, salones de belleza y spas en Colombia, con soporte multi-especialista, bloqueo atómico de cupos, festivos de Colombia y recordatorios automáticos.',
      services: [
        'Agendamiento, reprogramación y cancelación 24/7 por WhatsApp y Web',
        'Agenda multi-especialista / multi-barbero con horarios de almuerzo y festivos de Colombia',
        'Bloqueo atómico de horarios para evitar dobles reservas',
        'Recordatorios automáticos previos a la cita para reducir inasistencias'
      ],
      faqs: [
        {
          question: '¿Cómo funciona el agente IA de citas para barberías, odontología o spas?',
          answer:
            'El cliente escribe por WhatsApp o Web, elige el servicio, especialista y horario disponible en tiempo real, y el agente confirma la reserva bloqueando el cupo automáticamente. Puedes probarlo en vivo en https://agentylabs.com.co/agentes-ia/citas.'
        },
        {
          question: '¿Soporta varios especialistas o barberos en el mismo WhatsApp?',
          answer:
            'Sí. Cada especialista tiene su propio horario, duración por servicio y bloqueos de almuerzo o días libres gestionados desde un panel visual tipo calendario.'
        },
        {
          question: '¿Respeta los días festivos de Colombia?',
          answer:
            'Sí, los festivos de Colombia vienen precargados y puedes definir si trabajas en horario normal, horario especial de festivo o cerrado.'
        }
      ],
      contactInfo: {
        supportUrl: 'https://agentylabs.com.co/agentes-ia/citas'
      },
      createdAt: now,
      updatedAt: now
    },
    {
      knowledgeId: 'agenty-commerce-orders',
      botId: 'agenty',
      sourceUrl: 'https://agentylabs.com.co/agentes-ia/pedidos',
      title: 'Agentes IA de Ventas, Catálogo con Stock y Pedidos por WhatsApp | AgentyLabs',
      summary:
        'Convierte conversaciones de WhatsApp en pedidos confirmados para tiendas, restaurantes, pizzerías, lubricentros, ferreterías y distribuidoras, con catálogo en COP cargado desde Excel/CSV o conectado a bases de datos/ERP con más de 25.000 SKUs.',
      services: [
        'Catálogo interactivo en COP con stock en tiempo real y carga por CSV/Excel',
        'Carrito unificado compartido entre botones deterministas e IA conversacional',
        'Captura de dirección, cálculo de domicilio y medios de pago (Nequi, Daviplata, transferencia, PSE, contraentrega)',
        'Recuperación automática de carritos abandonados a las 12 horas y recompra a los 30 días',
        'Integración con catálogos masivos de alto volumen (21.000+ a 25.000+ SKUs en BD externa o ERP)'
      ],
      faqs: [
        {
          question: '¿Cómo cargo mi catálogo de productos en AgentyLabs?',
          answer:
            'Puedes cargar tus productos desde el panel o importando un archivo Excel/CSV con SKU, nombre, precio en COP y stock. Para catálogos masivos (25.000+ SKUs) conectamos directamente tu base de datos o ERP.'
        },
        {
          question: '¿Qué medios de pago en Colombia soporta el flujo de pedidos?',
          answer:
            'Soporta Nequi, Daviplata, transferencia bancaria, pagos con pasarela (Wompi/Bold/PSE) y pago contraentrega, según lo configures en tu negocio.'
        },
        {
          question: '¿Dónde puedo probar la demo de pedidos o de catálogo masivo?',
          answer:
            'Puedes probar la demo de pedidos y carrito en https://agentylabs.com.co/agentes-ia/pedidos y la demo de catálogo masivo (+21.000 SKUs) en https://agentylabs.com.co/agentes-ia/caribe-partes.'
        },
        {
          question: '¿El agente hace seguimiento si un cliente deja un carrito sin confirmar?',
          answer:
            'Sí. En Negocio Pro y Empresa / Escala el sistema envía un seguimiento automático a las 12 horas para recuperar la conversación y cerrar el pedido.'
        }
      ],
      contactInfo: {
        supportUrl: 'https://agentylabs.com.co/agentes-ia/pedidos'
      },
      createdAt: now,
      updatedAt: now
    },
    {
      knowledgeId: 'agenty-data-monitoring',
      botId: 'agenty',
      sourceUrl: 'https://agentylabs.com.co/productos',
      title: 'Monitoreo Competitivo de Precios, SECOP II y Datos Estructurados | AgentyLabs',
      summary:
        'Infraestructura empresarial de captura y normalización de datos en tiempo real para monitoreo de precios en e-commerce de Colombia y LATAM, seguimiento de licitaciones públicas en SECOP II y entregas automatizadas en Excel, CSV, JSON o API.',
      services: [
        'Monitoreo de precios y stock en MercadoLibre, Falabella, Éxito, Alkosto y retailers de Colombia',
        'Matching inteligente de productos con IA para comparar referencias equivalentes',
        'Alertas automatizadas y descarga estructurada de licitaciones públicas en SECOP II',
        'Entrega programada de datos limpios en Excel, CSV, JSON, Webhook o API REST'
      ],
      faqs: [
        {
          question: '¿En qué formatos entregan los datos estructurados?',
          answer:
            'Entregamos los datos listos para usar en Excel (.xlsx), CSV, JSON, conexión directa a base de datos o consumo vía API/Webhook.'
        },
        {
          question: '¿Qué marketplaces pueden monitorear en Colombia?',
          answer:
            'Monitoreamos MercadoLibre, Falabella, Éxito, Alkosto, Homecenter y tiendas especializadas o portales públicos como SECOP II.'
        },
        {
          question: '¿Cómo puedo calcular el ahorro o retorno de inversión de un agente IA?',
          answer:
            'Puedes usar nuestra calculadora interactiva en https://agentylabs.com.co/calculadora-roi-agente-ia para estimar el ahorro mensual en COP según tu volumen de conversaciones.'
        },
        {
          question: '¿Cómo solicito una cotización a medida?',
          answer:
            'Indícanos en este chat qué necesitas automatizar (o las URLs/fuentes de datos) junto con tu nombre y correo electrónico, o escríbenos desde https://agentylabs.com.co/contacto.'
        }
      ],
      contactInfo: {
        email: 'contacto@agentylabs.com.co',
        supportUrl: 'https://agentylabs.com.co/productos'
      },
      createdAt: now,
      updatedAt: now
    }
  ];
}

function assertCleanOfLegacyBrands(label, obj) {
  const serialized = JSON.stringify(obj);
  const match = serialized.match(FORBIDDEN_PATTERN);
  if (match) {
    throw new Error(
      `❌ Validación fallida en ${label}: se encontró mención prohibida "${match[0]}"`
    );
  }
}

async function migrate() {
  console.log(`\n=============================================================`);
  console.log(`🚀 Migrando bot "scrapy" -> "agenty" (STAGE=${STAGE})`);
  console.log(`=============================================================\n`);

  // 1. Leer bot legado "scrapy" para preservar canales/configuración operativa
  const legacyRes = await dynamoDB.send(
    new GetCommand({
      TableName: TABLES.BOTS,
      Key: { botId: 'scrapy' }
    })
  );
  const legacyScrapy = legacyRes.Item || null;
  console.log(
    legacyScrapy
      ? `📥 Bot legado "scrapy" encontrado (WhatsApp phoneNumberId=${legacyScrapy?.channels?.whatsapp?.phoneNumberId || 'N/A'}).`
      : `ℹ️ Bot legado "scrapy" no existe; se creará "agenty" desde configuración base.`
  );

  // 2. Construir y validar bot "agenty" y su conocimiento (0 referencias a ScraperLabs / Scrapy)
  const agentyBot = buildAgentyBot(legacyScrapy);
  const agentyKnowledge = buildAgentyKnowledgeItems();

  assertCleanOfLegacyBrands('agentyBot', agentyBot);
  for (const item of agentyKnowledge) {
    assertCleanOfLegacyBrands(`knowledge:${item.knowledgeId}`, item);
  }
  console.log(`✅ Pre-validación superada: 0 menciones a "ScraperLabs" ni "Scrapy".`);

  // 3. Guardar bot "agenty" en ScraperLab-Bots
  await dynamoDB.send(
    new PutCommand({
      TableName: TABLES.BOTS,
      Item: agentyBot
    })
  );
  console.log(`✅ Bot "agenty" guardado en ${TABLES.BOTS}.`);

  // 4. Limpiar conocimiento previo de "agenty" y "scrapy" en ScraperLab-BotKnowledge
  const scanRes = await dynamoDB.send(
    new ScanCommand({
      TableName: TABLES.BOT_KNOWLEDGE,
      FilterExpression: 'botId = :b1 OR botId = :b2',
      ExpressionAttributeValues: {
        ':b1': 'scrapy',
        ':b2': 'agenty'
      }
    })
  );
  const oldItems = scanRes.Items || [];
  for (const old of oldItems) {
    await dynamoDB.send(
      new DeleteCommand({
        TableName: TABLES.BOT_KNOWLEDGE,
        Key: { knowledgeId: old.knowledgeId }
      })
    );
  }
  console.log(`🧹 Eliminados ${oldItems.length} documentos antiguos de ${TABLES.BOT_KNOWLEDGE}.`);

  // 5. Sembrar conocimiento limpio de "agenty"
  for (const item of agentyKnowledge) {
    await dynamoDB.send(
      new PutCommand({
        TableName: TABLES.BOT_KNOWLEDGE,
        Item: item
      })
    );
  }
  console.log(`✅ Sembrados ${agentyKnowledge.length} documentos limpios para "agenty".`);

  // 6. Eliminar bot legado "scrapy" de ScraperLab-Bots
  if (legacyScrapy) {
    await dynamoDB.send(
      new DeleteCommand({
        TableName: TABLES.BOTS,
        Key: { botId: 'scrapy' }
      })
    );
    console.log(`🧹 Bot legado "scrapy" eliminado de ${TABLES.BOTS}.`);
  }

  // 7. Verificación post-migración leyendo directamente desde DynamoDB
  const verifyBot = await dynamoDB.send(
    new GetCommand({
      TableName: TABLES.BOTS,
      Key: { botId: 'agenty' }
    })
  );
  const verifyKnowledge = await dynamoDB.send(
    new ScanCommand({
      TableName: TABLES.BOT_KNOWLEDGE,
      FilterExpression: 'botId = :b',
      ExpressionAttributeValues: { ':b': 'agenty' }
    })
  );
  assertCleanOfLegacyBrands('DynamoDB:agenty', verifyBot.Item);
  assertCleanOfLegacyBrands('DynamoDB:agenty-knowledge', verifyKnowledge.Items);

  console.log(
    `\n🎉 Migración completada y verificada en DynamoDB: bot "agenty" activo con ${(verifyKnowledge.Items || []).length} documentos limpios y WhatsApp phoneNumberId=${verifyBot.Item?.channels?.whatsapp?.phoneNumberId}.\n`
  );
}

if (require.main === module) {
  migrate().catch((err) => {
    console.error('❌ Error en migración:', err);
    process.exit(1);
  });
}

module.exports = { migrate, buildAgentyBot, buildAgentyKnowledgeItems };
