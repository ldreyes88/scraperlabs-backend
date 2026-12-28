const { dynamoDB, TABLES } = require('../config/database');
const { PutCommand, QueryCommand, ScanCommand, DeleteCommand, UpdateCommand } = require('@aws-sdk/lib-dynamodb');
const { v4: uuidv4 } = require('uuid');
const { nowColombiaISO, toColombiaDateKey } = require('../utils/time');

/**
 * Sanitiza recursivamente payloads antes de escribir en DynamoDB v3 (@aws-sdk/lib-dynamodb):
 * evita fallos por números > Number.MAX_SAFE_INTEGER, NaN o Infinity.
 */
function sanitizeForDynamo(value, seen = new WeakSet()) {
  if (value === null || value === undefined) return value;
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value > Number.MAX_SAFE_INTEGER || value < Number.MIN_SAFE_INTEGER) {
      return null;
    }
    return value;
  }
  if (typeof value !== 'object') return value;
  if (seen.has(value)) return null;
  seen.add(value);

  if (Array.isArray(value)) {
    return value.map((item) => sanitizeForDynamo(item, seen));
  }
  const clean = {};
  for (const [k, v] of Object.entries(value)) {
    if (v !== undefined) {
      clean[k] = sanitizeForDynamo(v, seen);
    }
  }
  return clean;
}

class ProcessRepository {
  static async create(logData) {
    try {
      const processId = uuidv4();
      const rawTtlDays = Number(
        logData.ttlDays || (logData.pipelineId === 'live-search-hunter' ? 7 : 30)
      );
      const ttlDays = logData.processType === 'pipeline'
        ? Math.min(30, rawTtlDays)
        : rawTtlDays;
      const item = {
        logId: processId,
        processId: processId, // Alias para mejor semántica
        processType: logData.processType || 'simple',
        userId: logData.userId || null,
        userEmail: logData.userEmail || null,
        ...logData,
        timestamp: logData.timestamp || nowColombiaISO(),
        ttl: Math.floor(Date.now() / 1000) + (ttlDays * 24 * 60 * 60)
      };

      await dynamoDB.send(
        new PutCommand({
          TableName: TABLES.PROCESS,
          Item: sanitizeForDynamo(item)
        })
      );

      return item;
    } catch (error) {
      console.error('Error creating log:', error);
      throw error;
    }
  }

  static async createBatchProcess(processData) {
    try {
      const processId = uuidv4();
      const item = {
        logId: processId,
        processId: processId,
        processType: 'batch',
        status: processData.status || 'pending',
        totalUrls: processData.totalUrls || 0,
        successCount: 0,
        failedCount: 0,
        userId: processData.userId,
        userEmail: processData.userEmail,
        timestamp: nowColombiaISO(),
        ttl: Math.floor(Date.now() / 1000) + (30 * 24 * 60 * 60)
      };

      await dynamoDB.send(
        new PutCommand({
          TableName: TABLES.PROCESS,
          Item: sanitizeForDynamo(item)
        })
      );

      return item;
    } catch (error) {
      console.error('Error creating batch process:', error);
      throw error;
    }
  }

  static async updateBatchCounters(processId, successCount, failedCount, status = 'completed') {
    try {
      await dynamoDB.send(
        new UpdateCommand({
          TableName: TABLES.PROCESS,
          Key: { logId: processId },
          UpdateExpression: 'SET successCount = :successCount, failedCount = :failedCount, #status = :status',
          ExpressionAttributeNames: {
            '#status': 'status'
          },
          ExpressionAttributeValues: {
            ':successCount': successCount,
            ':failedCount': failedCount,
            ':status': status
          }
        })
      );

      return true;
    } catch (error) {
      console.error('Error updating batch counters:', error);
      throw error;
    }
  }

