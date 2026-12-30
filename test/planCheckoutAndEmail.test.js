// test/planCheckoutAndEmail.test.js
/**
 * Prueba funcional E2E del flujo Dual-Web de Pagos + Webhooks + Correo Multi-Marca (AgentyLabs / ScraperLabs):
 * 1. `POST /api/payments/plan-checkout` desde `agentylabs-web` (sin `redirectUrl` explícito) -> valida `redirectUrl` hacia `agentylabs.com.co`
 * 2. Webhook Wompi firmado criptográficamente (SHA-256) -> verifica firma, idempotencia, activación de plan, aprovisionamiento de empresa y envío de correo con marca `agentylabs`
 * 3. Reintento duplicado del mismo webhook -> idempotencia (`duplicate: true`) sin doble correo ni doble activación
 * 4. Webhook Bold firmado criptográficamente (HMAC-SHA256) -> verifica firma y marca `agentylabs` usando `AGENTYLABS_EMAIL_FROM`
 * 5. Validación de fallback seguro de remitente (`notificaciones@mail.scraperlabs.com.co`) cuando `AGENTYLABS_EMAIL_FROM` no está configurado
 */
const assert = require('assert');
const crypto = require('crypto');

const PaymentRepository = require('../src/repositories/PaymentRepository');
const PaymentStrategyFactory = require('../src/strategies/payment/PaymentStrategyFactory');
const UserService = require('../src/services/UserService');
const ClientService = require('../src/services/ClientService');
const EmailService = require('../src/services/EmailService');
const EmailSuppressionRepository = require('../src/repositories/EmailSuppressionRepository');
const EmailStrategyFactory = require('../src/strategies/email/EmailStrategyFactory');
const ClientRepository = require('../src/repositories/ClientRepository');
const paymentsHandler = require('../src/handlers/payments');

function createMockRes() {
  const res = {
    statusCode: 200,
    payload: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(data) {
      this.payload = data;
      return this;
    }
  };
  return res;
}

