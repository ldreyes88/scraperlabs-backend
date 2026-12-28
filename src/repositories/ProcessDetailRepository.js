const { dynamoDB, TABLES } = require('../config/database');
const { PutCommand, QueryCommand, BatchWriteCommand, UpdateCommand } = require('@aws-sdk/lib-dynamodb');
const { v4: uuidv4 } = require('uuid');
const { nowColombiaISO } = require('../utils/time');
const { sanitizeForDynamo } = require('../utils/dynamoSanitizer');

class ProcessDetailRepository {
  /**
   * Crear un detalle individual
   */
  static async create(detailData) {
    try {
      const ttlDays = Number(detailData.ttlDays || 30);
      const { ttlDays: _ignoredTtlDays, ...rest } = detailData;
      const item = {
        detailId: uuidv4(),
        ...rest,
        timestamp: rest.timestamp || nowColombiaISO(),
        ttl: rest.ttl || (Math.floor(Date.now() / 1000) + (ttlDays * 24 * 60 * 60))
      };

      await dynamoDB.send(
        new PutCommand({
          TableName: TABLES.PROCESS_DETAIL,
          Item: sanitizeForDynamo(item)
        })
      );

      return item;
    } catch (error) {
      console.error('Error creating process detail:', error);
      throw error;
    }
  }

  /**
   * Crear múltiples detalles en batch (hasta 25 items por llamada)
   */
  static async createBatch(detailsArray) {
    try {
      if (!detailsArray || detailsArray.length === 0) {
        return [];
      }

      const results = [];
      const timestamp = nowColombiaISO();
      const nowSec = Math.floor(Date.now() / 1000);
      const defaultTtl = nowSec + (30 * 24 * 60 * 60);

      // DynamoDB BatchWrite solo permite 25 items por batch
      const batchSize = 25;
      for (let i = 0; i < detailsArray.length; i += batchSize) {
        const batch = detailsArray.slice(i, i + batchSize);
        
        const items = batch.map(detail => {
          const { ttlDays, ...rest } = detail;
          const computedTtl = rest.ttl || (ttlDays ? nowSec + (Number(ttlDays) * 24 * 60 * 60) : defaultTtl);
          return {
            detailId: uuidv4(),
            ...rest,
            timestamp: rest.timestamp || timestamp,
            ttl: computedTtl
          };
        });

        const putRequests = items.map(item => ({
          PutRequest: { Item: sanitizeForDynamo(item) }
        }));

        await dynamoDB.send(
          new BatchWriteCommand({
            RequestItems: {
              [TABLES.PROCESS_DETAIL]: putRequests
            }
          })
        );

        results.push(...items);
      }

      return results;
    } catch (error) {
      console.error('Error creating batch details:', error);
      throw error;
    }
  }

  /**
   * Obtener todos los detalles de un proceso
   */
  /**
   * Obtener todos los detalles de un proceso
   */
  static async getAllByProcessId(processId) {
    try {
      let items = [];
      let lastKey = null;

      do {
        const params = {
          TableName: TABLES.PROCESS_DETAIL,
          IndexName: 'processId-timestamp-index',
          KeyConditionExpression: 'processId = :processId',
          ExpressionAttributeValues: {
            ':processId': processId
          },
          ScanIndexForward: false
        };

        if (lastKey) params.ExclusiveStartKey = lastKey;

        const result = await dynamoDB.send(new QueryCommand(params));
        items = items.concat(result.Items || []);
        lastKey = result.LastEvaluatedKey;
      } while (lastKey);

      return items;
    } catch (error) {
      console.error('Error getting all details by processId:', error);
      throw error;
    }
  }

  /**
   * Obtener detalles con paginación
   */
  static async getPaginated(processId, lastKey = null, limit = 20, filters = {}) {
    try {
      const params = {
        TableName: TABLES.PROCESS_DETAIL,
        IndexName: 'processId-timestamp-index',
        KeyConditionExpression: 'processId = :processId',
        ExpressionAttributeValues: {
          ':processId': processId
        },
        ScanIndexForward: false,
        Limit: limit
      };

      if (filters.success !== undefined) {
        params.FilterExpression = '#success = :success';
        params.ExpressionAttributeNames = { '#success': 'success' };
        params.ExpressionAttributeValues[':success'] = filters.success;
      }

      if (lastKey) {
        params.ExclusiveStartKey = lastKey;
      }

      const result = await dynamoDB.send(new QueryCommand(params));

      return {
        items: result.Items || [],
        lastKey: result.LastEvaluatedKey,
        hasMore: !!result.LastEvaluatedKey
      };
    } catch (error) {
      console.error('Error getting paginated details:', error);
      throw error;
    }
  }

  /**
   * Actualizar estado de un detalle
   */
  static async updateStatus(detailId, success, result = {}) {
    try {
      const updateExpression = [];
      const expressionAttributeNames = {};
      const expressionAttributeValues = {};

      updateExpression.push('#success = :success');
      expressionAttributeNames['#success'] = 'success';
      expressionAttributeValues[':success'] = success;

      if (result.responseTime !== undefined) {
        updateExpression.push('responseTime = :responseTime');
        expressionAttributeValues[':responseTime'] = result.responseTime;
      }

      if (result.error) {
        updateExpression.push('#error = :error');
        expressionAttributeNames['#error'] = 'error';
        expressionAttributeValues[':error'] = result.error;
      }

      if (result.data) {
        updateExpression.push('#data = :data');
        expressionAttributeNames['#data'] = 'data';
        expressionAttributeValues[':data'] = sanitizeForDynamo(result.data);
      }

      await dynamoDB.send(
        new UpdateCommand({
          TableName: TABLES.PROCESS_DETAIL,
          Key: { detailId },
          UpdateExpression: `SET ${updateExpression.join(', ')}`,
          ExpressionAttributeNames: expressionAttributeNames,
          ExpressionAttributeValues: expressionAttributeValues
        })
      );

      return true;
    } catch (error) {
      console.error('Error updating detail status:', error);
      throw error;
    }
  }

  /**
   * Contar detalles por processId
   */
  static async countByProcessId(processId) {
    try {
      const result = await dynamoDB.send(
        new QueryCommand({
          TableName: TABLES.PROCESS_DETAIL,
          IndexName: 'processId-timestamp-index',
          KeyConditionExpression: 'processId = :processId',
          ExpressionAttributeValues: {
            ':processId': processId
          },
          Select: 'COUNT'
        })
      );

      return result.Count || 0;
    } catch (error) {
      console.error('Error counting details:', error);
      throw error;
    }
  }
}

module.exports = ProcessDetailRepository;
