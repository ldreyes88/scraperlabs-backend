// src/services/AIUsageService.js
const { dynamoDB, TABLES } = require('../config/database');
const { GetCommand, UpdateCommand, QueryCommand } = require('@aws-sdk/lib-dynamodb');
const { nowColombiaISO, toColombiaDateKey } = require('../utils/time');
const ClientRepository = require('../repositories/ClientRepository');
const UserRepository = require('../repositories/UserRepository');
const BotRepository = require('../repositories/BotRepository');
const PipelineRepository = require('../repositories/PipelineRepository');

const userRepo = new UserRepository();

const LEGACY_AI_USAGE_SITE_ID = 'ai_usage';
const CLIENT_SITE_PREFIX = 'ai_usage#';
const REGISTRY_PK = 'AI_USAGE_REGISTRY';

// Cachés en memoria (patrón igual a AnalyticsService y PipelineRepository)
const INVENTORY_CACHE_TTL_MS = 2 * 60 * 1000; // 2 minutos
const SUMMARY_CACHE_TTL_MS = 60 * 1000; // 60 segundos
const registeredClientsMemory = new Set();
let globalInventoryCache = { data: null, expiresAt: 0 };
const summaryCache = new Map();

/**
 * Catálogo de tarifas estimadas por 1 millón de tokens (USD) multi-proveedor
 * + descuento de Prompt Caching propio de cada proveedor (cacheDiscountRate).
 */
const MODEL_PRICING = {
  // --- Google Gemini (75% descuento en tokens cacheados) ---
  'gemini-flash-lite-latest': {
    label: 'Gemini Flash Lite',
    provider: 'Google Gemini',
    inputPer1M: 0.10,
    outputPer1M: 0.40,
    cacheDiscountRate: 0.75
  },
  'gemini-2.0-flash-lite': {
    label: 'Gemini 2.0 Flash Lite',
    provider: 'Google Gemini',
    inputPer1M: 0.075,
    outputPer1M: 0.30,
    cacheDiscountRate: 0.75
  },
  'gemini-2.5-flash-lite': {
    label: 'Gemini 2.5 Flash Lite',
    provider: 'Google Gemini',
    inputPer1M: 0.10,
    outputPer1M: 0.40,
    cacheDiscountRate: 0.75
  },
  'gemini-2.0-flash': {
    label: 'Gemini 2.0 Flash',
    provider: 'Google Gemini',
    inputPer1M: 0.10,
    outputPer1M: 0.40,
    cacheDiscountRate: 0.75
  },
  'gemini-2.5-flash': {
    label: 'Gemini 2.5 Flash',
    provider: 'Google Gemini',
    inputPer1M: 0.30,
    outputPer1M: 2.50,
    cacheDiscountRate: 0.75
  },
  'gemini-2.5-pro': {
    label: 'Gemini 2.5 Pro',
    provider: 'Google Gemini',
    inputPer1M: 1.25,
    outputPer1M: 10.00,
    cacheDiscountRate: 0.75
  },
  // --- OpenAI (50% descuento en tokens cacheados) ---
  'gpt-4o-mini': {
    label: 'GPT-4o mini',
    provider: 'OpenAI',
    inputPer1M: 0.15,
    outputPer1M: 0.60,
    cacheDiscountRate: 0.50
  },
  'gpt-4.1-mini': {
    label: 'GPT-4.1 mini',
    provider: 'OpenAI',
    inputPer1M: 0.40,
    outputPer1M: 1.60,
    cacheDiscountRate: 0.75
  },
  'gpt-4.1-nano': {
    label: 'GPT-4.1 nano',
    provider: 'OpenAI',
    inputPer1M: 0.10,
    outputPer1M: 0.40,
    cacheDiscountRate: 0.75
  },
  'gpt-4o': {
    label: 'GPT-4o',
    provider: 'OpenAI',
    inputPer1M: 2.50,
    outputPer1M: 10.00,
    cacheDiscountRate: 0.50
  },
  // --- Anthropic Claude (90% descuento en cache_read_input_tokens) ---
  'claude-3-5-haiku-latest': {
    label: 'Claude 3.5 Haiku',
    provider: 'Anthropic',
    inputPer1M: 0.80,
    outputPer1M: 4.00,
    cacheDiscountRate: 0.90
  },
  'claude-3-7-sonnet-latest': {
    label: 'Claude 3.7 Sonnet',
    provider: 'Anthropic',
    inputPer1M: 3.00,
    outputPer1M: 15.00,
    cacheDiscountRate: 0.90
  },
  'claude-sonnet-4-20250514': {
    label: 'Claude Sonnet 4',
    provider: 'Anthropic',
    inputPer1M: 3.00,
    outputPer1M: 15.00,
    cacheDiscountRate: 0.90
  },
  // --- AWS Bedrock / Amazon Ergo & Nova (90% descuento en cacheReadInputTokens) ---
  'us.amazon.ergo-1.0': {
    label: 'Amazon Ergo 1.0 (Bedrock)',
    provider: 'AWS Bedrock',
    inputPer1M: 0.35,
    outputPer1M: 1.40,
    cacheDiscountRate: 0.90
  },
  'amazon.nova-micro-v1:0': {
    label: 'Amazon Nova Micro (Bedrock)',
    provider: 'AWS Bedrock',
    inputPer1M: 0.035,
    outputPer1M: 0.14,
    cacheDiscountRate: 0.75
  },
  'amazon.nova-lite-v1:0': {
    label: 'Amazon Nova Lite (Bedrock)',
    provider: 'AWS Bedrock',
    inputPer1M: 0.06,
    outputPer1M: 0.24,
    cacheDiscountRate: 0.75
  },
  'amazon.nova-pro-v1:0': {
    label: 'Amazon Nova Pro (Bedrock)',
    provider: 'AWS Bedrock',
    inputPer1M: 0.80,
    outputPer1M: 3.20,
    cacheDiscountRate: 0.75
  }
};