async function run() {
  // In-memory state for deterministic E2E without touching prod DynamoDB/SES
  const intents = new Map();
  const webhookClaims = new Set();
  const updatedUsers = [];
  const provisionedClients = [];
  const sentEmails = [];
  const createdGatewayPayloads = [];

  const mockUsers = {
    'usr-agenty-001': {
      userId: 'usr-agenty-001',
      email: 'cliente@empresa-agenty.co',
      name: 'Cliente AgentyLabs',
      plan: 'free',
      clientIds: []
    },
    'usr-agenty-002': {
      userId: 'usr-agenty-002',
      email: 'bold-cliente@empresa-agenty.co',
      name: 'Cliente Bold',
      plan: 'free',
      clientIds: []
    }
  };

  // Stub repositories & external gateway/SES transport while keeping all business logic, crypto verification, DomainEventBus, listeners, and email rendering 100% real
  PaymentRepository.createIntent = async (record) => {
    const saved = { ...record, status: record.status || 'pending' };
    intents.set(saved.paymentId, saved);
    if (saved.providerRef) intents.set(saved.providerRef, saved);
    return saved;
  };
  PaymentRepository.getById = async (id) => intents.get(id) || null;
  PaymentRepository.findByProviderRef = async (_provider, ref) => intents.get(ref) || null;
  PaymentRepository.claimWebhookEvent = async (provider, eventId) => {
    const key = `${provider}#${eventId}`;
    if (webhookClaims.has(key)) return false;
    webhookClaims.add(key);
    return true;
  };
  PaymentRepository.updateStatus = async (paymentId, patch = {}) => {
    const existing = intents.get(paymentId);
    const updated = { ...existing, ...patch };
    intents.set(paymentId, updated);
    if (updated.providerRef) intents.set(updated.providerRef, updated);
    return updated;
  };

  UserService.getUserById = async (userId) => mockUsers[userId] || null;
  UserService.updateUser = async (userId, updates) => {
    updatedUsers.push({ userId, updates });
    mockUsers[userId] = { ...mockUsers[userId], ...updates };
    return mockUsers[userId];
  };

  ClientService.ensureEnterpriseClientForUser = async (email, name) => {
    provisionedClients.push({ email, name });
    return { clientId: email };
  };

  ClientRepository.getClientById = async () => null;
  EmailSuppressionRepository.isSuppressed = async () => ({ suppressed: false });

  // Capture rendered email payloads right at the strategy boundary
  EmailStrategyFactory.resolve = () => ({
    providerName: 'ses',
    async sendEmail(payload) {
      sentEmails.push(payload);
      return { success: true, provider: 'ses', messageId: `mock-ses-${sentEmails.length}` };
    }
  });

  // Intercept HTTP calls to Wompi/Bold APIs while keeping real verifyWebhook / parseWebhookEvent
  const wompiStrategy = PaymentStrategyFactory.resolve('wompi');
  const boldStrategy = PaymentStrategyFactory.resolve('bold');

  process.env.WOMPI_PRIVATE_KEY = 'prv_test_agenty_123456789';
  process.env.WOMPI_EVENTS_SECRET = 'test_wompi_events_secret';
  process.env.BOLD_API_KEY = 'bold_test_api_key_123456';
  process.env.BOLD_WEBHOOK_SECRET = 'test_bold_webhook_secret';
  process.env.PLATFORM_PAYMENT_REDIRECT_URL = 'https://scraperlabs.com.co/admin/profile?payment=success';
  process.env.SCRAPERLABS_EMAIL_FROM = 'notificaciones@mail.scraperlabs.com.co';
  delete process.env.AGENTYLABS_EMAIL_FROM;

  wompiStrategy.createPaymentLink = async (intent) => {
    createdGatewayPayloads.push({ provider: 'wompi', redirectUrl: intent.redirectUrl, intent });
    return {
      provider: 'wompi',
      providerRef: `wlink_${intent.paymentId}`,
      paymentUrl: `https://checkout.wompi.co/l/wlink_${intent.paymentId}`,
      status: 'pending'
    };
  };

  boldStrategy.createPaymentLink = async (intent) => {
    createdGatewayPayloads.push({ provider: 'bold', redirectUrl: intent.redirectUrl, intent });
    return {
      provider: 'bold',
      providerRef: `blink_${intent.paymentId}`,
      paymentUrl: `https://checkout.bold.co/payment/blink_${intent.paymentId}`,
      status: 'pending'
    };
  };

  // =========================================================================
  // CASE 1: Checkout desde agentylabs-web (sin redirectUrl explícito) + Wompi
  // =========================================================================
  const checkoutReq1 = {
    user: { userId: 'usr-agenty-001', email: 'cliente@empresa-agenty.co', name: 'Cliente AgentyLabs' },
    headers: { 'x-site-id': 'agentylabs', origin: 'https://agentylabs.com.co' },
    body: { plan: 'starter', provider: 'wompi', billingCycle: 'monthly' }
  };
  const checkoutRes1 = createMockRes();
  await paymentsHandler.createPlanCheckout(checkoutReq1, checkoutRes1, (err) => {
    throw err;
  });

  assert.strictEqual(checkoutRes1.statusCode, 201);
  assert.strictEqual(checkoutRes1.payload.success, true);
  assert.strictEqual(checkoutRes1.payload.data.originChannel, 'agentylabs-web');
  assert.strictEqual(
    createdGatewayPayloads[0].redirectUrl,
    'https://agentylabs.com.co/admin/profile?payment=return&plan=starter',
    'El redirectUrl por defecto para agentylabs-web debe apuntar a agentylabs.com.co y no a scraperlabs.com.co'
  );

  const paymentId1 = checkoutRes1.payload.data.paymentId;
  const wompiLinkId = `wlink_${paymentId1}`;

  // Firmar webhook Wompi con SHA-256 real
  const wompiTimestamp = 1798600000;
  const wompiTx = {
    id: 'tx-wompi-9991',
    status: 'APPROVED',
    amount_in_cents: checkoutRes1.payload.data.amount * 100,
    currency: 'COP',
    payment_link_id: wompiLinkId,
    payment_method_type: 'PSE'
  };
  const wompiConcat = `${wompiTx.id}${wompiTx.status}${wompiTx.amount_in_cents}${wompiTimestamp}${process.env.WOMPI_EVENTS_SECRET}`;
  const wompiChecksum = crypto.createHash('sha256').update(wompiConcat).digest('hex');

  const wompiWebhookBody = {
    event: 'transaction.updated',
    timestamp: wompiTimestamp,
    data: { transaction: wompiTx },
    signature: {
      properties: ['transaction.id', 'transaction.status', 'transaction.amount_in_cents'],
      checksum: wompiChecksum
    }
  };

  const webhookRes1 = createMockRes();
  await paymentsHandler.handleWebhook(
    {
      params: { provider: 'wompi' },
      headers: { 'x-event-checksum': wompiChecksum },
      rawBody: JSON.stringify(wompiWebhookBody),
      body: wompiWebhookBody
    },
    webhookRes1,
    (err) => {
      throw err;
    }
  );

  assert.strictEqual(webhookRes1.statusCode, 200);
  assert.strictEqual(webhookRes1.payload.data.status, 'approved');
  assert.strictEqual(updatedUsers.length, 1);
  assert.strictEqual(updatedUsers[0].updates.plan, 'starter');
  assert.strictEqual(updatedUsers[0].updates.lastPaymentChannel, 'agentylabs-web');
  assert.strictEqual(provisionedClients.length, 1);
  assert.strictEqual(sentEmails.length, 1);
  assert.strictEqual(
    sentEmails[0].from,
    'AgentyLabs <notificaciones@mail.scraperlabs.com.co>',
    'Sin AGENTYLABS_EMAIL_FROM, debe usar fallback seguro a SCRAPERLABS_EMAIL_FROM con nombre AgentyLabs'
  );
  assert.ok(sentEmails[0].html.includes('https://agentylabs.com.co/admin/profile?payment=success&amp;plan=starter'));

  // Reintento duplicado (idempotencia)
  const webhookDupRes = createMockRes();
  await paymentsHandler.handleWebhook(
    {
      params: { provider: 'wompi' },
      headers: { 'x-event-checksum': wompiChecksum },
      rawBody: JSON.stringify(wompiWebhookBody),
      body: wompiWebhookBody
    },
    webhookDupRes,
    (err) => {
      throw err;
    }
  );
  assert.strictEqual(webhookDupRes.payload.data.duplicate, true);
  assert.strictEqual(sentEmails.length, 1, 'Webhook duplicado no debe enviar un segundo correo');

  // =========================================================================
  // CASE 2: AGENTYLABS_EMAIL_FROM configurado + Checkout y Webhook Bold
  // =========================================================================
  process.env.AGENTYLABS_EMAIL_FROM = 'notificaciones@mail.agentylabs.com.co';
  process.env.SES_CONFIG_SET_AGENTYLABS = 'agentylabs-transactional';
  // Re-cargar brands.js con la nueva env var para simular Lambda desplegada con AGENTYLABS_EMAIL_FROM
  delete require.cache[require.resolve('../src/templates/email/brands')];
  const freshBrands = require('../src/templates/email/brands');
  const agentyProfile = freshBrands.getBrandProfile('agentylabs');
  assert.strictEqual(agentyProfile.fromEmail, 'notificaciones@mail.agentylabs.com.co');
  assert.strictEqual(agentyProfile.configurationSet, 'agentylabs-transactional');

  // Parchear resolveBrand para verificar despacho con el perfil nuevo
  const origResolveBrand = EmailService.resolveBrand.bind(EmailService);
  EmailService.resolveBrand = async (brandId) => freshBrands.getBrandProfile(brandId);

  const checkoutReq2 = {
    user: { userId: 'usr-agenty-002', email: 'bold-cliente@empresa-agenty.co', name: 'Cliente Bold' },
    headers: { 'x-site-id': 'agentylabs', origin: 'https://agentylabs.com.co' },
    body: {
      plan: 'pro',
      provider: 'bold',
      originChannel: 'agentylabs-web',
      redirectUrl: 'https://agentylabs.com.co/admin/profile?payment=return&plan=pro'
    }
  };
  const checkoutRes2 = createMockRes();
  await paymentsHandler.createPlanCheckout(checkoutReq2, checkoutRes2, (err) => {
    throw err;
  });

  const paymentId2 = checkoutRes2.payload.data.paymentId;
  const boldBody = {
    id: 'evt-bold-2026-01',
    type: 'SALE_APPROVED',
    subject: 'bold-tx-555',
    data: {
      payment_link: `blink_${paymentId2}`,
      payment_method: 'CARD',
      amount: { total: checkoutRes2.payload.data.amount, currency: 'COP' },
      metadata: { reference: paymentId2 }
    }
  };
  const boldRaw = JSON.stringify(boldBody);
  const boldSig = crypto
    .createHmac('sha256', process.env.BOLD_WEBHOOK_SECRET)
    .update(Buffer.from(boldRaw, 'utf8').toString('base64'))
    .digest('hex');

  const webhookRes2 = createMockRes();
  await paymentsHandler.handleWebhook(
    {
      params: { provider: 'bold' },
      headers: { 'x-bold-signature': boldSig },
      rawBody: boldRaw,
      body: boldBody
    },
    webhookRes2,
    (err) => {
      throw err;
    }
  );

  EmailService.resolveBrand = origResolveBrand;

  assert.strictEqual(webhookRes2.statusCode, 200);
  assert.strictEqual(webhookRes2.payload.data.status, 'approved');
  assert.strictEqual(sentEmails.length, 2);
  assert.strictEqual(sentEmails[1].from, 'AgentyLabs <notificaciones@mail.agentylabs.com.co>');
  assert.strictEqual(sentEmails[1].configurationSet, 'agentylabs-transactional');
  assert.strictEqual(sentEmails[1].tags.originChannel, 'agentylabs-web');

  console.log('✅ E2E Pagos + Webhooks (Wompi SHA-256 & Bold HMAC-SHA256) + Email AgentyLabs: TODOS LOS CHECKS PASARON');
}

run().catch((err) => {
  console.error('❌ Falló E2E:', err);
  process.exit(1);
});
