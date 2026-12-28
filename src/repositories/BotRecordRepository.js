// src/repositories/BotRecordRepository.js
const { dynamoDB, TABLES } = require('../config/database');
const {
  GetCommand,
  PutCommand,
  QueryCommand,
  UpdateCommand,
  DeleteCommand,
  TransactWriteCommand,
  BatchWriteCommand
} = require('@aws-sdk/lib-dynamodb');
const { v4: uuidv4 } = require('uuid');
const { nowColombiaISO } = require('../utils/time');

const normalizeSku = (raw = '') =>
  String(raw || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_-]/g, '-');

const normalizeStaffId = (raw = '') =>
  String(raw || '')
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9_-]/g, '-');

class BotRecordRepository {
  // =====================================================
  // KEYS HELPERS (Single-Table Design: ScraperLab-BotRecords)
  // =====================================================
  static apptPk(botId, date) {
    return `BOT#${botId}#APPT#${date}`;
  }

  static apptSk(staffId, time, isBlock = false) {
    const cleanStaff = normalizeStaffId(staffId);
    return isBlock ? `STAFF#${cleanStaff}#BLOCK#${time}` : `STAFF#${cleanStaff}#${time}`;
  }

  static prodPk(botId) {
    return `BOT#${botId}#PROD`;
  }

  static prodSk(sku) {
    return `SKU#${normalizeSku(sku)}`;
  }

  static orderPk(botId) {
    return `BOT#${botId}#ORDER`;
  }

  // =====================================================
  // APPOINTMENTS & BLOCKS (con bloqueo atómico multi-slot)
  // =====================================================
  static async listAppointmentsByDate(botId, date, staffId = null, { includeLocks = false } = {}) {
    const pk = this.apptPk(botId, date);
    const params = {
      TableName: TABLES.BOT_RECORDS,
      KeyConditionExpression: staffId ? 'pk = :pk AND begins_with(sk, :skPrefix)' : 'pk = :pk',
      ExpressionAttributeValues: {
        ':pk': pk,
        ...(staffId ? { ':skPrefix': `STAFF#${normalizeStaffId(staffId)}#` } : {})
      }
    };

    const result = await dynamoDB.send(new QueryCommand(params));
    let items = result.Items || [];
    if (!includeLocks) {
      items = items.filter((item) => item.recordType !== 'SLOT_LOCK');
    }
    return items.sort((a, b) => (a.time || '').localeCompare(b.time || ''));
  }

  static async getAppointment(botId, date, sk) {
    const result = await dynamoDB.send(
      new GetCommand({
        TableName: TABLES.BOT_RECORDS,
        Key: { pk: this.apptPk(botId, date), sk }
      })
    );
    return result.Item || null;
  }

