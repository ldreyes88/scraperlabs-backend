const { DynamoDBClient } = require('@aws-sdk/client-dynamodb');
const { DynamoDBDocumentClient } = require('@aws-sdk/lib-dynamodb');

const client = new DynamoDBClient({
  region: process.env.AWS_REGION || 'us-east-1',
  maxAttempts: 5,
  ...(process.env.STAGE === 'dev' && {
    endpoint: 'http://localhost:8000'
  })
});

const dynamoDB = DynamoDBDocumentClient.from(client, {
  marshallOptions: {
    removeUndefinedValues: true,
    convertEmptyValues: false
  }
});

const TABLES = {
  PROVIDERS: process.env.PROVIDERS_TABLE_NAME || 'ScraperLab-Providers',
  DOMAINS: process.env.DOMAINS_TABLE_NAME || 'ScraperLab-Domains',
  PROCESS: process.env.PROCESS_TABLE_NAME || 'ScraperLab-Process',
  PROCESS_DETAIL: process.env.PROCESS_DETAIL_TABLE_NAME || 'ScraperLab-Process-Detail',
  USERS: process.env.USERS_TABLE_NAME || 'ScraperLab-Users',
  CLIENTS: process.env.CLIENTS_TABLE_NAME || 'ScraperLab-Clients',
  PIPELINES: process.env.PIPELINES_TABLE_NAME || 'ScraperLab-Pipelines',
  NODES: process.env.NODES_TABLE_NAME || 'ScraperLab-Nodes',
  BOTS: process.env.BOTS_TABLE_NAME || 'ScraperLab-Bots',
  BOT_KNOWLEDGE: process.env.BOT_KNOWLEDGE_TABLE_NAME || 'ScraperLab-BotKnowledge',
  BOT_RECORDS: process.env.BOT_RECORDS_TABLE_NAME || 'ScraperLab-BotRecords',
  CHAT_SESSIONS: process.env.CHAT_SESSIONS_TABLE_NAME || 'ScraperLab-ChatSessions',
  CARIBE_PARTES_PRODUCTS: process.env.CARIBE_PARTES_PRODUCTS_TABLE_NAME || 'ScraperLab-Products-CaribePartes',
  OFERTY_USERS: process.env.OFERTY_USERS_TABLE_NAME || 'Oferty-Users',
  AGENT_TASKS: process.env.AGENT_TASKS_TABLE_NAME || 'ScraperLab-AgentTasks',
  ANALYTICS: process.env.ANALYTICS_TABLE_NAME || 'ScraperLab-Analytics',
  EMAIL_SUPPRESSION: process.env.EMAIL_SUPPRESSION_TABLE_NAME || 'ScraperLab-EmailSuppression',
  EMAIL_CAMPAIGNS: process.env.EMAIL_CAMPAIGNS_TABLE_NAME || 'ScraperLab-EmailCampaigns',
  PAYMENTS: process.env.PAYMENTS_TABLE_NAME || process.env.BOT_RECORDS_TABLE_NAME || 'ScraperLab-BotRecords'
};

module.exports = { dynamoDB, TABLES };