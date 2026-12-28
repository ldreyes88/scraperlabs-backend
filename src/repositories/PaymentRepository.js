// src/repositories/PaymentRepository.js
/**
 * Repositorio agnóstico e idempotente de pagos (Single-Table sobre `TABLES.PAYMENTS`,
 * por defecto `ScraperLab-BotRecords` y separable a tabla dedicada con `PAYMENTS_TABLE_NAME`).
 *
 * Claves:
 * - Intención principal:  pk = PAY#<paymentId>,              sk = META
 * - Índice por tenant:    pk = PAY#TENANT#<tenantId>,        sk = <createdAt>#<paymentId>
 * - Puntero externo:      pk = PAY#EXT#<provider>#<ref>,     sk = PTR
 * - Lock idempotencia:    pk = PAY#EVENT#<provider>,         sk = EVT#<providerEventId>
 */
const { dynamoDB, TABLES } = require('../config/database');
const {
  GetCommand,
  PutCommand,
  QueryCommand,
  UpdateCommand
} = require('@aws-sdk/lib-dynamodb');
const { nowColombiaISO } = require('../utils/time');

class PaymentRepository {
  static intentPk(paymentId) {
    return `PAY#${paymentId}`;
  }

  static tenantPk(tenantId) {
    return `PAY#TENANT#${tenantId}`;
  }

  static extPk(provider, providerRef) {
    return `PAY#EXT#${String(provider || '').toLowerCase()}#${providerRef}`;
  }

  static eventPk(provider) {
    return `PAY#EVENT#${String(provider || '').toLowerCase()}`;
  }

  static async createIntent(intent) {
    const now = nowColombiaISO();
    const record = {
      pk: this.intentPk(intent.paymentId),
      sk: 'META',
      recordType: 'PAYMENT_INTENT',
      ...intent,
      status: intent.status || 'pending',
      createdAt: intent.createdAt || now,
      updatedAt: now
    };

    await dynamoDB.send(
      new PutCommand({
        TableName: TABLES.PAYMENTS,
        Item: record
      })
    );

    // Índice cronológico por tenant (best-effort)
    if (record.tenantId) {
      await dynamoDB
        .send(
          new PutCommand({
            TableName: TABLES.PAYMENTS,
            Item: {
              pk: this.tenantPk(record.tenantId),
              sk: `${record.createdAt}#${record.paymentId}`,
              recordType: 'PAYMENT_TENANT_INDEX',
              paymentId: record.paymentId,
              tenantId: record.tenantId,
              botId: record.botId || null,
              provider: record.provider,
              referenceType: record.referenceType,
              referenceId: record.referenceId,
              amount: record.amount,
              currency: record.currency,
              status: record.status,
              paymentUrl: record.paymentUrl || null,
              createdAt: record.createdAt
            }
          })
        )
        .catch(() => {});
    }

    // Puntero O(1) desde referencia externa del proveedor hacia `paymentId`
    if (record.provider && record.providerRef) {
      await dynamoDB
        .send(
          new PutCommand({
            TableName: TABLES.PAYMENTS,
            Item: {
              pk: this.extPk(record.provider, record.providerRef),
              sk: 'PTR',
              recordType: 'PAYMENT_EXT_PTR',
              paymentId: record.paymentId,
              provider: record.provider,
              providerRef: record.providerRef,
              createdAt: record.createdAt
            }
          })
        )
        .catch(() => {});
    }

    return record;
  }

  static async getById(paymentId) {
    if (!paymentId) return null;
    const res = await dynamoDB.send(
      new GetCommand({
        TableName: TABLES.PAYMENTS,
        Key: { pk: this.intentPk(paymentId), sk: 'META' }
      })
    );
    return res.Item || null;
  }

  static async findByProviderRef(provider, providerRef) {
    if (!provider || !providerRef) return null;
    const ptrRes = await dynamoDB.send(
      new GetCommand({
        TableName: TABLES.PAYMENTS,
        Key: { pk: this.extPk(provider, providerRef), sk: 'PTR' }
      })
    );
    if (!ptrRes.Item?.paymentId) return null;
    return this.getById(ptrRes.Item.paymentId);
  }