  static async createAppointment(botId, appt) {
    const now = nowColombiaISO();
    const appointmentId = appt.appointmentId || uuidv4().slice(0, 8).toUpperCase();
    const isBlock = appt.recordType === 'BLOCK';
    const pk = this.apptPk(botId, appt.date);
    // Tanto citas como bloqueos usan el mismo espacio de claves STAFF#<staffId>#<HH:MM>
    // para que un bloqueo colisione atómicamente con una cita en DynamoDB.
    const sk = this.apptSk(appt.staffId, appt.time, false);
    const cleanPhone = appt.customerPhone ? String(appt.customerPhone).replace(/\D/g, '') : '';
    const extraSlotTimes = Array.isArray(appt.occupiedSlotTimes)
      ? appt.occupiedSlotTimes.filter((t) => t && t !== appt.time)
      : [];
    const lockSks = extraSlotTimes.map((t) => this.apptSk(appt.staffId, t, false));

    const item = {
      pk,
      sk,
      recordType: isBlock ? 'BLOCK' : 'APPT',
      botId,
      appointmentId,
      date: appt.date,
      time: appt.time,
      durationMin: Number(appt.durationMin) || 30,
      lockSks,
      staffId: normalizeStaffId(appt.staffId),
      staffName: appt.staffName || appt.staffId,
      serviceId: appt.serviceId || null,
      serviceName: appt.serviceName || (isBlock ? 'Bloqueo de horario' : 'Servicio'),
      price: Number(appt.price) || 0,
      customerName: appt.customerName || '',
      customerPhone: cleanPhone,
      notes: appt.notes || '',
      status: appt.status || (isBlock ? 'blocked' : 'confirmed'), // confirmed | completed | cancelled | blocked
      channel: appt.channel || 'admin',
      sessionId: appt.sessionId || null,
      ...(cleanPhone && !isBlock
        ? {
            gsi1pk: `BOT#${botId}#PHONE#${cleanPhone}`,
            gsi1sk: `APPT#${appt.date}#${appt.time}`
          }
        : {}),
      createdAt: now,
      updatedAt: now
    };

    // TTL automático (+60 días desde la fecha de la cita) SOLO para registros técnicos SLOT_LOCK
    const apptEpochSec = Math.floor(new Date(`${appt.date}T23:59:59-05:00`).getTime() / 1000);
    const lockTtl = Number.isFinite(apptEpochSec) ? apptEpochSec + 60 * 24 * 60 * 60 : undefined;

    const transactItems = [
      {
        Put: {
          TableName: TABLES.BOT_RECORDS,
          Item: item,
          ConditionExpression: 'attribute_not_exists(sk) OR #status = :cancelled',
          ExpressionAttributeNames: { '#status': 'status' },
          ExpressionAttributeValues: { ':cancelled': 'cancelled' }
        }
      },
      ...extraSlotTimes.map((slotTime, idx) => ({
        Put: {
          TableName: TABLES.BOT_RECORDS,
          Item: {
            pk,
            sk: lockSks[idx],
            recordType: 'SLOT_LOCK',
            botId,
            appointmentId,
            parentSk: sk,
            date: appt.date,
            time: slotTime,
            staffId: normalizeStaffId(appt.staffId),
            status: item.status,
            ...(lockTtl ? { ttl: lockTtl } : {}),
            createdAt: now,
            updatedAt: now
          },
          ConditionExpression: 'attribute_not_exists(sk) OR #status = :cancelled',
          ExpressionAttributeNames: { '#status': 'status' },
          ExpressionAttributeValues: { ':cancelled': 'cancelled' }
        }
      }))
    ];

    // Transacción atómica: bloquea el slot inicial y todos los sub-slots que cubre la duración
    await dynamoDB.send(new TransactWriteCommand({ TransactItems: transactItems }));

    return item;
  }

  static async updateAppointmentStatus(botId, date, sk, status) {
    const now = nowColombiaISO();
    const pk = this.apptPk(botId, date);
    const existing = await this.getAppointment(botId, date, sk);
    const lockSks = Array.isArray(existing?.lockSks) ? existing.lockSks : [];

    if (lockSks.length > 0) {
      const transactItems = [
        {
          Update: {
            TableName: TABLES.BOT_RECORDS,
            Key: { pk, sk },
            UpdateExpression: 'SET #status = :status, updatedAt = :now',
            ExpressionAttributeNames: { '#status': 'status' },
            ExpressionAttributeValues: { ':status': status, ':now': now }
          }
        },
        ...lockSks.map((lockSk) => ({
          Update: {
            TableName: TABLES.BOT_RECORDS,
            Key: { pk, sk: lockSk },
            UpdateExpression: 'SET #status = :status, updatedAt = :now',
            ExpressionAttributeNames: { '#status': 'status' },
            ExpressionAttributeValues: { ':status': status, ':now': now }
          }
        }))
      ];
      await dynamoDB.send(new TransactWriteCommand({ TransactItems: transactItems }));
      return { ...(existing || { pk, sk }), status, updatedAt: now };
    }

    const result = await dynamoDB.send(
      new UpdateCommand({
        TableName: TABLES.BOT_RECORDS,
        Key: { pk, sk },
        UpdateExpression: 'SET #status = :status, updatedAt = :now',
        ExpressionAttributeNames: { '#status': 'status' },
        ExpressionAttributeValues: { ':status': status, ':now': now },
        ReturnValues: 'ALL_NEW'
      })
    );
    return result.Attributes;
  }

