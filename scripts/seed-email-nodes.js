// scripts/seed-email-nodes.js
/**
 * Semilla de nodos reutilizables del Email Hub Multi-Marca en ScraperLab-Nodes.
 * Permite arrastrar o referenciar nodos de notificación en pipelines de Oferty, Influenty y ScraperLabs.
 *
 * Uso:
 *   node scripts/seed-email-nodes.js
 */
require('dotenv').config();
const { DynamoDBClient } = require('@aws-sdk/client-dynamodb');
const { DynamoDBDocumentClient, PutCommand } = require('@aws-sdk/lib-dynamodb');

const STAGE = process.env.STAGE || 'prod';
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

const NODES_TABLE = process.env.NODES_TABLE_NAME || 'ScraperLab-Nodes';
const now = new Date().toISOString();

const emailNodes = [
  {
    nodeId: 'oferty-price-drop-email',
    name: 'Oferty — Alerta de Bajada de Precio (Email Batch)',
    description: 'Envía correos en lote a los seguidores de un producto cuando baja de precio usando AWS SES/Resend',
    type: 'SEND_EMAIL',
    category: 'notification',
    clientId: 'oferty',
    defaultConfig: {
      brandId: 'oferty',
      template: 'oferty-price-drop',
      recipients: '{{input.subscribers}}',
      concurrency: 10,
      data: {
        productName: '{{input.productName}}',
        marketplace: '{{input.marketplace}}',
        oldPrice: '{{input.oldPrice}}',
        newPrice: '{{input.newPrice}}',
        imageUrl: '{{input.imageUrl}}',
        productUrl: '{{input.productUrl}}'
      }
    },
    enabled: true,
    createdAt: now,
    updatedAt: now
  },
  {
    nodeId: 'oferty-multichannel-price-alert',
    name: 'Oferty — Alerta Multicanal (Email + Telegram + Webhook Web)',
    description: 'Dispara alertas de precio simultáneas por Email, Telegram y Webhook hacia Oferty para notificaciones web',
    type: 'DISPATCH_NOTIFICATION',
    category: 'notification',
    clientId: 'oferty',
    defaultConfig: {
      channels: ['EMAIL', 'TELEGRAM', 'WEBHOOK'],
      email: {
        brandId: 'oferty',
        template: 'oferty-price-drop',
        recipients: '{{input.subscribers}}',
        data: {
          productName: '{{input.productName}}',
          marketplace: '{{input.marketplace}}',
          oldPrice: '{{input.oldPrice}}',
          newPrice: '{{input.newPrice}}',
          imageUrl: '{{input.imageUrl}}',
          productUrl: '{{input.productUrl}}'
        }
      },
      telegram: {
        botToken: '{{config.TELEGRAM_NOTICE_TOKEN}}',
        chatId: '{{config.TELEGRAM_NOTICE_CHAT_ID}}',
        text: '🔥 <b>Bajó de precio en {{input.marketplace}}</b>\n{{input.productName}}\nAntes: {{input.oldPrice}} → Ahora: <b>{{input.newPrice}}</b>\n{{input.productUrl}}'
      },
      webhook: {
        url: '{{config.OFERTY_INTERNAL_API_URL}}/api/internal/notifications/price-drop',
        method: 'POST',
        headers: {
          'x-internal-api-key': '{{config.OFERTY_INTERNAL_API_KEY}}',
          'Content-Type': 'application/json'
        },
        body: {
          productId: '{{input.productId}}',
          oldPrice: '{{input.oldPrice}}',
          newPrice: '{{input.newPrice}}',
          marketplace: '{{input.marketplace}}'
        }
      }
    },
    enabled: true,
    createdAt: now,
    updatedAt: now
  },
  {
    nodeId: 'influenty-campaign-email',
    name: 'Influenty — Invitación a Campaña (Email Batch)',
    description: 'Notifica a creadores de contenido sobre nuevas campañas y colaboraciones en Influenty',
    type: 'SEND_EMAIL',
    category: 'notification',
    clientId: 'influenty',
    defaultConfig: {
      brandId: 'influenty',
      template: 'influenty-campaign',
      recipients: '{{input.creators}}',
      concurrency: 10,
      data: {
        campaignName: '{{input.campaignName}}',
        brandPartner: '{{input.brandPartner}}',
        compensation: '{{input.compensation}}',
        summary: '{{input.summary}}',
        ctaUrl: '{{input.ctaUrl}}'
      }
    },
    enabled: true,
    createdAt: now,
    updatedAt: now
  },
  {
    nodeId: 'scraperlabs-lead-alert-email',
    name: 'ScraperLabs — Alerta Operativa / Lead',
    description: 'Envía una alerta operativa o resumen de lead capturado a través del Email Hub',
    type: 'SEND_EMAIL',
    category: 'notification',
    clientId: 'scraperlabs',
    defaultConfig: {
      brandId: 'scraperlabs',
      template: 'scraperlabs-alert',
      to: '{{input.to}}',
      data: {
        heading: '{{input.heading}}',
        message: '{{input.message}}',
        details: '{{input.details}}',
        ctaUrl: '{{input.ctaUrl}}',
        ctaText: 'Abrir en ScraperLabs'
      }
    },
    enabled: true,
    createdAt: now,
    updatedAt: now
  }
];

async function seed() {
  console.log(`🚀 Sembrando ${emailNodes.length} nodos del Email Hub en '${NODES_TABLE}' (stage: ${STAGE})...`);
  for (const node of emailNodes) {
    await dynamoDB.send(
      new PutCommand({
        TableName: NODES_TABLE,
        Item: node
      })
    );
    console.log(`  ✅ ${node.nodeId} (${node.type})`);
  }
  console.log('🎉 Nodos del Email Hub sembrados exitosamente.');
}

seed().catch((err) => {
  console.error('❌ Error sembrando nodos de email:', err);
  process.exit(1);
});