  static async updateStatus(processId, status, output = null, extra = {}) {
    try {
      const now = nowColombiaISO();
      const setParts = ['#status = :status', 'updatedAt = :updatedAt'];
      const attrNames = { '#status': 'status' };
      const attrValues = { ':status': status, ':updatedAt': now };

      if (output !== null && output !== undefined) {
        setParts.push('#output = :output');
        attrNames['#output'] = 'output';
        attrValues[':output'] = sanitizeForDynamo(output);
      }

      const isTerminal = ['completed', 'failed', 'stopped', 'cancelled'].includes(status);
      const endTime = extra?.endTime || (isTerminal ? now : null);
      if (endTime) {
        setParts.push('endTime = :endTime');
        attrValues[':endTime'] = endTime;
      }

      if (extra?.successCount !== undefined) {
        setParts.push('successCount = :successCount');
        attrValues[':successCount'] = Number(extra.successCount);
      }

      if (extra?.failedCount !== undefined) {
        setParts.push('failedCount = :failedCount');
        attrValues[':failedCount'] = Number(extra.failedCount);
      }

      if (extra?.totalUrls !== undefined) {
        setParts.push('totalUrls = :totalUrls');
        attrValues[':totalUrls'] = Number(extra.totalUrls);
      }

      await dynamoDB.send(
        new UpdateCommand({
          TableName: TABLES.PROCESS,
          Key: { logId: processId },
          UpdateExpression: `SET ${setParts.join(', ')}`,
          ExpressionAttributeNames: attrNames,
          ExpressionAttributeValues: attrValues
        })
      );

      return true;
    } catch (error) {
      console.error('Error updating status:', error);
      throw error;
    }
  }

  static async updateOutput(processId, output) {
    try {
      await dynamoDB.send(
        new UpdateCommand({
          TableName: TABLES.PROCESS,
          Key: { logId: processId },
          UpdateExpression: 'SET #output = :output',
          ExpressionAttributeNames: {
            '#output': 'output'
          },
          ExpressionAttributeValues: {
            ':output': sanitizeForDynamo(output)
          }
        })
      );
      return true;
    } catch (error) {
      console.error('Error updating output:', error);
      return false;
    }
  }

  static async updateSteps(processId, steps) {
    try {
      await dynamoDB.send(
        new UpdateCommand({
          TableName: TABLES.PROCESS,
          Key: { logId: processId },
          UpdateExpression: 'SET steps = :steps',
          ExpressionAttributeValues: {
            ':steps': sanitizeForDynamo(steps)
          }
        })
      );
      return true;
    } catch (error) {
      console.error('Error updating steps:', error);
      throw error;
    }
  }

  static async getByDomain(domainId, limit = 50) {
    try {
      const result = await dynamoDB.send(
        new QueryCommand({
          TableName: TABLES.PROCESS,
          IndexName: 'domainId-timestamp-index',
          KeyConditionExpression: 'domainId = :domainId',
          ExpressionAttributeValues: {
            ':domainId': domainId
          },
          ScanIndexForward: false, // Orden descendente
          Limit: limit
        })
      );
      return result.Items || [];
    } catch (error) {
      console.error('Error getting logs by domain:', error);
      throw error;
    }
  }

  static async getRecent(limit = 100) {
    try {
      const result = await dynamoDB.send(
        new ScanCommand({
          TableName: TABLES.PROCESS,
          Limit: limit
        })
      );
      
      // Ordenar por timestamp
      const items = result.Items || [];
      return items.sort((a, b) => 
        new Date(b.timestamp) - new Date(a.timestamp)
      );
    } catch (error) {
      console.error('Error getting recent logs:', error);
      throw error;
    }
  }

