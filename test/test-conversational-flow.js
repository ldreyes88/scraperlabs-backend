// test/test-conversational-flow.js
/**
 * Suite de pruebas funcionales E2E para el Motor de Flujos Conversacionales Declarativos.
 * Corre 100% en memoria sin tocar DynamoDB ni consumir tokens de IA.
 */
const assert = require('assert');
const ChatSessionRepository = require('../src/repositories/ChatSessionRepository');
const BotKnowledgeRepository = require('../src/repositories/BotKnowledgeRepository');
const CatalogService = require('../src/services/CatalogService');
const PipelineService = require('../src/services/PipelineService');
const BookingFlowService = require('../src/services/BookingFlowService');
const ConversationalFlowEngine = require('../src/services/orchestrator/flow/ConversationalFlowEngine');
const {
  buildDefaultFlowFromBot,
  validateFlowDefinition
} = require('../src/services/orchestrator/flow/BotFlowCompiler');
const CartStateService = require('../src/services/orchestrator/CartStateService');
const { resolveBotTemplate } = require('../src/config/botTemplates');

// Estado de sesiones en memoria
const memorySessions = new Map();
ChatSessionRepository.updateMetadata = async (sessionId, patch) => {
  const prev = memorySessions.get(sessionId) || { metadata: {} };
  const merged = { ...prev, metadata: { ...(prev.metadata || {}), ...(patch || {}) } };
  memorySessions.set(sessionId, merged);
  return merged;
};

BotKnowledgeRepository.getByBotId = async () => [
  {
    title: 'Envíos y cobertura',
    summary: 'Hacemos envíos a toda Colombia en 1 a 3 días hábiles.',
    services: ['Envíos nacionales', 'Soporte 24/7'],
    faqs: [
      {
        question: '¿Hacen envíos a Medellín y Bogotá?',
        answer: 'Sí, enviamos a Medellín, Bogotá y toda Colombia en 1 a 3 días hábiles.'
      }
    ]
  }
];

const MOCK_PRODUCTS = [
  { sku: 'SKU-1', name: 'Café Premium 500g', price: 42000, stock: 10, available: true, featured: true, priority: 10 },
  { sku: 'SKU-2', name: 'Té Verde Orgánico', price: 28000, stock: 8, available: true, featured: true, priority: 5 },
  { sku: 'SKU-3', name: 'Jabón de Turmalina', price: 19000, stock: 15, available: true, featured: false, priority: 1 },
  { sku: 'SKU-4', name: 'Collar de Turmalina', price: 95000, stock: 4, available: true, featured: false, priority: 1 }
];

CatalogService.searchProductsForBot = async (_bot, query = '') => {
  if (!query) return MOCK_PRODUCTS;
  const q = query.toLowerCase();
  return MOCK_PRODUCTS.filter((p) => p.name.toLowerCase().includes(q) || p.sku.toLowerCase() === q);
};

PipelineService.execute = async (pipelineId, input) => ({
  pipelineId,
  output: { ok: true, echoedCity: input?.city || 'desconocida', discountCode: 'VIP10' }
});

function buildBotConfig(bot) {
  const template = resolveBotTemplate(bot);
  const commerceProfile = CartStateService.buildCommerceProfile(bot, template);
  return {
    bot,
    botId: bot.botId,
    capabilities: bot.capabilities || [],
    template,
    aiConfig: bot.aiConfig || { enabled: false, mode: 'off', guardrails: {} },
    commerceProfile,
    flow: bot.flow || null,
    restrictedReply: 'Solo puedo ayudarte con temas de nuestro negocio.',
    whatsappSupportPhone: '573001112233'
  };
}