  static async deleteAppointment(botId, date, sk) {
    const pk = this.apptPk(botId, date);
    const existing = await this.getAppointment(botId, date, sk);
    const lockSks = Array.isArray(existing?.lockSks) ? existing.lockSks : [];

    if (lockSks.length > 0) {
      const transactItems = [
        { Delete: { TableName: TABLES.BOT_RECORDS, Key: { pk, sk } } },
        ...lockSks.map((lockSk) => ({
          Delete: { TableName: TABLES.BOT_RECORDS, Key: { pk, sk: lockSk } }
        }))
      ];
      await dynamoDB.send(new TransactWriteCommand({ TransactItems: transactItems }));
      return true;
    }

    await dynamoDB.send(
      new DeleteCommand({
        TableName: TABLES.BOT_RECORDS,
        Key: { pk, sk }
      })
    );
    return true;
  }

  static async listAppointmentsByCustomerPhone(botId, phone) {
    const cleanPhone = String(phone || '').replace(/\D/g, '');
    if (!cleanPhone) return [];

    const result = await dynamoDB.send(
      new QueryCommand({
        TableName: TABLES.BOT_RECORDS,
        IndexName: 'gsi1-index',
        KeyConditionExpression: 'gsi1pk = :gpk AND begins_with(gsi1sk, :prefix)',
        ExpressionAttributeValues: {
          ':gpk': `BOT#${botId}#PHONE#${cleanPhone}`,
          ':prefix': 'APPT#'
        },
        ScanIndexForward: false,
        Limit: 20
      })
    );
    return result.Items || [];
  }

  // =====================================================
  // PRODUCTS (CATALOG & INVENTORY)
  // =====================================================
  static async listProducts(botId, { onlyActive = false, maxPages = 10 } = {}) {
    let items = [];
    let lastEvaluatedKey = undefined;
    let pages = 0;

    do {
      const result = await dynamoDB.send(
        new QueryCommand({
          TableName: TABLES.BOT_RECORDS,
          KeyConditionExpression: 'pk = :pk',
          ExpressionAttributeValues: {
            ':pk': this.prodPk(botId)
          },
          ...(lastEvaluatedKey ? { ExclusiveStartKey: lastEvaluatedKey } : {})
        })
      );

      items = items.concat(result.Items || []);
      lastEvaluatedKey = result.LastEvaluatedKey;
      pages++;
    } while (lastEvaluatedKey && pages < maxPages);

    if (onlyActive) {
      items = items.filter((p) => p.active !== false);
    }
    return items.sort((a, b) => (a.name || '').localeCompare(b.name || ''));
  }

  static async getProduct(botId, sku) {
    const result = await dynamoDB.send(
      new GetCommand({
        TableName: TABLES.BOT_RECORDS,
        Key: { pk: this.prodPk(botId), sk: this.prodSk(sku) }
      })
    );
    return result.Item || null;
  }

