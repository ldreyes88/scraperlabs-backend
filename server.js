require('dotenv').config();
const express = require('express');
const cors = require('cors');

const errorHandler = require('./src/middleware/errorHandler');
const { verifyToken, requireRole, verifyAuth } = require('./src/middleware/auth');
const { resolveTenant } = require('./src/middleware/tenant');

// Importar handlers
const scraperHandler = require('./src/handlers/scraper');
const providersHandler = require('./src/handlers/providers');
const domainsHandler = require('./src/handlers/domains');
const processHandler = require('./src/handlers/process');
const authHandler = require('./src/handlers/auth');
const usersHandler = require('./src/handlers/users');
const clientsHandler = require('./src/handlers/clients');
const pipelinesHandler = require('./src/handlers/pipelines');
const nodesHandler = require('./src/handlers/nodes');
const botsHandler = require('./src/handlers/bots');
const botOperationsHandler = require('./src/handlers/botOperations');
const chatHandler = require('./src/handlers/chat');
const whatsappHandler = require('./src/handlers/whatsapp');
const aiEnrichHandler = require('./src/handlers/ai-enrich');
const agentTasksHandler = require('./src/handlers/agentTasks');
const analyticsHandler = require('./src/handlers/analytics');
const aiUsageHandler = require('./src/handlers/aiUsage');
const emailsHandler = require('./src/handlers/emails');
const matchHandler = require('./src/handlers/match');
const paymentsHandler = require('./src/handlers/payments');

const app = express();

// Middleware de CORS configurado para producción y desarrollo
const whitelist = [
  'https://scraperlabs.com.co',
  'https://www.scraperlabs.com.co',
  'https://scraperlab.com.co',
  'https://www.scraperlab.com.co',
  'https://agentylabs.com.co',
  'https://www.agentylabs.com.co',
  'http://localhost:5173', // Vite default dev port
  'http://localhost:3000', // Next.js default dev port
  'http://localhost:3001', // ScraperLabs Web local port
  'http://localhost:3002', // Oferty Backend local port
  'http://localhost:3003', // Oferty Web local port
  'http://localhost:3006'  // AgentyLabs Web local port
];

const corsOptions = {
  origin: function (origin, callback) {
    // Permitir peticiones sin origin (como apps móviles o curl)
    if (!origin) return callback(null, true);
    
    if (whitelist.indexOf(origin) !== -1 || process.env.NODE_ENV === 'development') {
      callback(null, true);
    } else {
      console.warn(`CORS bloqueado para el origen: ${origin}`);
      callback(new Error('No permitido por CORS'));
    }
  },
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'X-Api-Key', 'X-Site-Id'],
  credentials: true,
  optionsSuccessStatus: 200
};

app.use(cors(corsOptions));
app.use(
  express.json({
    limit: '10mb',
    verify: (req, _res, buf) => {
      req.rawBody = buf.toString('utf8');
    }
  })
);
app.use(express.text({ type: 'text/plain', limit: '2mb' }));
app.use(express.urlencoded({ extended: true }));

// Health check
app.get('/health', (req, res) => {
  res.json({ 
    status: 'ok', 
    service: 'scraperlabs-backend',
    stage: process.env.STAGE,
    timestamp: new Date().toISOString()
  });
});

// Routes

// 🔐 Auth endpoints (públicos)
app.post('/api/auth/signup', authHandler.signup);
app.post('/api/auth/login', authHandler.login);
app.post('/api/auth/refresh', authHandler.refresh);
app.post('/api/auth/forgot-password', authHandler.forgotPassword);
app.post('/api/auth/reset-password', authHandler.resetPassword);
app.get('/api/auth/oauth/url', authHandler.getOAuthUrl);
app.post('/api/auth/oauth/callback', authHandler.oauthCallback);

// 🔐 Auth endpoints (protegidos)
app.get('/api/auth/me', verifyAuth, authHandler.me); // JWT o API key (usado por clientes externos como oferty)
app.post('/api/auth/logout', verifyToken, authHandler.logout);
app.post('/api/auth/change-password', verifyToken, authHandler.changePassword);
app.put('/api/auth/plan', verifyToken, authHandler.updateMyPlan);