async function runTests() {
  console.log('🧪 Iniciando pruebas E2E de ConversationalFlowEngine...\n');

  // -------------------------------------------------------------------
  // TEST 1: Tienda con productos ⭐ (saludo -> vitrina ⭐ -> búsqueda de producto NO ⭐ -> pedido)
  // -------------------------------------------------------------------
  const storeBot = {
    botId: 'tienda-demo',
    name: 'Tienda Demo',
    template: 'ecommerce',
    capabilities: ['catalog'],
    aiEnabled: false,
    aiConfig: { enabled: false, mode: 'off' },
    commerceConfig: { currency: 'COP', locale: 'es-CO', currencySymbol: '$' },
    channels: { whatsapp: { enabled: true }, web: { enabled: true } }
  };
  const storeCfg = buildBotConfig(storeBot);
  const defaultStoreFlow = buildDefaultFlowFromBot(storeCfg);
  defaultStoreFlow.enabled = true;
  storeBot.flow = defaultStoreFlow;
  storeCfg.flow = defaultStoreFlow;

  const valStore = validateFlowDefinition(defaultStoreFlow);
  assert.strictEqual(valStore.valid, true, `Flujo default de tienda inválido: ${valStore.errors.join(', ')}`);

  const s1 = 'sess_store_1';
  memorySessions.set(s1, { sessionId: s1, metadata: {} });

  // Turno 1: Saludo por WhatsApp
  const t1 = await ConversationalFlowEngine.executeTurn({
    botConfig: storeCfg,
    bot: storeBot,
    botId: storeBot.botId,
    session: memorySessions.get(s1),
    sessionId: s1,
    message: 'Hola',
    history: [],
    channel: 'whatsapp'
  });
  assert.strictEqual(t1.action, 'FLOW_GREETING');
  assert(t1.interactiveOptions.items.some((i) => i.id === 'flow:goto:catalog_showcase'), 'Debe incluir botón a vitrina');
  assert(t1.flowTrace.map((x) => x.type).includes('CHANNEL_TRIGGER'), 'Trace debe incluir CHANNEL_TRIGGER');
  assert(t1.flowTrace.map((x) => x.type).includes('GREETING'), 'Trace debe incluir GREETING');

  // Turno 2: Abrir vitrina de productos -> SOLO deben salir los 2 marcados con ⭐
  const t2 = await ConversationalFlowEngine.executeTurn({
    botConfig: storeCfg,
    bot: storeBot,
    botId: storeBot.botId,
    session: memorySessions.get(s1),
    sessionId: s1,
    message: 'Ver catálogo y precios',
    history: [{ role: 'user', content: 'Hola' }],
    channel: 'whatsapp',
    metadata: { interactiveReplyId: 'flow:goto:catalog_showcase' }
  });
  assert.strictEqual(t2.action, 'FLOW_SHOW_CATALOG');
  assert.strictEqual(t2.interactiveOptions.items.length, 2, 'Solo los 2 productos ⭐ deben salir en la lista directa');
  assert(t2.reply.includes('⭐'), 'Debe incluir nota de destacados ⭐');

  // Turno 3: El cliente escribe el nombre de un producto NO marcado con ⭐ ("Jabón de Turmalina")
  const t3 = await ConversationalFlowEngine.executeTurn({
    botConfig: storeCfg,
    bot: storeBot,
    botId: storeBot.botId,
    session: memorySessions.get(s1),
    sessionId: s1,
    message: 'Jabón de Turmalina',
    history: [{ role: 'user', content: 'Hola' }],
    channel: 'whatsapp'
  });
  assert(t3.reply.includes('Jabón de Turmalina'), 'Debe encontrar producto NO ⭐ por nombre y pasar al flujo de pedido');
  assert(t3.flowTrace.some((x) => x.nodeId === 'action_order'), 'Debe haber saltado directo a action_order');
  console.log('✅ Test 1 OK: Saludo + Vitrina Productos ⭐ + Búsqueda por nombre de producto NO ⭐ -> Pedido');

  // -------------------------------------------------------------------
  // TEST 2: Barbería con servicios ⭐ (solo ⭐ en lista directa, resto por nombre -> cita)
  // -------------------------------------------------------------------
  const barberBot = {
    botId: 'barber-demo',
    name: 'Barbería Demo',
    template: 'barbershop',
    capabilities: ['appointments'],
    aiEnabled: false,
    aiConfig: { enabled: false, mode: 'off' },
    bookingConfig: {
      services: [
        { id: 'corte', name: 'Corte Clásico', price: 30000, durationMin: 30, featured: true, priority: 10 },
        { id: 'combo', name: 'Corte + Barba', price: 45000, durationMin: 45, featured: true, priority: 8 },
        { id: 'cejas', name: 'Perfilado de Cejas', price: 12000, durationMin: 15, featured: false, priority: 1 },
        { id: 'mascarilla', name: 'Mascarilla Negra', price: 25000, durationMin: 20, featured: false, priority: 1 }
      ],
      staff: [{ id: 'juan', name: 'Juan' }]
    },
    channels: { whatsapp: { enabled: true }, web: { enabled: true } }
  };
  const barberCfg = buildBotConfig(barberBot);
  const barberFlow = buildDefaultFlowFromBot(barberCfg);
  barberFlow.enabled = true;
  barberBot.flow = barberFlow;
  barberCfg.flow = barberFlow;

  // Verificar helper homologado en BookingFlowService
  const selServices = BookingFlowService.selectChatServices(barberBot.bookingConfig.services, { prioritizeFeatured: true });
  assert.strictEqual(selServices.list.length, 2, 'BookingFlowService debe listar solo los 2 servicios ⭐');
  assert.strictEqual(selServices.isFilteredByFeatured, true);

  const s2 = 'sess_barber_1';
  memorySessions.set(s2, { sessionId: s2, metadata: { flowState: { currentNodeId: 'router', greeted: true, vars: {} } } });

  // Mostrar vitrina de servicios
  const b1 = await ConversationalFlowEngine.executeTurn({
    botConfig: barberCfg,
    bot: barberBot,
    botId: barberBot.botId,
    session: memorySessions.get(s2),
    sessionId: s2,
    message: 'Ver servicios',
    channel: 'web'
  });
  assert.strictEqual(b1.action, 'FLOW_SHOW_CATALOG');
  assert.strictEqual(b1.interactiveOptions.items.length, 2, 'Solo los 2 servicios ⭐ deben aparecer en la lista directa');

  // Pedir un servicio NO marcado con ⭐ ("Mascarilla Negra")
  const b2 = await ConversationalFlowEngine.executeTurn({
    botConfig: barberCfg,
    bot: barberBot,
    botId: barberBot.botId,
    session: memorySessions.get(s2),
    sessionId: s2,
    message: 'Mascarilla Negra',
    channel: 'web'
  });
  assert(b2.reply.includes('Mascarilla Negra'), 'Debe encontrar servicio NO ⭐ por nombre y avanzar en la reserva');
  assert(b2.flowTrace.some((x) => x.nodeId === 'action_booking'), 'Debe haber continuado a action_booking');
  console.log('✅ Test 2 OK: Vitrina Servicios ⭐ + Búsqueda por nombre de servicio NO ⭐ -> Reserva');

  // -------------------------------------------------------------------
  // TEST 3: Iteración con RAG -> CTA -> Acción
  // -------------------------------------------------------------------
  const s3 = 'sess_rag_1';
  memorySessions.set(s3, { sessionId: s3, metadata: { flowState: { currentNodeId: 'router', greeted: true, vars: {} } } });

  const r1 = await ConversationalFlowEngine.executeTurn({
    botConfig: storeCfg,
    bot: storeBot,
    botId: storeBot.botId,
    session: memorySessions.get(s3),
    sessionId: s3,
    message: '¿Hacen envíos a Medellín y Bogotá?',
    channel: 'whatsapp'
  });
  assert(r1.reply.includes('Medellín'), 'RAG/FAQ debe responder la pregunta del conocimiento');
  assert.strictEqual(memorySessions.get(s3).metadata.flowState.currentNodeId, 'router', 'Tras RAG debe volver a pausar en router');
  console.log('✅ Test 3 OK: Iteración RAG -> vuelve a escuchar en Router');

  // -------------------------------------------------------------------
  // TEST 4: Flujo 100% artesanal (ASK_INPUT -> CONDITION -> RUN_PIPELINE) sin ningún if en código
  // -------------------------------------------------------------------
  const customFlow = {
    enabled: true,
    version: 1,
    startNodeId: 'trigger_in',
    nodes: [
      { id: 'trigger_in', type: 'CHANNEL_TRIGGER', label: 'Entrada', config: { channels: ['web', 'whatsapp'] }, next: 'ask_city' },
      {
        id: 'ask_city',
        type: 'ASK_INPUT',
        label: 'Preguntar ciudad',
        config: { field: 'city', inputType: 'text', question: '¿Desde qué ciudad nos escribes?' },
        next: 'check_bogota'
      },
      {
        id: 'check_bogota',
        type: 'CONDITION',
        label: '¿Es Bogotá?',
        config: { left: '{{vars.city}}', operator: '==', right: 'Bogota' },
        onTrue: 'run_vip_pipe',
        onFalse: 'ask_city'
      },
      {
        id: 'run_vip_pipe',
        type: 'RUN_PIPELINE',
        label: 'Consultar cupón VIP',
        config: {
          pipelineId: 'demo-vip-pipeline',
          isSync: true,
          outputKey: 'vip',
          inputMapping: { city: '{{vars.city}}' },
          replyTemplate: '¡Genial! Para {{vars.city}} tu cupón es *{{vars.vip.discountCode}}*.',
          waitAfterReply: true
        },
        next: null
      }
    ]
  };
  assert.strictEqual(validateFlowDefinition(customFlow).valid, true);

  const customBot = { ...storeBot, botId: 'custom-bot', flow: customFlow };
  const customCfg = buildBotConfig(customBot);
  const s4 = 'sess_custom_1';
  memorySessions.set(s4, { sessionId: s4, metadata: {} });

  const c1 = await ConversationalFlowEngine.executeTurn({
    botConfig: customCfg,
    bot: customBot,
    botId: customBot.botId,
    session: memorySessions.get(s4),
    sessionId: s4,
    message: 'Hola',
    channel: 'web'
  });
  assert(c1.reply.includes('ciudad'), 'Debe preguntar ciudad');

  const c2 = await ConversationalFlowEngine.executeTurn({
    botConfig: customCfg,
    bot: customBot,
    botId: customBot.botId,
    session: memorySessions.get(s4),
    sessionId: s4,
    message: 'Bogota',
    channel: 'web'
  });
  assert(c2.reply.includes('VIP10'), 'Debe haber ejecutado CONDITION=true y RUN_PIPELINE devolviendo VIP10');
  console.log('✅ Test 4 OK: Flujo personalizado ASK_INPUT -> CONDITION -> RUN_PIPELINE');

  // -------------------------------------------------------------------
  // TEST 5: Validador detecta nodos rotos y bots legacy sin flow.enabled devuelven null
  // -------------------------------------------------------------------
  const broken = validateFlowDefinition({
    enabled: true,
    startNodeId: 'trigger_in',
    nodes: [{ id: 'trigger_in', type: 'CHANNEL_TRIGGER', next: 'no_existe' }]
  });
  assert.strictEqual(broken.valid, false, 'El validador debe rechazar referencias inexistentes');

  const legacyCfg = buildBotConfig({ ...storeBot, flow: { enabled: false, nodes: defaultStoreFlow.nodes } });
  const legacyRes = await ConversationalFlowEngine.executeTurn({
    botConfig: legacyCfg,
    bot: legacyCfg.bot,
    botId: storeBot.botId,
    session: { metadata: {} },
    sessionId: 'sess_legacy',
    message: 'Hola',
    channel: 'web'
  });
  assert.strictEqual(legacyRes, null, 'Bots con flow.enabled=false deben caer limpiamente al flujo clásico');

  // -------------------------------------------------------------------
  // TEST 6: SEND_MESSAGE (texto + PDF/media 0 tokens) + modo borrador (useDraftFlow)
  // -------------------------------------------------------------------
  const draftFlow = {
    enabled: false,
    version: 1,
    startNodeId: 'trigger_in',
    nodes: [
      { id: 'trigger_in', type: 'CHANNEL_TRIGGER', label: 'Entrada', config: { channels: ['web', 'whatsapp'] }, next: 'send_pdf' },
      {
        id: 'send_pdf',
        type: 'SEND_MESSAGE',
        label: 'Enviar catálogo PDF',
        config: {
          message: '¡Hola! Aquí tienes nuestro catálogo actualizado de *{{bot.name}}*:',
          mediaUrl: 'https://agentylabs.com.co/catalogo.pdf',
          mediaLabel: 'Catálogo PDF',
          waitForInput: true
        },
        next: null
      }
    ]
  };
  assert.strictEqual(validateFlowDefinition(draftFlow).valid, true);
  const draftCfg = buildBotConfig({ ...storeBot, flow: { enabled: false, nodes: [] }, draftFlow });
  const s6 = 'sess_draft_1';
  memorySessions.set(s6, { sessionId: s6, metadata: {} });
  const d1 = await ConversationalFlowEngine.executeTurn({
    botConfig: draftCfg,
    bot: draftCfg.bot,
    botId: storeBot.botId,
    session: memorySessions.get(s6),
    sessionId: s6,
    message: 'Hola',
    channel: 'web',
    metadata: { useDraftFlow: true }
  });
  assert(d1.reply.includes('https://agentylabs.com.co/catalogo.pdf'), 'SEND_MESSAGE debe incluir mediaUrl');
  assert(d1.flowTrace.some((x) => x.type === 'SEND_MESSAGE'), 'Trace debe registrar SEND_MESSAGE en modo borrador');

  console.log('✅ Test 5 & 6 OK: Validación, bots legacy, SEND_MESSAGE y modo borrador (useDraftFlow)\n');
  console.log('🎉 TODAS LAS PRUEBAS E2E DEL MOTOR DE FLUJOS PASARON.');
}

runTests().catch((err) => {
  console.error('❌ Error en pruebas:', err);
  process.exit(1);
});