const DEFAULT_PRICING = {
  label: 'Modelo IA (Tarifa Base)',
  provider: 'AI Provider',
  inputPer1M: 0.15,
  outputPer1M: 0.60,
  cacheDiscountRate: 0.75
};

const RESOURCE_TYPE_LABELS = {
  bot: 'Bot Conversacional',
  agent: 'Agente IA',
  pipeline: 'Pipeline IA',
  bot_training: 'Entrenamiento Bot',
  ai_enrich: 'Enriquecimiento IA'
};

function sanitizeKeyPart(value, fallback = 'unknown') {
  const str = String(value || '').trim().toLowerCase();
  if (!str) return fallback;
  return str.replace(/[^a-z0-9_@.-]/g, '_').slice(0, 64) || fallback;
}

function clientSiteId(clientId) {
  return `${CLIENT_SITE_PREFIX}${sanitizeKeyPart(clientId, 'scraperlabs')}`;
}

function getModelPricing(modelName = 'gemini-flash-lite-latest') {
  const key = String(modelName || 'gemini-flash-lite-latest').trim().toLowerCase();
  if (MODEL_PRICING[key]) {
    return { model: key, ...MODEL_PRICING[key] };
  }
  const partialMatch = Object.keys(MODEL_PRICING).find((k) => key.includes(k) || k.includes(key));
  if (partialMatch) {
    return { model: key, ...MODEL_PRICING[partialMatch] };
  }
  return { model: key || 'gemini-flash-lite-latest', ...DEFAULT_PRICING, label: modelName || DEFAULT_PRICING.label };
}

function calculateEstimatedCostUsd(modelName, promptTokens = 0, candidatesTokens = 0, cachedTokens = 0) {
  const pricing = getModelPricing(modelName);
  const totalInput = Math.max(0, Number(promptTokens || 0));
  const cachedInput = Math.min(totalInput, Math.max(0, Number(cachedTokens || 0)));
  const uncachedInput = totalInput - cachedInput;
  const discountRate = Number(pricing.cacheDiscountRate ?? 0.75);
  const inputCost =
    (uncachedInput / 1_000_000) * pricing.inputPer1M +
    (cachedInput / 1_000_000) * (pricing.inputPer1M * (1 - discountRate));
  const outputCost = (Number(candidatesTokens || 0) / 1_000_000) * pricing.outputPer1M;
  const costUsd = inputCost + outputCost;
  const savingsUsd = (cachedInput / 1_000_000) * (pricing.inputPer1M * discountRate);
  return {
    costUsd,
    costUsdMicros: Math.round(costUsd * 1_000_000),
    savingsUsd,
    pricing
  };
}

function isValidDay(day) {
  return /^\d{4}-\d{2}-\d{2}$/.test(String(day || ''));
}

function listDaysBetween(fromDay, toDay) {
  const days = [];
  const start = new Date(`${fromDay}T00:00:00Z`);
  const end = new Date(`${toDay}T00:00:00Z`);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || start > end) {
    return [toColombiaDateKey()];
  }
  const cursor = new Date(start);
  let guard = 0;
  while (cursor <= end && guard < 366) {
    days.push(cursor.toISOString().slice(0, 10));
    cursor.setUTCDate(cursor.getUTCDate() + 1);
    guard += 1;
  }
  return days;
}