  static async getPaginated(page = 1, pageSize = 20, filters = {}) {
    try {
      let allItems = [];
      const hasSpecificType = filters.processType && !filters.processType.includes(',');
      const typesToQuery = hasSpecificType 
        ? [filters.processType] 
        : (filters.processType ? filters.processType.split(',') : ['pipeline', 'simple', 'batch', 'product_monitoring']);

      // 1. ESTRATEGIA ÓPTIMA: Si hay filtro de fecha (from/to), consultar el GSI processType-timestamp-index con Query
      // Esto evita hacer Scan sobre toda la tabla de 25k items
      let usedGSI = false;
      if (filters.from) {
        try {
          const fromIso = `${filters.from}T00:00:00`;
          const toIso = filters.to ? `${filters.to}T23:59:59` : `${filters.from}T23:59:59`;

          const promises = typesToQuery.map(async (pType) => {
            const queryParams = {
              TableName: TABLES.PROCESS,
              IndexName: 'processType-timestamp-index',
              KeyConditionExpression: 'processType = :pt AND #ts BETWEEN :from AND :to',
              ExpressionAttributeNames: { '#ts': 'timestamp' },
              ExpressionAttributeValues: {
                ':pt': pType,
                ':from': fromIso,
                ':to': toIso
              },
              ScanIndexForward: false,
              Limit: 100
            };
            const res = await dynamoDB.send(new QueryCommand(queryParams));
            return res.Items || [];
          });

          const results = await Promise.all(promises);
          allItems = results.flat();
          usedGSI = true;
        } catch (gsiErr) {
          // Si el GSI aún está en estado CREATING o falla, fallback controlado a Scan con proyección
          console.warn('[ProcessRepository] GSI query no disponible aún, usando scan con proyección:', gsiErr.message);
          usedGSI = false;
        }
      }

      // 2. Si se filtra por dominio y no se usó el GSI de fecha
      if (!usedGSI && filters.domainId) {
        let lastEvaluatedKey = null;
        do {
          const queryParams = {
            TableName: TABLES.PROCESS,
            IndexName: 'domainId-timestamp-index',
            KeyConditionExpression: 'domainId = :d',
            ExpressionAttributeValues: { ':d': filters.domainId },
            ScanIndexForward: false,
            Limit: 100
          };
          if (lastEvaluatedKey) queryParams.ExclusiveStartKey = lastEvaluatedKey;
          const qRes = await dynamoDB.send(new QueryCommand(queryParams));
          allItems = allItems.concat(qRes.Items || []);
          lastEvaluatedKey = qRes.LastEvaluatedKey;
        } while (lastEvaluatedKey && allItems.length < 500);
      } else if (!usedGSI) {
        // 3. Fallback: Scan ultraligero con ProjectionExpression
        const params = {
          TableName: TABLES.PROCESS,
          ProjectionExpression: 'logId, processId, processType, pipelineId, domainId, #d, #u, #s, #ts, startTime, endTime, updatedAt, #tr, success, successCount, failedCount, totalUrls, userEmail, userId, clientId, #err, #inp',
          ExpressionAttributeNames: {
            '#d': 'domain',
            '#u': 'url',
            '#s': 'status',
            '#ts': 'timestamp',
            '#tr': 'trigger',
            '#err': 'error',
            '#inp': 'input'
          }
        };

        let lastEvaluatedKey = null;
        let scanIterations = 0;

        do {
          if (lastEvaluatedKey) {
            params.ExclusiveStartKey = lastEvaluatedKey;
          }

          const result = await dynamoDB.send(new ScanCommand(params));
          const items = result.Items || [];
          
          allItems = allItems.concat(items);
          lastEvaluatedKey = result.LastEvaluatedKey;
          scanIterations++;

          if (!lastEvaluatedKey || scanIterations >= 10) {
            break;
          }
        } while (true);
      }

      // FILTRAR EN MEMORIA (más confiable)
      let filteredItems = [...allItems];

      // Filtro por userId o clientIds (multi-tenant)
      if (filters.clientIds && filters.clientIds.length > 0) {
        filteredItems = filteredItems.filter(
          item => filters.clientIds.includes(item.clientId) || (filters.userId && item.userId === filters.userId)
        );
      } else if (filters.userId) {
        filteredItems = filteredItems.filter(item => item.userId === filters.userId);
      }

      // Filtro por tipo de proceso (soporta múltiples separados por coma)
      if (filters.processType) {
        const types = filters.processType.split(',');
        filteredItems = filteredItems.filter(item => types.includes(item.processType));
      }

      // Filtro por fecha (en memoria) - usa zona horaria de Colombia via time.js
      if (filters.from || filters.to) {
        const beforeFilter = filteredItems.length;
        
        filteredItems = filteredItems.filter(item => {
          if (!item.timestamp) return false;
          
          const itemDate = toColombiaDateKey(item.timestamp);
          if (!itemDate) return false;
          
          if (filters.from && filters.to) {
            return itemDate >= filters.from && itemDate <= filters.to;
          } else if (filters.from) {
            return itemDate >= filters.from;
          } else if (filters.to) {
            return itemDate <= filters.to;
          }
          return true;
        });
        
        const afterFilter = filteredItems.length;
        console.log(`[ProcessRepository] Filtro de fecha (Colombia): ${beforeFilter} -> ${afterFilter} items (from: ${filters.from}, to: ${filters.to})`);
      }

      // Filtro por estado
      if (filters.status && filters.status !== 'all') {
        if (filters.status === 'success') {
          filteredItems = filteredItems.filter(item => item.success === true);
        } else if (filters.status === 'error') {
          filteredItems = filteredItems.filter(item => item.success === false);
        }
      }

      // Filtro de búsqueda
      if (filters.search) {
        const searchLower = filters.search.toLowerCase();
        filteredItems = filteredItems.filter(item => {
          const domain = item.domain?.toLowerCase() || '';
          const url = item.url?.toLowerCase() || '';
          const domainId = item.domainId?.toLowerCase() || '';
          const sku = item.input?.sku?.toLowerCase() || '';
          const family = item.input?.product_family_name?.toLowerCase() || '';
          const pipelineId = item.pipelineId?.toLowerCase() || '';
          const jobName = item.jobName?.toLowerCase() || '';
          const processId = item.processId?.toLowerCase() || '';
          const logId = item.logId?.toLowerCase() || '';

          return domain.includes(searchLower) ||
                 url.includes(searchLower) ||
                 domainId.includes(searchLower) ||
                 sku.includes(searchLower) ||
                 family.includes(searchLower) ||
                 pipelineId.includes(searchLower) ||
                 jobName.includes(searchLower) ||
                 processId.includes(searchLower) ||
                 logId.includes(searchLower);
        });
      }

      // Ordenar por timestamp (descendente - más reciente primero)
      filteredItems.sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp));

