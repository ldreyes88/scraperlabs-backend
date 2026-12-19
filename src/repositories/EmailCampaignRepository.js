// src/repositories/EmailCampaignRepository.js
const { dynamoDB, TABLES } = require('../config/database');
const {
  GetCommand,
  PutCommand,
  QueryCommand,
  ScanCommand,
  UpdateCommand,
  DeleteCommand
} = require('@aws-sdk/lib-dynamodb');
const { nowColombiaISO } = require('../utils/time');

/**
 * Repositorio Single-Table para Campañas, Plantillas por Empresa y Registro de Envíos (Deduplicación).
 * Tabla: ScraperLab-EmailCampaigns (pk: HASH, sk: RANGE)
 *
 * Patrones de llave:
 * - Campaña:  pk = "BRAND#<brandId>",             sk = "CAMPAIGN#<campaignId>"
 * - Envío:    pk = "CAMPAIGN#<campaignId>#DELIVERY", sk = "EMAIL#<email>"
 */
class EmailCampaignRepository {
  static normalizeBrandId(brandId = 'scraperlabs') {
    return String(brandId || 'scraperlabs')
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]/g, '-');
  }

  static normalizeEmail(email = '') {
    return String(email || '').trim().toLowerCase();
  }

  static slugifyCampaignId(name = '') {
    return String(name || '')
      .trim()
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60);
  }

  static brandPk(brandId) {
    return `BRAND#${this.normalizeBrandId(brandId)}`;
  }

  static campaignSk(campaignId) {
    return `CAMPAIGN#${String(campaignId || '').trim()}`;
  }

  static deliveryPk(campaignId) {
    return `CAMPAIGN#${String(campaignId || '').trim()}#DELIVERY`;
  }

  static deliverySk(email) {
    return `EMAIL#${this.normalizeEmail(email)}`;
  }

  /**
   * Listar campañas (todas o filtradas por empresa/brandId)
   */
  static async listCampaigns(brandId = null) {
    try {
      const items = [];
      let lastKey;

      if (brandId) {
        const pk = this.brandPk(brandId);
        do {
          const res = await dynamoDB.send(
            new QueryCommand({
              TableName: TABLES.EMAIL_CAMPAIGNS,
              KeyConditionExpression: 'pk = :pk AND begins_with(sk, :skPrefix)',
              ExpressionAttributeValues: {
                ':pk': pk,
                ':skPrefix': 'CAMPAIGN#'
              },
              ExclusiveStartKey: lastKey
            })
          );
          if (res.Items) items.push(...res.Items);
          lastKey = res.LastEvaluatedKey;
        } while (lastKey);
      } else {
        do {
          const res = await dynamoDB.send(
            new ScanCommand({
              TableName: TABLES.EMAIL_CAMPAIGNS,
              FilterExpression: 'entityType = :type',
              ExpressionAttributeValues: {
                ':type': 'CAMPAIGN'
              },
              ExclusiveStartKey: lastKey
            })
          );
          if (res.Items) items.push(...res.Items);
          lastKey = res.LastEvaluatedKey;
        } while (lastKey);
      }

      return items.sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
    } catch (error) {
      if (error.name === 'ResourceNotFoundException') {
        console.warn(
          `[EmailCampaignRepository] Tabla ${TABLES.EMAIL_CAMPAIGNS} no existe aún. Ejecuta: npm run init:email-campaigns`
        );
        return [];
      }
      throw error;
    }
  }

  /**
   * Obtener una campaña específica
   */
  static async getCampaign(brandId, campaignId) {
    try {
      const res = await dynamoDB.send(
        new GetCommand({
          TableName: TABLES.EMAIL_CAMPAIGNS,
          Key: {
            pk: this.brandPk(brandId),
            sk: this.campaignSk(campaignId)
          }
        })
      );
      return res.Item || null;
    } catch (error) {
      if (error.name === 'ResourceNotFoundException') {
        return null;
      }
      throw error;
    }
  }

  /**
   * Crear o reemplazar una campaña
   */
  static async saveCampaign(campaign) {
    const now = nowColombiaISO();
    const brandId = this.normalizeBrandId(campaign.brandId);
    const campaignId = campaign.campaignId || this.slugifyCampaignId(campaign.name) || `camp-${Date.now()}`;

    const item = {
      pk: this.brandPk(brandId),
      sk: this.campaignSk(campaignId),
      entityType: 'CAMPAIGN',
      campaignId,
      brandId,
      name: String(campaign.name || 'Campaña sin título').trim(),
      description: String(campaign.description || '').trim(),
      subject: String(campaign.subject || '').trim(),
      preheader: String(campaign.preheader || '').trim(),
      templateType: campaign.templateType === 'custom_html' ? 'custom_html' : 'built_in',
      builtInTemplate: campaign.builtInTemplate || 'generic',
      templateData: campaign.templateData && typeof campaign.templateData === 'object' ? campaign.templateData : {},
      htmlContent: String(campaign.htmlContent || ''),
      textContent: String(campaign.textContent || ''),
      audienceSource: campaign.audienceSource || (brandId === 'oferty' ? 'oferty_users' : 'client_users'),
      manualRecipients: String(campaign.manualRecipients || ''),
      audienceMode: campaign.audienceMode || 'all_pending',
      autoSendToNewUsers: Boolean(campaign.autoSendToNewUsers),
      scheduledAt: campaign.scheduledAt ? String(campaign.scheduledAt).trim() : null,
      status: campaign.status || 'draft',
      provider: campaign.provider || '',
      unsubscribeUrl: String(campaign.unsubscribeUrl || ''),
      stats: campaign.stats || {
        totalSent: 0,
        totalFailed: 0,
        totalSuppressed: 0,
        totalSkippedAlreadySent: 0,
        lastRunAt: null
      },
      createdAt: campaign.createdAt || now,
      updatedAt: now
    };

    await dynamoDB.send(
      new PutCommand({
        TableName: TABLES.EMAIL_CAMPAIGNS,
        Item: item
      })
    );

    return item;
  }

  /**
   * Eliminar una campaña
   */
  static async deleteCampaign(brandId, campaignId) {
    await dynamoDB.send(
      new DeleteCommand({
        TableName: TABLES.EMAIL_CAMPAIGNS,
        Key: {
          pk: this.brandPk(brandId),
          sk: this.campaignSk(campaignId)
        }
      })
    );
    return true;
  }

  /**
   * Obtener el Set de correos a los que YA se les envió exitosamente esta campaña
   */
  static async getSentEmailsSet(campaignId) {
    const sentSet = new Set();
    try {
      let lastKey;
      const pk = this.deliveryPk(campaignId);
      do {
        const res = await dynamoDB.send(
          new QueryCommand({
            TableName: TABLES.EMAIL_CAMPAIGNS,
            KeyConditionExpression: 'pk = :pk AND begins_with(sk, :skPrefix)',
            ExpressionAttributeValues: {
              ':pk': pk,
              ':skPrefix': 'EMAIL#'
            },
            ProjectionExpression: 'email, #status',
            ExpressionAttributeNames: { '#status': 'status' },
            ExclusiveStartKey: lastKey
          })
        );
        for (const item of res.Items || []) {
          if (item.email && item.status === 'sent') {
            sentSet.add(this.normalizeEmail(item.email));
          }
        }
        lastKey = res.LastEvaluatedKey;
      } while (lastKey);
    } catch (error) {
      if (error.name === 'ResourceNotFoundException') {
        return sentSet;
      }
      throw error;
    }
    return sentSet;
  }

  /**
   * Listar historial de envíos de una campaña
   */
  static async listDeliveries(campaignId, limit = 100) {
    try {
      const res = await dynamoDB.send(
        new QueryCommand({
          TableName: TABLES.EMAIL_CAMPAIGNS,
          KeyConditionExpression: 'pk = :pk AND begins_with(sk, :skPrefix)',
          ExpressionAttributeValues: {
            ':pk': this.deliveryPk(campaignId),
            ':skPrefix': 'EMAIL#'
          },
          Limit: Math.min(Number(limit) || 100, 500)
        })
      );
      return (res.Items || []).sort((a, b) => String(b.sentAt || '').localeCompare(String(a.sentAt || '')));
    } catch (error) {
      if (error.name === 'ResourceNotFoundException') {
        return [];
      }
      throw error;
    }
  }

  /**
   * Registrar el envío a un destinatario (para nunca volver a enviar la misma campaña al mismo usuario)
   */
  static async recordDelivery({
    campaignId,
    brandId,
    email,
    recipientName = '',
    status = 'sent',
    messageId = '',
    provider = '',
    error = ''
  }) {
    const normalizedEmail = this.normalizeEmail(email);
    const now = nowColombiaISO();

    const item = {
      pk: this.deliveryPk(campaignId),
      sk: this.deliverySk(normalizedEmail),
      entityType: 'DELIVERY',
      campaignId,
      brandId: this.normalizeBrandId(brandId),
      email: normalizedEmail,
      recipientName: String(recipientName || ''),
      status,
      messageId: String(messageId || ''),
      provider: String(provider || ''),
      error: String(error || ''),
      sentAt: now
    };

    await dynamoDB.send(
      new PutCommand({
        TableName: TABLES.EMAIL_CAMPAIGNS,
        Item: item
      })
    );

    return item;
  }

  /**
   * Actualizar estadísticas acumuladas de la campaña
   */
  static async updateStats(brandId, campaignId, nextStats) {
    const now = nowColombiaISO();
    const res = await dynamoDB.send(
      new UpdateCommand({
        TableName: TABLES.EMAIL_CAMPAIGNS,
        Key: {
          pk: this.brandPk(brandId),
          sk: this.campaignSk(campaignId)
        },
        UpdateExpression: 'SET stats = :stats, updatedAt = :updatedAt',
        ExpressionAttributeValues: {
          ':stats': nextStats,
          ':updatedAt': now
        },
        ReturnValues: 'ALL_NEW'
      })
    );
    return res.Attributes;
  }
}

module.exports = EmailCampaignRepository;