// 👥 Users endpoints (solo admin)
app.get('/api/users', verifyToken, requireRole(['admin']), usersHandler.getAllUsers);
app.get('/api/users/stats', verifyToken, requireRole(['admin']), usersHandler.getUserStats);
app.get('/api/users/:userId', verifyToken, requireRole(['admin']), usersHandler.getUser);
app.post('/api/users', verifyToken, requireRole(['admin']), usersHandler.createUser);
app.put('/api/users/:userId', verifyToken, requireRole(['admin']), usersHandler.updateUser);
app.delete('/api/users/:userId', verifyToken, requireRole(['admin']), usersHandler.deleteUser);
app.put('/api/users/:userId/role', verifyToken, requireRole(['admin']), usersHandler.changeUserRole);
app.post('/api/users/:userId/api-key', verifyToken, requireRole(['admin']), usersHandler.generateApiKey);
app.delete('/api/users/:userId/api-key', verifyToken, requireRole(['admin']), usersHandler.revokeApiKey);
app.put('/api/users/:userId/status', verifyToken, requireRole(['admin']), usersHandler.toggleUserStatus);

// 🏢 Clients endpoints (solo admin)
app.get('/api/clients', verifyToken, requireRole(['admin']), clientsHandler.getAllClients);
app.get('/api/clients/user/:userEmail', verifyToken, requireRole(['admin']), clientsHandler.getClientsByUser);
app.get('/api/clients/:clientId', verifyToken, requireRole(['admin']), clientsHandler.getClientById);
app.post('/api/clients', verifyToken, requireRole(['admin']), clientsHandler.createClient);
app.put('/api/clients/:clientId', verifyToken, requireRole(['admin']), clientsHandler.updateClient);
app.delete('/api/clients/:clientId', verifyToken, requireRole(['admin']), clientsHandler.deleteClient);
app.post('/api/clients/:clientId/users', verifyToken, requireRole(['admin']), clientsHandler.addUserToClient);
app.delete('/api/clients/:clientId/users/:userEmail', verifyToken, requireRole(['admin']), clientsHandler.removeUserFromClient);
app.put('/api/clients/:clientId/toggle', verifyToken, requireRole(['admin']), clientsHandler.toggleClientStatus);

// 🔧 Scraping endpoints (protegidos - permite JWT o API key)
app.post('/api/scrape', verifyAuth, scraperHandler.scrapeUrl);
app.post('/api/scrape/social', verifyAuth, scraperHandler.scrapeSocial);
app.post('/api/scrape/demo', verifyAuth, scraperHandler.scrapeDemo);
app.post('/api/scrape/batch', verifyAuth, scraperHandler.scrapeBatch);

// 🎯 Motor central de Homología y Clustering (fuente única de verdad para Hunter, IA y Search Live)
app.post('/api/match/evaluate', verifyAuth, matchHandler.evaluate);
app.post('/api/match/cluster', verifyAuth, matchHandler.cluster);
app.post('/api/match/outliers', verifyAuth, matchHandler.outliers);
app.post('/api/scrape/batch/create', verifyAuth, scraperHandler.createBatch);
app.post('/api/scrape/test', verifyAuth, scraperHandler.testScrape);

// 🏭 Providers endpoints (solo admin)
app.get('/api/providers', verifyToken, requireRole(['admin']), providersHandler.getAllProviders);
app.get('/api/providers/:providerId', verifyToken, requireRole(['admin']), providersHandler.getProvider);
app.get('/api/providers/:providerId/schema', verifyToken, requireRole(['admin']), providersHandler.getProviderSchema);
app.get('/api/providers/:providerId/fields', verifyToken, requireRole(['admin']), providersHandler.getProviderFields);
app.post('/api/providers', verifyToken, requireRole(['admin']), providersHandler.createProvider);
app.put('/api/providers/:providerId', verifyToken, requireRole(['admin']), providersHandler.updateProvider);