      // Calcular paginación
      const startIndex = (page - 1) * pageSize;
      const endIndex = startIndex + pageSize;
      const items = filteredItems.slice(startIndex, endIndex);
      const hasNextPage = filteredItems.length > endIndex;

      return {
        items,
        pagination: {
          currentPage: page,
          pageSize: pageSize,
          totalItems: filteredItems.length,
          hasNextPage,
          hasPrevPage: page > 1
        }
      };
    } catch (error) {
      console.error('Error getting paginated logs:', error);
      throw error;
    }
  }

  static async getById(processId) {
    try {
      const result = await dynamoDB.send(
        new QueryCommand({
          TableName: TABLES.PROCESS,
          KeyConditionExpression: 'logId = :logId',
          ExpressionAttributeValues: {
            ':logId': processId
          }
        })
      );
      return result.Items?.[0] || null;
    } catch (error) {
      console.error('Error getting process by id:', error);
      throw error;
    }
  }

  static async getByUser(userId, limit = 50) {
    try {
      const result = await dynamoDB.send(
        new ScanCommand({
          TableName: TABLES.PROCESS,
          FilterExpression: 'userId = :userId',
          ExpressionAttributeValues: {
            ':userId': userId
          },
          Limit: limit
        })
      );

      // Ordenar por timestamp
      const items = result.Items || [];
      return items.sort((a, b) => 
        new Date(b.timestamp) - new Date(a.timestamp)
      );
    } catch (error) {
      console.error('Error getting logs by user:', error);
      throw error;
    }
  }

  static async countByUserAndProcessType(userId, processType, limit = null) {
    try {
      let count = 0;
      let lastEvaluatedKey = null;
      let pages = 0;
      const MAX_SCAN_PAGES = 15;

      do {
        const scanParams = {
          TableName: TABLES.PROCESS,
          FilterExpression: 'userId = :userId AND processType = :processType',
          ExpressionAttributeValues: {
            ':userId': userId,
            ':processType': processType
          },
          // Select: 'COUNT' sin Limit pequeño permite evaluar hasta 1MB por página
          // sin transferir payloads completos, evitando timeouts de API Gateway
          Select: 'COUNT'
        };

        if (lastEvaluatedKey) {
          scanParams.ExclusiveStartKey = lastEvaluatedKey;
        }

        const result = await dynamoDB.send(
          new ScanCommand(scanParams)
        );

        count += result.Count || 0;
        lastEvaluatedKey = result.LastEvaluatedKey;
        pages += 1;

        if (limit && count >= limit) {
          return count;
        }
      } while (lastEvaluatedKey && pages < MAX_SCAN_PAGES);

      return count;
    } catch (error) {
      console.error('Error counting logs by user and process type:', error);
      throw error;
    }
  }

  static async findRecentPipelineCacheHit(pipelineId, cacheKey, ttlMs, { allowRunning = false } = {}) {
    if (!pipelineId || !cacheKey || !ttlMs || ttlMs <= 0) return null;
    try {
      const sinceIso = nowColombiaISO(new Date(Date.now() - Number(ttlMs)));
      const result = await dynamoDB.send(
        new QueryCommand({
          TableName: TABLES.PROCESS,
          IndexName: 'processType-timestamp-index',
          KeyConditionExpression: 'processType = :pt AND #ts >= :since',
          ExpressionAttributeNames: {
            '#ts': 'timestamp',
            '#status': 'status'
          },
          ExpressionAttributeValues: {
            ':pt': 'pipeline',
            ':since': sinceIso
          },
          ProjectionExpression: 'logId, processId, pipelineId, cacheKey, #status, #ts',
          ScanIndexForward: false,
          Limit: 30
        })
      );

      const items = result.Items || [];
      const match = items.find(item => {
        if (item.pipelineId !== pipelineId || item.cacheKey !== cacheKey) return false;
        if (item.status === 'completed') return true;
        if (allowRunning && (item.status === 'running' || item.status === 'pending')) return true;
        return false;
      });

      return match ? (match.processId || match.logId) : null;
    } catch (error) {
      console.warn('[ProcessRepository] findRecentPipelineCacheHit falló (continuando sin dedup GSI):', error.message);
      return null;
    }
  }

  static async findLastByPipeline(pipelineId, input, limit = 5) {
    try {
      // Usar Scan con filtros para encontrar ejecuciones anteriores del mismo pipeline
      // Nota: En producción con muchos datos, esto debería usar un GSI por pipelineId
      const params = {
        TableName: TABLES.PROCESS,
        FilterExpression: 'pipelineId = :pipelineId AND #status = :status',
        ExpressionAttributeNames: {
          '#status': 'status'
        },
        ExpressionAttributeValues: {
          ':pipelineId': pipelineId,
          ':status': 'completed'
        }
      };

      const result = await dynamoDB.send(new ScanCommand(params));
      let items = result.Items || [];

      // Filtrar por input exacto en memoria para mayor precisión
      if (input) {
        const inputStr = JSON.stringify(input);
        items = items.filter(item => JSON.stringify(item.input) === inputStr);
      }

      // Ordenar por timestamp descendente
      items.sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp));

      return items[0] || null;
    } catch (error) {
      console.error('Error finding last process by pipeline:', error);
      return null;
    }
  }

  static async delete(logId) {
    try {
      await dynamoDB.send(
        new DeleteCommand({
          TableName: TABLES.PROCESS,
          Key: { logId }
        })
      );
      return true;
    } catch (error) {
      console.error('Error deleting log:', error);
      throw error;
    }
  }
}

module.exports = ProcessRepository;