  static async listByTenant(tenantId, { limit = 50, referenceType = null } = {}) {
    if (!tenantId) return [];
    const res = await dynamoDB.send(
      new QueryCommand({
        TableName: TABLES.PAYMENTS,
        KeyConditionExpression: 'pk = :pk',
        ExpressionAttributeValues: { ':pk': this.tenantPk(tenantId) },
        ScanIndexForward: false,
        Limit: Math.min(200, Math.max(1, Number(limit) || 50))
      })
    );
    let items = res.Items || [];
    if (referenceType) {
      items = items.filter((i) => i.referenceType === referenceType);
    }
    return items;
  }

  /**
   * Lock atómico de idempotencia para webhooks de pasarelas.
   * Devuelve `true` si el evento es nuevo y quedó reclamado; `false` si ya fue procesado antes.
   */
  static async claimWebhookEvent(provider, providerEventId, metadata = {}) {
    if (!provider || !providerEventId) return true;
    try {
      await dynamoDB.send(
        new PutCommand({
          TableName: TABLES.PAYMENTS,
          Item: {
            pk: this.eventPk(provider),
            sk: `EVT#${providerEventId}`,
            recordType: 'PAYMENT_WEBHOOK_EVENT',
            provider,
            providerEventId,
            processedAt: nowColombiaISO(),
            ...metadata
          },
          ConditionExpression: 'attribute_not_exists(pk)'
        })
      );
      return true;
    } catch (err) {
      if (err?.name === 'ConditionalCheckFailedException') {
        return false;
      }
      throw err;
    }
  }

  static async updateStatus(paymentId, { status, transactionId = null, paymentMethodType = null, approvedBy = null, notes = null, rawEvent = null } = {}) {
    const existing = await this.getById(paymentId);
    if (!existing) return null;

    const now = nowColombiaISO();
    const sets = ['#status = :status', 'updatedAt = :now'];
    const names = { '#status': 'status' };
    const values = { ':status': status, ':now': now };

    if (status === 'approved') {
      sets.push('paidAt = :now');
    }
    if (transactionId) {
      sets.push('transactionId = :txId');
      values[':txId'] = transactionId;
    }
    if (paymentMethodType) {
      sets.push('paymentMethodType = :pmType');
      values[':pmType'] = paymentMethodType;
    }
    if (approvedBy) {
      sets.push('approvedBy = :approvedBy');
      values[':approvedBy'] = approvedBy;
    }
    if (notes) {
      sets.push('approvalNotes = :notes');
      values[':notes'] = notes;
    }
    if (rawEvent) {
      sets.push('lastWebhookEvent = :rawEvent');
      values[':rawEvent'] = rawEvent;
    }

    const res = await dynamoDB.send(
      new UpdateCommand({
        TableName: TABLES.PAYMENTS,
        Key: { pk: this.intentPk(paymentId), sk: 'META' },
        UpdateExpression: `SET ${sets.join(', ')}`,
        ExpressionAttributeNames: names,
        ExpressionAttributeValues: values,
        ReturnValues: 'ALL_NEW'
      })
    );

    const updated = res.Attributes || { ...existing, status, updatedAt: now };

    // Sincronizar también el estado en el índice del tenant (best-effort)
    if (existing.tenantId && existing.createdAt) {
      await dynamoDB
        .send(
          new UpdateCommand({
            TableName: TABLES.PAYMENTS,
            Key: {
              pk: this.tenantPk(existing.tenantId),
              sk: `${existing.createdAt}#${paymentId}`
            },
            UpdateExpression: 'SET #status = :status, updatedAt = :now',
            ExpressionAttributeNames: { '#status': 'status' },
            ExpressionAttributeValues: { ':status': status, ':now': now }
          })
        )
        .catch(() => {});
    }

    return updated;
  }
}

module.exports = PaymentRepository;