// 🌐 Domains endpoints (solo admin)
app.get('/api/domains', verifyToken, requireRole(['admin']), domainsHandler.getAllConfigs);
app.get('/api/domains/:domainId', verifyToken, requireRole(['admin']), domainsHandler.getConfig);
app.post('/api/domains', verifyToken, requireRole(['admin']), domainsHandler.createConfig);
app.put('/api/domains/:domainId', verifyToken, requireRole(['admin']), domainsHandler.updateConfig);
app.delete('/api/domains/:domainId', verifyToken, requireRole(['admin']), domainsHandler.deleteConfig);
app.put('/api/domains/:domainId/provider', verifyToken, requireRole(['admin']), domainsHandler.switchProvider);
app.post('/api/domains/validate', verifyToken, requireRole(['admin']), domainsHandler.validateConfig);
app.put('/api/domains/:domainId/toggle', verifyToken, requireRole(['admin']), domainsHandler.toggleEnabled);

// 🔗 Pipelines endpoints (admin, empresas y usuarios self-service con aislamiento por workspace)
app.get('/api/pipelines', verifyAuth, resolveTenant, pipelinesHandler.getAllPipelines);
app.get('/api/pipelines/:pipelineId', verifyAuth, resolveTenant, pipelinesHandler.getPipeline);
app.post('/api/pipelines', verifyAuth, resolveTenant, pipelinesHandler.createPipeline);
app.put('/api/pipelines/:pipelineId', verifyAuth, resolveTenant, pipelinesHandler.updatePipeline);
app.delete('/api/pipelines/:pipelineId', verifyAuth, resolveTenant, pipelinesHandler.deletePipeline);
app.post('/api/pipelines/:pipelineId/run', verifyAuth, resolveTenant, pipelinesHandler.runPipeline);

// 🧠 AI Enrichment endpoints
app.post('/api/ai/enrich-product', verifyAuth, resolveTenant, aiEnrichHandler.enrichProduct);

// 🪙 AI Usage & Costs endpoints (tracking exacto multi-tenant por cliente, usuario y recurso)
app.get('/api/ai-usage/summary', verifyAuth, resolveTenant, aiUsageHandler.getUsageSummary);

// 🧩 Reusable Nodes endpoints (catálogo de nodos independientes)
app.get('/api/nodes', verifyAuth, resolveTenant, nodesHandler.getAllNodes);
app.get('/api/nodes/:nodeId', verifyAuth, resolveTenant, nodesHandler.getNode);
app.post('/api/nodes', verifyToken, requireRole(['admin']), nodesHandler.createNode);
app.put('/api/nodes/:nodeId', verifyToken, requireRole(['admin']), nodesHandler.updateNode);
app.delete('/api/nodes/:nodeId', verifyToken, requireRole(['admin']), nodesHandler.deleteNode);

// 🤖 Chat & Bots endpoints (Multi-Tenancy & Web Widget)
app.post('/api/chat/message', chatHandler.sendMessage);
app.post('/api/chat/lead', chatHandler.saveLead);
app.get('/api/chat/sessions/:sessionId', chatHandler.getSession);
app.put('/api/chat/sessions/:sessionId/takeover', verifyAuth, chatHandler.setTakeover);
app.post('/api/chat/sessions/:sessionId/agent-message', verifyAuth, chatHandler.sendAgentMessage);
app.get('/api/bots/:botId/public', botsHandler.getPublicBotConfig);

// 🚀 Agent Backlog & Residential Antigravity Node endpoints (Oferty / Influenty / ScraperLabs)
app.get('/api/agent-tasks/node/status', verifyAuth, agentTasksHandler.getNodeStatus);
app.post('/api/agent-tasks/node/heartbeat', verifyAuth, agentTasksHandler.nodeHeartbeat);
app.get('/api/agent-tasks/node/next', verifyAuth, agentTasksHandler.getNextQueuedTask);
app.get('/api/agent-tasks', verifyAuth, agentTasksHandler.getAllTasks);
app.get('/api/agent-tasks/:taskId', verifyAuth, agentTasksHandler.getTaskById);
app.post('/api/agent-tasks', verifyAuth, agentTasksHandler.createTask);
app.put('/api/agent-tasks/:taskId', verifyAuth, agentTasksHandler.updateTask);
app.post('/api/agent-tasks/:taskId/advance', verifyAuth, agentTasksHandler.advanceTaskStage);
app.post('/api/agent-tasks/:taskId/queue', verifyAuth, agentTasksHandler.queueTaskExecution);
app.post('/api/agent-tasks/:taskId/claim', verifyAuth, agentTasksHandler.claimTask);
app.post('/api/agent-tasks/:taskId/log', verifyAuth, agentTasksHandler.appendTaskLog);
app.post('/api/agent-tasks/:taskId/report', verifyAuth, agentTasksHandler.reportTaskResult);
app.delete('/api/agent-tasks/:taskId', verifyAuth, agentTasksHandler.deleteTask);