  static async upsertProduct(botId, productData) {
    const now = nowColombiaISO();
    const sku = normalizeSku(productData.sku || `PRD-${uuidv4().slice(0, 6)}`);
    const existing = await this.getProduct(botId, sku);

    const item = {
      ...(existing || {}),
      pk: this.prodPk(botId),
      sk: this.prodSk(sku),
      recordType: 'PROD',
      botId,
      sku,
      name: String(productData.name || '').trim(),
      category: String(productData.category || 'General').trim(),
      description: String(productData.description || '').trim(),
      price: Number(productData.price) || 0,
      stock: Math.max(0, Number(productData.stock ?? 0)),
      unit: String(productData.unit || 'unidad').trim(),
      imageUrl: productData.imageUrl || '',
      active: productData.active !== false,
      featured:
        productData.featured !== undefined
          ? Boolean(productData.featured)
          : Boolean(existing?.featured),
      priority:
        productData.priority !== undefined
          ? Number(productData.priority) || 0
          : Number(existing?.priority) || 0,
      gsi1pk: `BOT#${botId}#CAT#${String(productData.category || 'general').toLowerCase()}`,
      gsi1sk: `PROD#${sku}`,
      createdAt: existing?.createdAt || now,
      updatedAt: now
    };

    await dynamoDB.send(
      new PutCommand({
        TableName: TABLES.BOT_RECORDS,
        Item: item
      })
    );

    return item;
  }

  /**
   * Carga masiva optimizada en lotes de 25 con BatchWriteCommand (para importaciones CSV/Excel).
   */
  static async bulkUpsertProducts(botId, products = []) {
    const now = nowColombiaISO();
    const bySku = new Map();

    for (const productData of products) {
      if (!productData?.name || !String(productData.name).trim()) continue;
      const sku = normalizeSku(productData.sku || `PRD-${uuidv4().slice(0, 6)}`);
      bySku.set(sku, {
        pk: this.prodPk(botId),
        sk: this.prodSk(sku),
        recordType: 'PROD',
        botId,
        sku,
        name: String(productData.name).trim(),
        category: String(productData.category || 'General').trim(),
        description: String(productData.description || '').trim(),
        price: Number(productData.price) || 0,
        stock: Math.max(0, Number(productData.stock ?? 0)),
        unit: String(productData.unit || 'unidad').trim(),
        imageUrl: productData.imageUrl || '',
        active: productData.active !== false,
        gsi1pk: `BOT#${botId}#CAT#${String(productData.category || 'general').toLowerCase()}`,
        gsi1sk: `PROD#${sku}`,
        createdAt: productData.createdAt || now,
        updatedAt: now
      });
    }

    const items = Array.from(bySku.values());
    const CHUNK_SIZE = 25;

    for (let i = 0; i < items.length; i += CHUNK_SIZE) {
      const chunk = items.slice(i, i + CHUNK_SIZE);
      let requestItems = {
        [TABLES.BOT_RECORDS]: chunk.map((Item) => ({ PutRequest: { Item } }))
      };

      let retries = 0;
      while (requestItems && Object.keys(requestItems).length > 0 && retries < 4) {
        const res = await dynamoDB.send(new BatchWriteCommand({ RequestItems: requestItems }));
        const unprocessed = res.UnprocessedItems;
        if (unprocessed && unprocessed[TABLES.BOT_RECORDS]?.length > 0) {
          requestItems = unprocessed;
          retries++;
          await new Promise((r) => setTimeout(r, 150 * retries));
        } else {
          break;
        }
      }
    }

    return items;
  }

  static async deleteProduct(botId, sku) {
    await dynamoDB.send(
      new DeleteCommand({
        TableName: TABLES.BOT_RECORDS,
        Key: { pk: this.prodPk(botId), sk: this.prodSk(sku) }
      })
    );
    return true;
  }

  static async decrementProductStock(botId, sku, quantity = 1) {
    const qty = Math.max(1, Number(quantity) || 1);
    const now = nowColombiaISO();

    const result = await dynamoDB.send(
      new UpdateCommand({
        TableName: TABLES.BOT_RECORDS,
        Key: { pk: this.prodPk(botId), sk: this.prodSk(sku) },
        UpdateExpression: 'SET stock = stock - :qty, updatedAt = :now',
        ConditionExpression: 'attribute_exists(sk) AND stock >= :qty',
        ExpressionAttributeValues: {
          ':qty': qty,
          ':now': now
        },
        ReturnValues: 'ALL_NEW'
      })
    );

    return result.Attributes;
  }