function shiftDays(dayStr, deltaDays) {
  const d = new Date(`${dayStr}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + deltaDays);
  return d.toISOString().slice(0, 10);
}

class AIUsageService {
  /**
   * Registra un clientId en el índice ligero AI_USAGE_REGISTRY (máximo 1 vez por instancia Lambda).
   */
  static async ensureClientRegistered(cleanClientId) {
    const normalized = sanitizeKeyPart(cleanClientId, 'scraperlabs');
    if (registeredClientsMemory.has(normalized)) return;

    try {
      await dynamoDB.send(
        new UpdateCommand({
          TableName: TABLES.ANALYTICS,
          Key: { pk: REGISTRY_PK },
          UpdateExpression: 'SET recordType = :rt, updatedAt = :now ADD clientIds :cidSet',
          ExpressionAttributeValues: {
            ':rt': 'ai_usage_registry',
            ':now': nowColombiaISO(),
            ':cidSet': new Set([normalized])
          }
        })
      );
      registeredClientsMemory.add(normalized);
    } catch (err) {
      console.warn('[AIUsageService] No se pudo actualizar AI_USAGE_REGISTRY:', err.message);
    }
  }

  /**
   * Lee los clientIds registrados en AI_USAGE_REGISTRY (1 GetItem = 0.5 RCU).
   */
  static async getRegisteredClientIds() {
    try {
      const res = await dynamoDB.send(
        new GetCommand({
          TableName: TABLES.ANALYTICS,
          Key: { pk: REGISTRY_PK }
        })
      );
      const raw = res?.Item?.clientIds;
      if (!raw) return [];
      return Array.from(raw);
    } catch {
      return [];
    }
  }

  /**
   * Registra de forma atómica el consumo exacto de tokens reportado por Gemini (usageMetadata).
   * Particionado en SiteDayIndex por siteId = 'ai_usage#<clientId>' y aggDay = 'YYYY-MM-DD'
   * para garantizar consultas O(datos del cliente) sin leer datos de otros tenants.
   */
  static async recordUsage({
    clientId = 'scraperlabs',
    userId = 'system',
    userEmail = '',
    resourceType = 'bot',
    resourceId = 'general',
    resourceName = '',
    operation = 'generate',
    model = 'gemini-flash-lite-latest',
    promptTokens = 0,
    cachedTokens = 0,
    candidatesTokens = 0,
    totalTokens = 0
  } = {}) {
    try {
      const pTokens = Math.max(0, Math.round(Number(promptTokens) || 0));
      const cachedTok = Math.min(pTokens, Math.max(0, Math.round(Number(cachedTokens) || 0)));
      const cTokens = Math.max(0, Math.round(Number(candidatesTokens) || 0));
      const tTokens = Math.max(pTokens + cTokens, Math.round(Number(totalTokens) || 0));

      const aggDay = toColombiaDateKey();
      const now = nowColombiaISO();
      const cleanClient = String(clientId || 'scraperlabs').trim() || 'scraperlabs';
      const cleanUserId = String(userId || 'system').trim() || 'system';
      const cleanUserEmail = String(userEmail || '').trim().toLowerCase();
      const cleanResourceType = RESOURCE_TYPE_LABELS[resourceType] ? resourceType : 'bot';
      const cleanResourceId = String(resourceId || 'general').trim() || 'general';
      const cleanResourceName = String(resourceName || cleanResourceId).trim();
      const cleanModel = String(model || 'gemini-flash-lite-latest').trim().toLowerCase();
      const cleanOperation = String(operation || 'generate').trim();

      const { costUsdMicros } = calculateEstimatedCostUsd(cleanModel, pTokens, cTokens, cachedTok);

      const pk = [
        'AI_USAGE',
        aggDay,
        sanitizeKeyPart(cleanClient, 'scraperlabs'),
        sanitizeKeyPart(cleanResourceType, 'bot'),
        sanitizeKeyPart(cleanResourceId, 'general'),
        sanitizeKeyPart(cleanModel, 'gemini'),
        sanitizeKeyPart(cleanUserId, 'system')
      ].join('#');

      const partitionedSiteId = clientSiteId(cleanClient);

      await Promise.all([
        dynamoDB.send(
          new UpdateCommand({
            TableName: TABLES.ANALYTICS,
            Key: { pk },
            UpdateExpression: `
              SET siteId = :siteId,
                  aggDay = :aggDay,
                  recordType = :recordType,
                  clientId = :clientId,
                  userId = :userId,
                  userEmail = :userEmail,
                  resourceType = :resourceType,
                  resourceId = :resourceId,
                  resourceName = :resourceName,
                  lastOperation = :operation,
                  model = :model,
                  updatedAt = :updatedAt
              ADD promptTokens :promptTokens,
                  cachedTokens :cachedTokens,
                  candidatesTokens :candidatesTokens,
                  totalTokens :totalTokens,
                  calls :one,
                  estimatedCostUsdMicros :costMicros
            `,
            ExpressionAttributeValues: {
              ':siteId': partitionedSiteId,
              ':aggDay': aggDay,
              ':recordType': 'ai_usage',
              ':clientId': cleanClient,
              ':userId': cleanUserId,
              ':userEmail': cleanUserEmail,
              ':resourceType': cleanResourceType,
              ':resourceId': cleanResourceId,
              ':resourceName': cleanResourceName,
              ':operation': cleanOperation,
              ':model': cleanModel,
              ':updatedAt': now,
              ':promptTokens': pTokens,
              ':cachedTokens': cachedTok,
              ':candidatesTokens': cTokens,
              ':totalTokens': tTokens,
              ':one': 1,
              ':costMicros': costUsdMicros
            }
          })
        ),
        this.ensureClientRegistered(cleanClient)
      ]);

      // Invalidar caché local de resúmenes para reflejar el nuevo consumo al instante
      summaryCache.clear();

      return { ok: true, pk, siteId: partitionedSiteId, aggDay, totalTokens: tTokens, costUsdMicros };
    } catch (error) {
      // Nunca romper una llamada a IA por un fallo de telemetría
      console.warn('[AIUsageService] No se pudo registrar uso de IA:', error.message);
      return { ok: false, error: error.message };
    }
  }

  /**
   * Consulta una partición específica en SiteDayIndex [fromDay, toDay].
   */
  static async querySitePartition(siteIdValue, fromDay, toDay) {
    const items = [];
    let lastKey = null;

    do {
      const params = {
        TableName: TABLES.ANALYTICS,
        IndexName: 'SiteDayIndex',
        KeyConditionExpression: 'siteId = :siteId AND aggDay BETWEEN :fromDay AND :toDay',
        ExpressionAttributeValues: {
          ':siteId': siteIdValue,
          ':fromDay': fromDay,
          ':toDay': toDay
        }
      };

      if (lastKey) {
        params.ExclusiveStartKey = lastKey;
      }

      const result = await dynamoDB.send(new QueryCommand(params));
      if (Array.isArray(result.Items)) {
        items.push(...result.Items);
      }
      lastKey = result.LastEvaluatedKey;
    } while (lastKey);

    return items;
  }

  /**
   * Consulta registros de uso solo para los clientIds necesarios (particionado por clientId).
   * Incluye retrocompatibilidad con cualquier registro guardado bajo la partición legacy 'ai_usage'.
   */
  static async queryUsageRecordsForClients(clientIds = [], fromDay, toDay, includeLegacy = false) {
    const uniqueSiteIds = new Set(
      clientIds
        .filter(Boolean)
        .map((cid) => clientSiteId(cid))
    );
    if (includeLegacy) {
      uniqueSiteIds.add(LEGACY_AI_USAGE_SITE_ID);
    }

    const queries = Array.from(uniqueSiteIds).map((sid) =>
      this.querySitePartition(sid, fromDay, toDay).catch((err) => {
        console.warn(`[AIUsageService] Error consultando partición ${sid}:`, err.message);
        return [];
      })
    );

    const results = await Promise.all(queries);
    const dedupMap = new Map();
    results.flat().forEach((item) => {
      if (item && item.pk) {
        dedupMap.set(item.pk, item);
      }
    });
    return Array.from(dedupMap.values());
  }

  /**
   * Carga inventario de forma optimizada:
   * - Si hay clientIds acotados: GetItem / Query por GSI clientId-index (0 Scans de Clients/Bots/Users).
   * - Si es admin global: usa caché en memoria de 2 minutos para evitar Scans repetidos.
   */
  static async loadInventory({ isAdmin, scopedClientIds = null, forceRefresh = false }) {
    // Caso 1: Consulta acotada a 1 o pocos clientIds (no-admin o filtro por cliente)
    if (Array.isArray(scopedClientIds) && scopedClientIds.length > 0 && !isAdmin) {
      const [clientsList, botsLists, allPipelines] = await Promise.all([
        Promise.all(scopedClientIds.map((cid) => ClientRepository.getClientById(cid).catch(() => null))),
        Promise.all(scopedClientIds.map((cid) => BotRepository.getByClientId(cid).catch(() => []))),
        PipelineRepository.getAll().catch(() => [])
      ]);

      return {
        allClients: clientsList.filter(Boolean),
        allUsers: [],
        allBots: botsLists.flat().filter(Boolean),
        allPipelines,
        registeredClientIds: scopedClientIds
      };
    }

    // Caso 2: Admin (con caché de inventario de 2 minutos)
    const now = Date.now();
    if (!forceRefresh && globalInventoryCache.data && now < globalInventoryCache.expiresAt) {
      return globalInventoryCache.data;
    }

    const [allClients, allUsersResult, allBots, allPipelines, registeredClientIds] = await Promise.all([
      ClientRepository.getAllClients().catch(() => []),
      userRepo.listUsers({ limit: 500 }).then((r) => (Array.isArray(r?.users) ? r.users : [])).catch(() => []),
      BotRepository.getAll().catch(() => []),
      PipelineRepository.getAll().catch(() => []),
      this.getRegisteredClientIds()
    ]);

    const inventory = {
      allClients,
      allUsers: Array.isArray(allUsersResult) ? allUsersResult : [],
      allBots,
      allPipelines,
      registeredClientIds
    };

    globalInventoryCache = {
      data: inventory,
      expiresAt: now + INVENTORY_CACHE_TTL_MS
    };

    return inventory;
  }

  /**
   * Consolida el dashboard exacto de Uso & Costos IA por Cliente/Empresa, Usuarios y Bot/Agente/Pipeline.
   */
  static async getUsageSummary({
    from,
    to,
    clientId = '',
    resourceType = '',
    model = '',
    tenant = null,
    forceRefresh = false
  } = {}) {
    const today = toColombiaDateKey();
    const toDay = isValidDay(to) ? to : today;
    const fromDay = isValidDay(from) ? from : shiftDays(toDay, -29);
    const days = listDaysBetween(fromDay, toDay);

    const isAdmin = !tenant || tenant.isAdmin === true;
    const tenantClientIds = Array.isArray(tenant?.clientIds) ? tenant.clientIds : [];
    const allowedClientIds = isAdmin ? null : new Set(tenantClientIds);

    // Validar filtro clientId para no-admin
    const requestedClientId = String(clientId || '').trim();
    if (!isAdmin && requestedClientId && !allowedClientIds.has(requestedClientId)) {
      const err = new Error('No tienes permisos para consultar el consumo de este cliente');
      err.statusCode = 403;
      throw err;
    }

    // Revisar caché en memoria (60s) para respuestas instantáneas (< 15 ms)
    const cacheKey = [
      isAdmin ? 'admin' : tenantClientIds.slice().sort().join(','),
      fromDay,
      toDay,
      requestedClientId,
      resourceType,
      model
    ].join('|');

    const now = Date.now();
    if (!forceRefresh && summaryCache.has(cacheKey)) {
      const cached = summaryCache.get(cacheKey);
      if (now < cached.expiresAt) {
        return cached.payload;
      }
      summaryCache.delete(cacheKey);
    }

    // 1. Cargar inventario (puntual para tenant o cacheado 2 min para admin)
    const scopedClientIds = !isAdmin
      ? (requestedClientId ? [requestedClientId] : tenantClientIds)
      : null;

    const { allClients, allUsers, allBots, allPipelines, registeredClientIds } = await this.loadInventory({
      isAdmin,
      scopedClientIds,
      forceRefresh
    });

    // Filtrar inventario según permisos del tenant
    const visibleClients = isAdmin
      ? allClients
      : allClients.filter((c) => allowedClientIds.has(c.clientId));

    const visibleBots = isAdmin
      ? allBots
      : allBots.filter((b) => allowedClientIds.has(b.clientId));

    const visiblePipelines = isAdmin
      ? allPipelines
      : allPipelines.filter(
          (p) => allowedClientIds.has(p.clientId) || (tenant?.userId && p.ownerUserId === tenant.userId)
        );

    // 2. Determinar exactamente qué particiones siteId consultar en DynamoDB
    let targetClientIdsForQuery = [];
    if (requestedClientId) {
      // Consulta 100% enfocada a 1 solo cliente (0 lectura de otros tenants)
      targetClientIdsForQuery = [requestedClientId];
    } else if (!isAdmin) {
      targetClientIdsForQuery = tenantClientIds;
    } else {
      const allKnownCids = new Set(['scraperlabs', 'scraperlab', 'oferty']);
      visibleClients.forEach((c) => c.clientId && allKnownCids.add(c.clientId));
      visibleBots.forEach((b) => b.clientId && allKnownCids.add(b.clientId));
      visiblePipelines.forEach((p) => p.clientId && allKnownCids.add(p.clientId));
      registeredClientIds.forEach((cid) => cid && allKnownCids.add(cid));
      targetClientIdsForQuery = Array.from(allKnownCids);
    }

    const usageRecords = await this.queryUsageRecordsForClients(
      targetClientIdsForQuery,
      fromDay,
      toDay,
      isAdmin // incluir partición legacy solo en consultas globales de admin
    );

    // Mapas auxiliares de nombres
    const clientNameMap = new Map();
    visibleClients.forEach((c) => {
      clientNameMap.set(c.clientId, c.name || c.clientId);
    });
    if (!clientNameMap.has('scraperlabs')) clientNameMap.set('scraperlabs', 'ScraperLabs (Global)');
    if (!clientNameMap.has('scraperlab')) clientNameMap.set('scraperlab', 'ScraperLabs (Global)');
    if (!clientNameMap.has('oferty')) clientNameMap.set('oferty', 'Oferty');

    const userByIdMap = new Map();
    const userByEmailMap = new Map();
    allUsers.forEach((u) => {
      if (u.userId) userByIdMap.set(u.userId, u);
      if (u.email) userByEmailMap.set(String(u.email).toLowerCase(), u);
    });

    // Estructura por Cliente/Empresa (inicializada con el inventario real de bots, agentes y pipelines)
    const clientsMap = new Map();
    const ensureClientEntry = (cid) => {
      const id = String(cid || 'scraperlabs').trim() || 'scraperlabs';
      if (!clientsMap.has(id)) {
        clientsMap.set(id, {
          clientId: id,
          clientName: clientNameMap.get(id) || id,
          usersMap: new Map(),
          inventory: {
            bots: 0,
            agents: 0,
            pipelines: 0,
            aiPipelines: 0
          },
          usage: {
            promptTokens: 0,
            candidatesTokens: 0,
            totalTokens: 0,
            calls: 0,
            estimatedCostUsd: 0,
            byResourceType: {
              bot: { tokens: 0, costUsd: 0, calls: 0 },
              agent: { tokens: 0, costUsd: 0, calls: 0 },
              pipeline: { tokens: 0, costUsd: 0, calls: 0 },
              bot_training: { tokens: 0, costUsd: 0, calls: 0 },
              ai_enrich: { tokens: 0, costUsd: 0, calls: 0 }
            }
          },
          modelsMap: new Map(),
          resourcesMap: new Map()
        });
      }
      return clientsMap.get(id);
    };

    // Poblar clientes y sus usuarios asociados desde Clients y Users
    visibleClients.forEach((c) => {
      const entry = ensureClientEntry(c.clientId);
      entry.clientName = c.name || c.clientId;
      if (Array.isArray(c.users)) {
        c.users.forEach((emailRaw) => {
          const email = String(emailRaw || '').toLowerCase().trim();
          if (!email) return;
          const uDoc = userByEmailMap.get(email);
          const uKey = uDoc?.userId || email;
          if (!entry.usersMap.has(uKey)) {
            entry.usersMap.set(uKey, {
              userId: uDoc?.userId || email,
              email,
              role: uDoc?.role || 'user',
              promptTokens: 0,
              candidatesTokens: 0,
              totalTokens: 0,
              calls: 0,
              estimatedCostUsd: 0
            });
          }
        });
      }
    });

    allUsers.forEach((u) => {
      if (!Array.isArray(u.clientIds)) return;
      u.clientIds.forEach((cid) => {
        if (!isAdmin && !allowedClientIds.has(cid)) return;
        const entry = ensureClientEntry(cid);
        const uKey = u.userId || String(u.email || '').toLowerCase();
        if (!entry.usersMap.has(uKey)) {
          entry.usersMap.set(uKey, {
            userId: u.userId || uKey,
            email: u.email || uKey,
            role: u.role || 'user',
            promptTokens: 0,
            candidatesTokens: 0,
            totalTokens: 0,
            calls: 0,
            estimatedCostUsd: 0
          });
        }
      });
    });

    // Poblar inventario de Bots y Pipelines por cliente
    const resourceCatalogMap = new Map();

    visibleBots.forEach((b) => {
      const cid = b.clientId || 'scraperlabs';
      const entry = ensureClientEntry(cid);
      entry.inventory.bots += 1;
      entry.inventory.agents += 1;

      const rKey = `${cid}#bot#${b.botId}`;
      resourceCatalogMap.set(rKey, {
        clientId: cid,
        clientName: entry.clientName,
        resourceType: 'bot',
        resourceId: b.botId,
        resourceName: b.name || b.botId,
        status: b.status || (b.enabled === false ? 'paused' : 'active'),
        primaryModel: 'gemini-flash-lite-latest',
        promptTokens: 0,
        candidatesTokens: 0,
        totalTokens: 0,
        calls: 0,
        estimatedCostUsd: 0
      });
    });

    visiblePipelines.forEach((p) => {
      const cid = p.clientId || 'scraperlabs';
      const entry = ensureClientEntry(cid);
      entry.inventory.pipelines += 1;
      const hasAiNode =
        Array.isArray(p.nodes) &&
        p.nodes.some((n) => n.type === 'AI_PROMPT' || String(n.nodeRef || '').toLowerCase().includes('gemini'));
      if (hasAiNode) {
        entry.inventory.aiPipelines += 1;
      }

      if (p.ownerEmail) {
        const email = String(p.ownerEmail).toLowerCase();
        const uKey = p.ownerUserId || email;
        if (!entry.usersMap.has(uKey)) {
          entry.usersMap.set(uKey, {
            userId: p.ownerUserId || uKey,
            email,
            role: 'user',
            promptTokens: 0,
            candidatesTokens: 0,
            totalTokens: 0,
            calls: 0,
            estimatedCostUsd: 0
          });
        }
      }

      const rKey = `${cid}#pipeline#${p.pipelineId}`;
      resourceCatalogMap.set(rKey, {
        clientId: cid,
        clientName: entry.clientName,
        resourceType: 'pipeline',
        resourceId: p.pipelineId,
        resourceName: p.name || p.pipelineId,
        status: p.enabled === false ? 'paused' : 'active',
        primaryModel: hasAiNode ? 'gemini-flash-lite-latest' : 'N/A',
        promptTokens: 0,
        candidatesTokens: 0,
        totalTokens: 0,
        calls: 0,
        estimatedCostUsd: 0
      });
    });

    // Filtrar registros de uso por tenant + filtros de query
    const filteredRecords = usageRecords.filter((rec) => {
      const cid = rec.clientId || 'scraperlabs';
      if (!isAdmin && !allowedClientIds.has(cid)) return false;
      if (requestedClientId && cid !== requestedClientId) return false;
      if (resourceType && rec.resourceType !== resourceType) return false;
      if (model && String(rec.model || '').toLowerCase() !== String(model).toLowerCase()) return false;
      return true;
    });

    // Agregadores globales
    const totals = {
      promptTokens: 0,
      cachedTokens: 0,
      candidatesTokens: 0,
      totalTokens: 0,
      calls: 0,
      estimatedCostUsd: 0,
      estimatedSavingsUsd: 0
    };

    const byModelMap = new Map();
    const byResourceTypeMap = new Map(
      Object.keys(RESOURCE_TYPE_LABELS).map((rt) => [
        rt,
        {
          resourceType: rt,
          label: RESOURCE_TYPE_LABELS[rt],
          promptTokens: 0,
          candidatesTokens: 0,
          totalTokens: 0,
          calls: 0,
          estimatedCostUsd: 0
        }
      ])
    );
    const dailyMap = new Map(
      days.map((day) => [
        day,
        {
          day,
          promptTokens: 0,
          candidatesTokens: 0,
          totalTokens: 0,
          calls: 0,
          estimatedCostUsd: 0
        }
      ])
    );

    // Acumular registros exactos
    filteredRecords.forEach((rec) => {
      const cid = rec.clientId || 'scraperlabs';
      const rType = RESOURCE_TYPE_LABELS[rec.resourceType] ? rec.resourceType : 'bot';
      const rId = rec.resourceId || 'general';
      const rName = rec.resourceName || rId;
      const modelName = String(rec.model || 'gemini-flash-lite-latest').toLowerCase();
      const pTokens = Number(rec.promptTokens || 0);
      const cachedTok = Number(rec.cachedTokens || 0);
      const cTokens = Number(rec.candidatesTokens || 0);
      const tTokens = Number(rec.totalTokens || pTokens + cTokens);
      const calls = Number(rec.calls || 0);

      const costCalc = calculateEstimatedCostUsd(modelName, pTokens, cTokens, cachedTok);
      const costUsd =
        typeof rec.estimatedCostUsdMicros === 'number' && rec.estimatedCostUsdMicros >= 0
          ? rec.estimatedCostUsdMicros / 1_000_000
          : costCalc.costUsd;

      totals.promptTokens += pTokens;
      totals.cachedTokens += cachedTok;
      totals.candidatesTokens += cTokens;
      totals.totalTokens += tTokens;
      totals.calls += calls;
      totals.estimatedCostUsd += costUsd;
      totals.estimatedSavingsUsd += costCalc.savingsUsd;

      if (dailyMap.has(rec.aggDay)) {
        const dBucket = dailyMap.get(rec.aggDay);
        dBucket.promptTokens += pTokens;
        dBucket.candidatesTokens += cTokens;
        dBucket.totalTokens += tTokens;
        dBucket.calls += calls;
        dBucket.estimatedCostUsd += costUsd;
      }

      if (!byModelMap.has(modelName)) {
        const pricing = getModelPricing(modelName);
        byModelMap.set(modelName, {
          model: modelName,
          label: pricing.label,
          provider: pricing.provider,
          inputPer1M: pricing.inputPer1M,
          outputPer1M: pricing.outputPer1M,
          promptTokens: 0,
          candidatesTokens: 0,
          totalTokens: 0,
          calls: 0,
          estimatedCostUsd: 0
        });
      }
      const mEntry = byModelMap.get(modelName);
      mEntry.promptTokens += pTokens;
      mEntry.candidatesTokens += cTokens;
      mEntry.totalTokens += tTokens;
      mEntry.calls += calls;
      mEntry.estimatedCostUsd += costUsd;

      const rtEntry = byResourceTypeMap.get(rType);
      if (rtEntry) {
        rtEntry.promptTokens += pTokens;
        rtEntry.candidatesTokens += cTokens;
        rtEntry.totalTokens += tTokens;
        rtEntry.calls += calls;
        rtEntry.estimatedCostUsd += costUsd;
      }

      const cEntry = ensureClientEntry(cid);
      cEntry.usage.promptTokens += pTokens;
      cEntry.usage.candidatesTokens += cTokens;
      cEntry.usage.totalTokens += tTokens;
      cEntry.usage.calls += calls;
      cEntry.usage.estimatedCostUsd += costUsd;

      if (cEntry.usage.byResourceType[rType]) {
        cEntry.usage.byResourceType[rType].tokens += tTokens;
        cEntry.usage.byResourceType[rType].costUsd += costUsd;
        cEntry.usage.byResourceType[rType].calls += calls;
      }

      if (!cEntry.modelsMap.has(modelName)) {
        const pricing = getModelPricing(modelName);
        cEntry.modelsMap.set(modelName, {
          model: modelName,
          label: pricing.label,
          tokens: 0,
          costUsd: 0,
          calls: 0
        });
      }
      const cm = cEntry.modelsMap.get(modelName);
      cm.tokens += tTokens;
      cm.costUsd += costUsd;
      cm.calls += calls;

      const uId = rec.userId || 'system';
      const uDoc = userByIdMap.get(uId) || (rec.userEmail ? userByEmailMap.get(String(rec.userEmail).toLowerCase()) : null);
      const uKey = uDoc?.userId || uId;
      if (!cEntry.usersMap.has(uKey)) {
        cEntry.usersMap.set(uKey, {
          userId: uKey,
          email: uDoc?.email || rec.userEmail || (uKey === 'system' ? 'Sistema / Automático' : uKey),
          role: uDoc?.role || (uKey === 'system' ? 'system' : 'user'),
          promptTokens: 0,
          candidatesTokens: 0,
          totalTokens: 0,
          calls: 0,
          estimatedCostUsd: 0
        });
      }
      const cu = cEntry.usersMap.get(uKey);
      cu.promptTokens += pTokens;
      cu.candidatesTokens += cTokens;
      cu.totalTokens += tTokens;
      cu.calls += calls;
      cu.estimatedCostUsd += costUsd;

      const crKey = `${rType}#${rId}`;
      if (!cEntry.resourcesMap.has(crKey)) {
        cEntry.resourcesMap.set(crKey, {
          resourceType: rType,
          resourceTypeLabel: RESOURCE_TYPE_LABELS[rType],
          resourceId: rId,
          resourceName: rName,
          model: modelName,
          promptTokens: 0,
          candidatesTokens: 0,
          totalTokens: 0,
          calls: 0,
          estimatedCostUsd: 0
        });
      }
      const cr = cEntry.resourcesMap.get(crKey);
      cr.promptTokens += pTokens;
      cr.candidatesTokens += cTokens;
      cr.totalTokens += tTokens;
      cr.calls += calls;
      cr.estimatedCostUsd += costUsd;
      cr.model = modelName;

      const globalResKey = `${cid}#${rType}#${rId}`;
      if (!resourceCatalogMap.has(globalResKey)) {
        resourceCatalogMap.set(globalResKey, {
          clientId: cid,
          clientName: cEntry.clientName,
          resourceType: rType,
          resourceId: rId,
          resourceName: rName,
          status: 'active',
          primaryModel: modelName,
          promptTokens: 0,
          candidatesTokens: 0,
          totalTokens: 0,
          calls: 0,
          estimatedCostUsd: 0
        });
      }
      const gr = resourceCatalogMap.get(globalResKey);
      gr.promptTokens += pTokens;
      gr.candidatesTokens += cTokens;
      gr.totalTokens += tTokens;
      gr.calls += calls;
      gr.estimatedCostUsd += costUsd;
      gr.primaryModel = modelName;
    });

    const byClient = Array.from(clientsMap.values())
      .filter((c) => (!requestedClientId || c.clientId === requestedClientId))
      .map((c) => {
        const sharePercent =
          totals.totalTokens > 0 ? Number(((c.usage.totalTokens / totals.totalTokens) * 100).toFixed(1)) : 0;
        return {
          clientId: c.clientId,
          clientName: c.clientName,
          inventory: c.inventory,
          users: Array.from(c.usersMap.values()).sort((a, b) => b.totalTokens - a.totalTokens),
          usage: {
            ...c.usage,
            estimatedCostUsd: Number(c.usage.estimatedCostUsd.toFixed(6)),
            sharePercent
          },
          models: Array.from(c.modelsMap.values()).sort((a, b) => b.tokens - a.tokens),
          resources: Array.from(c.resourcesMap.values()).sort((a, b) => b.totalTokens - a.totalTokens)
        };
      })
      .sort((a, b) => b.usage.totalTokens - a.usage.totalTokens || (b.inventory.bots + b.inventory.pipelines) - (a.inventory.bots + a.inventory.pipelines));

    const byModel = Array.from(byModelMap.values())
      .map((m) => ({
        ...m,
        estimatedCostUsd: Number(m.estimatedCostUsd.toFixed(6)),
        sharePercent: totals.totalTokens > 0 ? Number(((m.totalTokens / totals.totalTokens) * 100).toFixed(1)) : 0
      }))
      .sort((a, b) => b.totalTokens - a.totalTokens);

    const byResourceType = Array.from(byResourceTypeMap.values()).map((rt) => ({
      ...rt,
      estimatedCostUsd: Number(rt.estimatedCostUsd.toFixed(6)),
      sharePercent: totals.totalTokens > 0 ? Number(((rt.totalTokens / totals.totalTokens) * 100).toFixed(1)) : 0
    }));

    const byResource = Array.from(resourceCatalogMap.values())
      .filter((r) => {
        if (requestedClientId && r.clientId !== requestedClientId) return false;
        if (resourceType && r.resourceType !== resourceType) return false;
        if (model && r.primaryModel !== String(model).toLowerCase()) return false;
        return true;
      })
      .map((r) => ({
        ...r,
        resourceTypeLabel: RESOURCE_TYPE_LABELS[r.resourceType] || r.resourceType,
        estimatedCostUsd: Number(r.estimatedCostUsd.toFixed(6)),
        sharePercent: totals.totalTokens > 0 ? Number(((r.totalTokens / totals.totalTokens) * 100).toFixed(1)) : 0
      }))
      .sort((a, b) => b.totalTokens - a.totalTokens || a.resourceName.localeCompare(b.resourceName));

    const dailySeries = Array.from(dailyMap.values()).map((d) => ({
      ...d,
      estimatedCostUsd: Number(d.estimatedCostUsd.toFixed(6))
    }));

    const activeDaysWithUsage = dailySeries.filter((d) => d.calls > 0).length;
    const avgDailyCostUsd = activeDaysWithUsage > 0 ? totals.estimatedCostUsd / activeDaysWithUsage : 0;
    const projectedMonthlyCostUsd = Number((avgDailyCostUsd * 30).toFixed(4));

    const availableClients = Array.from(clientsMap.values())
      .map((c) => ({ clientId: c.clientId, clientName: c.clientName }))
      .sort((a, b) => a.clientName.localeCompare(b.clientName));

    const payload = {
      success: true,
      trackingMode: 'exact_realtime',
      partitionMode: 'per_client_site_index',
      period: {
        from: fromDay,
        to: toDay,
        daysCount: days.length
      },
      totals: {
        promptTokens: totals.promptTokens,
        cachedTokens: totals.cachedTokens,
        candidatesTokens: totals.candidatesTokens,
        totalTokens: totals.totalTokens,
        calls: totals.calls,
        estimatedCostUsd: Number(totals.estimatedCostUsd.toFixed(6)),
        estimatedSavingsUsd: Number(totals.estimatedSavingsUsd.toFixed(6)),
        cacheHitRatePercent: totals.promptTokens > 0 ? Number(((totals.cachedTokens / totals.promptTokens) * 100).toFixed(1)) : 0,
        projectedMonthlyCostUsd,
        avgTokensPerCall: totals.calls > 0 ? Math.round(totals.totalTokens / totals.calls) : 0,
        activeClientsWithUsage: byClient.filter((c) => c.usage.calls > 0).length,
        activeResourcesWithUsage: byResource.filter((r) => r.calls > 0).length,
        totalClients: byClient.length,
        totalBots: visibleBots.length,
        totalPipelines: visiblePipelines.length,
        dominantModel: byModel[0]?.label || 'Gemini Flash Lite'
      },
      byClient,
      byResourceType,
      byModel,
      byResource,
      dailySeries,
      availableClients,
      availableModels: byModel.map((m) => ({ model: m.model, label: m.label })),
      pricingCatalog: Object.entries(MODEL_PRICING).map(([k, v]) => ({ model: k, ...v }))
    };

    // Guardar en caché 60s (evitando crecimiento ilimitado)
    if (summaryCache.size > 100) {
      summaryCache.clear();
    }
    summaryCache.set(cacheKey, {
      payload,
      expiresAt: now + SUMMARY_CACHE_TTL_MS
    });

    return payload;
  }
}

AIUsageService.MODEL_PRICING = MODEL_PRICING;
AIUsageService.calculateEstimatedCostUsd = calculateEstimatedCostUsd;
AIUsageService.getModelPricing = getModelPricing;

module.exports = AIUsageService;