// 📱 WhatsApp Cloud API Webhooks & Mensajería
app.get('/api/whatsapp/webhook', whatsappHandler.verifyWebhook);
app.post('/api/whatsapp/webhook', whatsappHandler.handleWebhook);
app.get('/api/whatsapp/webhook/:botId', whatsappHandler.verifyWebhook);
app.post('/api/whatsapp/webhook/:botId', whatsappHandler.handleWebhook);
app.post('/api/whatsapp/send', verifyAuth, whatsappHandler.sendMessage);

// 📧 Email Hub Multi-Marca (Oferty, Influenty, ScraperLabs — AWS SES / Resend)
app.get('/api/emails/providers', verifyAuth, emailsHandler.listProviders);
app.get('/api/emails/templates', verifyAuth, emailsHandler.listTemplates);
app.get('/api/emails/companies', verifyAuth, emailsHandler.listCompanies);
app.get('/api/emails/campaigns', verifyToken, requireRole(['admin']), emailsHandler.listCampaigns);
app.post('/api/emails/campaigns', verifyToken, requireRole(['admin']), emailsHandler.createCampaign);
app.post('/api/emails/campaigns/preview', verifyToken, requireRole(['admin']), emailsHandler.previewCampaign);
app.post('/api/emails/campaigns/seed-oferty-welcome', verifyToken, requireRole(['admin']), emailsHandler.seedOfertyWelcome);
app.post('/api/emails/campaigns/seed-agentylabs-welcome', verifyToken, requireRole(['admin']), emailsHandler.seedAgentyLabsWelcome);
app.get('/api/emails/campaigns/:brandId/:campaignId', verifyToken, requireRole(['admin']), emailsHandler.getCampaign);
app.put('/api/emails/campaigns/:brandId/:campaignId', verifyToken, requireRole(['admin']), emailsHandler.updateCampaign);
app.delete('/api/emails/campaigns/:brandId/:campaignId', verifyToken, requireRole(['admin']), emailsHandler.deleteCampaign);
app.get('/api/emails/campaigns/:brandId/:campaignId/audience', verifyToken, requireRole(['admin']), emailsHandler.getCampaignAudience);
app.post('/api/emails/campaigns/:brandId/:campaignId/test', verifyToken, requireRole(['admin']), emailsHandler.sendCampaignTest);
app.post('/api/emails/campaigns/:brandId/:campaignId/send', verifyToken, requireRole(['admin']), emailsHandler.sendCampaign);
app.post('/api/emails/send', verifyAuth, resolveTenant, emailsHandler.sendEmail);
app.post('/api/emails/send-batch', verifyAuth, resolveTenant, emailsHandler.sendBatch);
app.get('/api/emails/suppressions', verifyToken, requireRole(['admin']), emailsHandler.listSuppressions);
app.post('/api/emails/suppressions', verifyAuth, emailsHandler.addSuppression);
app.delete('/api/emails/suppressions/:email', verifyToken, requireRole(['admin']), emailsHandler.removeSuppression);
app.post('/api/emails/webhooks/ses', emailsHandler.handleSesWebhook);