  static async incrementProductStock(botId, sku, quantity = 1) {
    const qty = Math.max(1, Number(quantity) || 1);
    const now = nowColombiaISO();

    const result = await dynamoDB.send(
      new UpdateCommand({
        TableName: TABLES.BOT_RECORDS,
        Key: { pk: this.prodPk(botId), sk: this.prodSk(sku) },
        UpdateExpression: 'SET stock = if_not_exists(stock, :zero) + :qty, updatedAt = :now',
        ExpressionAttributeValues: {
          ':zero': 0,
          ':qty': qty,
          ':now': now
        },
        ReturnValues: 'ALL_NEW'
      })
    );

    return result.Attributes;
  }

  // =====================================================
  // ORDERS
  // =====================================================
  static async listOrders(botId, limit = 50) {
    const result = await dynamoDB.send(
      new QueryCommand({
        TableName: TABLES.BOT_RECORDS,
        KeyConditionExpression: 'pk = :pk',
        ExpressionAttributeValues: {
          ':pk': this.orderPk(botId)
        },
        ScanIndexForward: false,
        Limit: limit
      })
    );
    return result.Items || [];
  }

  static async createOrder(botId, orderData) {
    const now = nowColombiaISO();
    const orderId = orderData.orderId || `ORD-${uuidv4().slice(0, 6).toUpperCase()}`;
    const sk = `${now}#${orderId}`;
    const cleanPhone = orderData.customerPhone ? String(orderData.customerPhone).replace(/\D/g, '') : '';

    const item = {
      pk: this.orderPk(botId),
      sk,
      recordType: 'ORDER',
      botId,
      orderId,
      items: Array.isArray(orderData.items) ? orderData.items : [],
      subtotal: Number(orderData.subtotal) || 0,
      deliveryFee: Number(orderData.deliveryFee) || 0,
      total: Number(orderData.total) || 0,
      customerName: orderData.customerName || '',
      customerPhone: cleanPhone,
      deliveryMode: orderData.deliveryMode || 'domicilio', // domicilio | retiro
      address: orderData.address || '',
      paymentMethod: orderData.paymentMethod || 'contra_entrega',
      notes: orderData.notes || '',
      status: orderData.status || 'pending', // pending | paid | shipped | completed | cancelled
      channel: orderData.channel || 'whatsapp',
      sessionId: orderData.sessionId || null,
      ...(cleanPhone
        ? {
            gsi1pk: `BOT#${botId}#PHONE#${cleanPhone}`,
            gsi1sk: `ORDER#${now}`
          }
        : {}),
      createdAt: now,
      updatedAt: now
    };

    await dynamoDB.send(
      new PutCommand({
        TableName: TABLES.BOT_RECORDS,
        Item: item
      })
    );

    return item;
  }

  /**
   * Carga masiva optimizada en lotes de 25 con BatchWriteCommand (para importaciones CSV/Excel).
   */
  static async bulkUpsertProducts(botId, products = []) {
    const now = nowColombiaISO();
    const bySku = new Map();

    for (const productData of products) {
      if (!productData?.name || !String(productData.name).trim()) continue;
      const sku = normalizeSku(productData.sku || `PRD-${uuidv4().slice(0, 6)}`);
      bySku.set(sku, {
        pk: this.prodPk(botId),
        sk: this.prodSk(sku),
        recordType: 'PROD',
        botId,
        sku,
        name: String(productData.name).trim(),
        category: String(productData.category || 'General').trim(),
        description: String(productData.description || '').trim(),
        price: Number(productData.price) || 0,
        stock: Math.max(0, Number(productData.stock ?? 0)),
        unit: String(productData.unit || 'unidad').trim(),
        imageUrl: productData.imageUrl || '',
        active: productData.active !== false,
        gsi1pk: `BOT#${botId}#CAT#${String(productData.category || 'general').toLowerCase()}`,
        gsi1sk: `PROD#${sku}`,
        createdAt: productData.createdAt || now,
        updatedAt: now
      });
    }

    const items = Array.from(bySku.values());
    const CHUNK_SIZE = 25;

    for (let i = 0; i < items.length; i += CHUNK_SIZE) {
      const chunk = items.slice(i, i + CHUNK_SIZE);
      let requestItems = {
        [TABLES.BOT_RECORDS]: chunk.map((Item) => ({ PutRequest: { Item } }))
      };

      let retries = 0;
      while (requestItems && Object.keys(requestItems).length > 0 && retries < 4) {
        const res = await dynamoDB.send(new BatchWriteCommand({ RequestItems: requestItems }));
        const unprocessed = res.UnprocessedItems;
        if (unprocessed && unprocessed[TABLES.BOT_RECORDS]?.length > 0) {
          requestItems = unprocessed;
          retries++;
          await new Promise((r) => setTimeout(r, 150 * retries));
        } else {
          break;
        }
      }
    }

    return items;
  }

  static async getOrder(botId, sk) {
    const result = await dynamoDB.send(
      new GetCommand({
        TableName: TABLES.BOT_RECORDS,
        Key: { pk: this.orderPk(botId), sk }
      })
    );
    return result.Item || null;
  }

  static async updateOrderStatus(botId, sk, status) {
    const now = nowColombiaISO();
    const result = await dynamoDB.send(
      new UpdateCommand({
        TableName: TABLES.BOT_RECORDS,
        Key: { pk: this.orderPk(botId), sk },
        UpdateExpression: 'SET #status = :status, updatedAt = :now',
        ExpressionAttributeNames: { '#status': 'status' },
        ExpressionAttributeValues: { ':status': status, ':now': now },
        ReturnValues: 'ALL_NEW'
      })
    );
    return result.Attributes;
  }

  // =====================================================
  // AUTOMATED FOLLOW-UPS (ABANDONED 12H & RE-ENGAGEMENT 30D)
  // =====================================================
  static normalizeRecipient(recipient) {
    const raw = String(recipient || '').trim();
    if (!raw) return '';
    // Soportar user_id / BSUID de Meta (ej: "CO.1624352202273167") tal cual
    if (raw.includes('.')) return raw;
    return raw.replace(/\D/g, '');
  }

  static followUpPk(botId) {
    return `BOT#${botId}#FOLLOWUP`;
  }

  static followUpSk(followUpType, customerPhone) {
    const cleanPhone = this.normalizeRecipient(customerPhone);
    return `${String(followUpType || 'ABANDONED').toUpperCase()}#${cleanPhone}`;
  }

  /**
   * Programa o actualiza un seguimiento automático (sobrescribe el pendiente del mismo tipo/teléfono sin duplicados).
   */
  static async upsertFollowUp(botId, payload) {
    const cleanPhone = this.normalizeRecipient(payload.customerPhone);
    if (!cleanPhone || !payload.dueAt) return null;

    const now = nowColombiaISO();
    const type = String(payload.followUpType || 'ABANDONED').toUpperCase();
    const pk = this.followUpPk(botId);
    const sk = this.followUpSk(type, cleanPhone);
    const dueEpochSec = Math.floor(new Date(payload.dueAt).getTime() / 1000);
    // TTL automático 30 días después del vencimiento para mantener la tabla liviana
    const ttl = Number.isFinite(dueEpochSec) ? dueEpochSec + 30 * 24 * 60 * 60 : undefined;

    const item = {
      pk,
      sk,
      recordType: 'FOLLOWUP',
      followUpType: type, // 'ABANDONED' | 'REENGAGEMENT'
      botId,
      sessionId: payload.sessionId || null,
      customerPhone: cleanPhone,
      customerName: payload.customerName || '',
      lastUserMessageAt: payload.lastUserMessageAt || new Date().toISOString(),
      dueAt: payload.dueAt, // UTC ISO string para comparación lexicográfica exacta en gsi1sk
      contextSummary: payload.contextSummary || '',
      lastAction: payload.lastAction || null,
      status: 'pending',
      gsi1pk: 'FOLLOWUP#PENDING',
      gsi1sk: `${payload.dueAt}#${botId}#${cleanPhone}`,
      ...(ttl ? { ttl } : {}),
      createdAt: now,
      updatedAt: now
    };

    await dynamoDB.send(
      new PutCommand({
        TableName: TABLES.BOT_RECORDS,
        Item: item
      })
    );

    return item;
  }