app.get('/api/bots', verifyAuth, resolveTenant, botsHandler.getAllBots);
app.get('/api/bots/:botId', verifyAuth, resolveTenant, botsHandler.getBot);
app.get('/api/bots/:botId/knowledge', verifyAuth, resolveTenant, botsHandler.getBotKnowledge);
app.post('/api/bots/:botId/knowledge', verifyAuth, resolveTenant, botsHandler.createKnowledgeItem);
app.put('/api/bots/knowledge/:knowledgeId', verifyAuth, resolveTenant, botsHandler.updateKnowledgeItem);
app.delete('/api/bots/knowledge/:knowledgeId', verifyAuth, resolveTenant, botsHandler.deleteKnowledgeItem);
app.post('/api/bots', verifyAuth, resolveTenant, botsHandler.createBot);
app.put('/api/bots/:botId', verifyAuth, resolveTenant, botsHandler.updateBot);
app.post('/api/bots/:botId/avatar', verifyAuth, resolveTenant, botsHandler.uploadBotAvatar);
app.delete('/api/bots/:botId', verifyAuth, resolveTenant, botsHandler.deleteBot);
app.post('/api/bots/:botId/train', verifyAuth, resolveTenant, botsHandler.trainBot);
app.get('/api/bots/:botId/flow', verifyAuth, resolveTenant, botsHandler.getBotFlow);
app.put('/api/bots/:botId/flow', verifyAuth, resolveTenant, botsHandler.updateBotFlow);
app.post('/api/bots/:botId/flow/publish', verifyAuth, resolveTenant, botsHandler.publishBotFlow);
app.post('/api/bots/:botId/flow/clone', verifyAuth, resolveTenant, botsHandler.cloneBotFlow);
app.post('/api/bots/:botId/flow/reset', verifyAuth, resolveTenant, botsHandler.resetBotFlow);

// 📱 WhatsApp Cloud API — Provisioning WABA y Perfil de Negocio
app.get('/api/whatsapp/waba/numbers', verifyAuth, resolveTenant, whatsappHandler.listWabaNumbers);
app.post('/api/bots/:botId/whatsapp/provision', verifyAuth, resolveTenant, whatsappHandler.provisionBotNumber);
app.post('/api/bots/:botId/whatsapp/request-code', verifyAuth, resolveTenant, whatsappHandler.requestBotVerificationCode);
app.post('/api/bots/:botId/whatsapp/verify-code', verifyAuth, resolveTenant, whatsappHandler.verifyBotCode);
app.post('/api/bots/:botId/whatsapp/register', verifyAuth, resolveTenant, whatsappHandler.registerBotNumber);
app.get('/api/bots/:botId/whatsapp/status', verifyAuth, resolveTenant, whatsappHandler.getBotWhatsAppStatus);
app.put('/api/bots/:botId/whatsapp/profile', verifyAuth, resolveTenant, whatsappHandler.updateBotWhatsAppProfile);

// 🧩 Módulos Operativos Multi-Tenant (Single-Table ScraperLab-BotRecords: Citas, Productos, Pedidos)
app.get('/api/bots/:botId/operations/config', verifyAuth, resolveTenant, botOperationsHandler.getOperationsConfig);
app.put('/api/bots/:botId/operations/config', verifyAuth, resolveTenant, botOperationsHandler.updateOperationsConfig);
app.get('/api/bots/:botId/appointments', verifyAuth, resolveTenant, botOperationsHandler.listAppointments);
app.get('/api/bots/:botId/appointments/availability', verifyAuth, resolveTenant, botOperationsHandler.getAvailability);
app.post('/api/bots/:botId/appointments', verifyAuth, resolveTenant, botOperationsHandler.createAppointment);
app.put('/api/bots/:botId/appointments/status', verifyAuth, resolveTenant, botOperationsHandler.updateAppointmentStatus);
app.delete('/api/bots/:botId/appointments', verifyAuth, resolveTenant, botOperationsHandler.deleteAppointment);
app.get('/api/bots/:botId/products', verifyAuth, resolveTenant, botOperationsHandler.listProducts);
app.post('/api/bots/:botId/products', verifyAuth, resolveTenant, botOperationsHandler.upsertProducts);
app.put('/api/bots/:botId/products/:sku', verifyAuth, resolveTenant, botOperationsHandler.updateProduct);
app.delete('/api/bots/:botId/products/:sku', verifyAuth, resolveTenant, botOperationsHandler.deleteProduct);
app.get('/api/bots/:botId/orders', verifyAuth, resolveTenant, botOperationsHandler.listOrders);
app.post('/api/bots/:botId/orders', verifyAuth, resolveTenant, botOperationsHandler.createOrder);
app.put('/api/bots/:botId/orders/status', verifyAuth, resolveTenant, botOperationsHandler.updateOrderStatus);
app.get('/api/bots/:botId/followups', verifyAuth, resolveTenant, botOperationsHandler.listFollowUps);
app.delete('/api/bots/:botId/followups', verifyAuth, resolveTenant, botOperationsHandler.cancelFollowUp);