  /**
   * Cancela un seguimiento pendiente (ej. cuando el cliente ya confirmó su cita o pedido).
   */
  static async cancelFollowUp(botId, followUpType, customerPhone) {
    const cleanPhone = this.normalizeRecipient(customerPhone);
    if (!cleanPhone) return false;

    await dynamoDB.send(
      new DeleteCommand({
        TableName: TABLES.BOT_RECORDS,
        Key: {
          pk: this.followUpPk(botId),
          sk: this.followUpSk(followUpType, cleanPhone)
        }
      })
    );
    return true;
  }

  /**
   * Consulta O(1) sobre gsi1-index todos los seguimientos vencidos listos para enviar.
   */
  static async listDueFollowUps(nowUtcIso = new Date().toISOString(), limit = 50) {
    const result = await dynamoDB.send(
      new QueryCommand({
        TableName: TABLES.BOT_RECORDS,
        IndexName: 'gsi1-index',
        KeyConditionExpression: 'gsi1pk = :gpk AND gsi1sk <= :nowIso',
        ExpressionAttributeValues: {
          ':gpk': 'FOLLOWUP#PENDING',
          ':nowIso': nowUtcIso
        },
        Limit: limit
      })
    );
    return result.Items || [];
  }

  /**
   * Lista todos los seguimientos (pendientes, enviados, omitidos, fallidos) de un bot.
   */
  static async listFollowUpsByBot(botId, limit = 100) {
    const result = await dynamoDB.send(
      new QueryCommand({
        TableName: TABLES.BOT_RECORDS,
        KeyConditionExpression: 'pk = :pk',
        ExpressionAttributeValues: {
          ':pk': this.followUpPk(botId)
        },
        Limit: limit
      })
    );
    const items = result.Items || [];
    // Ordenar: primero los pendientes (próximo a vencer primero), luego historial por fecha desc
    return items.sort((a, b) => {
      const aPending = a.status === 'pending' ? 0 : 1;
      const bPending = b.status === 'pending' ? 0 : 1;
      if (aPending !== bPending) return aPending - bPending;
      if (aPending === 0) return String(a.dueAt || '').localeCompare(String(b.dueAt || ''));
      return String(b.updatedAt || b.dueAt || '').localeCompare(String(a.updatedAt || a.dueAt || ''));
    });
  }

  /**
   * Marca un seguimiento como enviado/omitido y lo retira del índice FOLLOWUP#PENDING.
   */
  static async markFollowUpDone(botId, sk, status = 'sent', meta = {}) {
    const now = nowColombiaISO();
    const result = await dynamoDB.send(
      new UpdateCommand({
        TableName: TABLES.BOT_RECORDS,
        Key: { pk: this.followUpPk(botId), sk },
        UpdateExpression: 'SET #status = :status, processedAt = :now, resultNote = :note, updatedAt = :now REMOVE gsi1pk, gsi1sk',
        ExpressionAttributeNames: { '#status': 'status' },
        ExpressionAttributeValues: {
          ':status': status,
          ':now': now,
          ':note': meta.note || ''
        },
        ReturnValues: 'ALL_NEW'
      })
    );
    return result.Attributes;
  }
}

module.exports = BotRecordRepository;