app.get('/api/chat/sessions', verifyAuth, resolveTenant, chatHandler.getAllSessions);
app.get('/api/chat/bots/:botId/sessions', verifyAuth, resolveTenant, chatHandler.getBotSessions);

app.get('/api/process', verifyAuth, resolveTenant, requireRole(['admin', 'user', 'api_user']), processHandler.getLogs);
app.get('/api/process/:processId/details', verifyAuth, requireRole(['admin', 'user', 'api_user']), processHandler.getBatchDetails);
app.get('/api/process/:processId/batch-details', verifyAuth, requireRole(['admin', 'user', 'api_user']), processHandler.getBatchDetails);
app.get('/api/process/:processId/status', verifyAuth, processHandler.getProcessStatus);
app.get('/api/process/domain/:domainId', verifyAuth, requireRole(['admin', 'user', 'api_user']), processHandler.getLogsByDomain);
app.get('/api/process/stats', verifyAuth, requireRole(['admin', 'api_user']), processHandler.getStats);
app.get('/api/process/health-report', verifyAuth, requireRole(['admin']), processHandler.getHealthReport);
app.get('/api/process/stats/domain/:domainId', verifyAuth, requireRole(['admin', 'api_user']), processHandler.getDomainStats);
app.delete('/api/process/:logId', verifyAuth, requireRole(['admin']), processHandler.deleteLog);

// 💳 Módulo Agnóstico de Pagos (ManualTransfer, Wompi, Bold — Planes SaaS + Links de pago + Webhooks idempotentes)
app.get('/api/payments/providers', verifyAuth, paymentsHandler.listProviders);
app.post('/api/payments/plan-checkout', verifyToken, paymentsHandler.createPlanCheckout);
app.get('/api/payments', verifyAuth, resolveTenant, paymentsHandler.listPayments);
app.get('/api/payments/:paymentId', verifyAuth, resolveTenant, paymentsHandler.getPayment);
app.post('/api/payments/intent', verifyAuth, resolveTenant, paymentsHandler.createIntent);
app.post('/api/payments/:paymentId/approve-manual', verifyAuth, resolveTenant, paymentsHandler.approveManual);
app.post('/api/payments/webhook/:provider', paymentsHandler.handleWebhook);
app.post('/api/payments/webhook/:provider/:botId', paymentsHandler.handleWebhook);

// 📊 Analytics & Metricas consolidadas (Dashboard optimizado estilo Oferty)
app.post('/api/analytics/track', analyticsHandler.trackEvent);
app.get('/api/analytics/dashboard', verifyAuth, analyticsHandler.getDashboardSummary);
app.get('/api/analytics/summary', verifyAuth, analyticsHandler.getDailySummary);
app.get('/api/analytics/growth', verifyAuth, analyticsHandler.getGrowth);
app.get('/api/analytics/bot-flow', verifyAuth, resolveTenant, analyticsHandler.getBotFlowAnalytics);

// Error handler
app.use(errorHandler);

// 404 handler
app.use((req, res) => {
  res.status(404).json({ 
    error: 'Not Found',
    path: req.path,
    method: req.method
  });
});

if (require.main === module) {
  const port = process.env.PORT || 3000;
  app.listen(port, (err) => {
    if (err) {
      console.error(`❌ Error al iniciar el servidor en el puerto ${port}:`, err.message);
      process.exit(1);
    }
    console.log(`🚀 Servidor local de ScraperLab corriendo en http://localhost:${port}`);
  });
}

module.exports = app;
// Trigger restart - hunter updated