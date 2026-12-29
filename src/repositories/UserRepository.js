const { dynamoDB, TABLES } = require('../config/database');
const {
  GetCommand,
  PutCommand,
  UpdateCommand,
  DeleteCommand,
  QueryCommand,
  ScanCommand
} = require('@aws-sdk/lib-dynamodb');
const { nowColombiaISO } = require('../utils/time');

class UserRepository {
  constructor() {
    this.docClient = dynamoDB;
    this.tableName = TABLES.USERS;
  }

  /**
   * Obtener usuario por ID (Cognito sub)
   */
  async getUserById(userId) {
    const params = {
      TableName: this.tableName,
      Key: { userId }
    };

    const result = await this.docClient.send(new GetCommand(params));
    return result.Item;
  }

  /**
   * Obtener usuario por email (usando GSI)
   */
  async getUserByEmail(email) {
    const params = {
      TableName: this.tableName,
      IndexName: 'EmailIndex',
      KeyConditionExpression: 'email = :email',
      ExpressionAttributeValues: {
        ':email': email
      }
    };

    const result = await this.docClient.send(new QueryCommand(params));
    return result.Items && result.Items.length > 0 ? result.Items[0] : null;
  }

  /**
   * Obtener usuario por API key (usando GSI)
   */
  async getUserByApiKey(apiKey) {
    const params = {
      TableName: this.tableName,
      IndexName: 'ApiKeyIndex',
      KeyConditionExpression: 'apiKey = :apiKey',
      ExpressionAttributeValues: {
        ':apiKey': apiKey
      }
    };

    const result = await this.docClient.send(new QueryCommand(params));
    return result.Items && result.Items.length > 0 ? result.Items[0] : null;
  }

  /**
   * Crear nuevo usuario
   */
  async createUser(userData) {
    const now = nowColombiaISO();
    
    const user = {
      userId: userData.userId, // Cognito sub
      email: userData.email,
      role: userData.role || 'user',
      hasEnterpriseAccess: userData.hasEnterpriseAccess === true,
      plan: userData.plan || 'free',
      ...(userData.planLimits && typeof userData.planLimits === 'object'
        ? { planLimits: userData.planLimits }
        : {}),
      ...(userData.originChannel ? { originChannel: userData.originChannel } : {}),
      isActive: userData.isActive !== undefined ? userData.isActive : true,
      createdAt: now,
      updatedAt: now,
      metadata: userData.metadata || {}
    };
    
    // Only add apiKey if it exists
    if (userData.apiKey) {
      user.apiKey = userData.apiKey;
    }

    const params = {
      TableName: this.tableName,
      Item: user,
      ConditionExpression: 'attribute_not_exists(userId)' // Evitar duplicados
    };

    await this.docClient.send(new PutCommand(params));
    return user;
  }

  /**
   * Actualizar usuario
   */
  async updateUser(userId, updates) {
    const now = nowColombiaISO();
    
    // Construir expresión de actualización dinámica
    const updateExpressions = [];
    const expressionAttributeNames = {};
    const expressionAttributeValues = {
      ':updatedAt': now
    };

    // Campos permitidos para actualizar
    const allowedFields = [
      'role',
      'hasEnterpriseAccess',
      'plan',
      'planLimits',
      'isActive',
      'metadata',
      'apiKey',
      'apiKeyLastUsed',
      'clientIds'
    ];
    
    for (const [key, value] of Object.entries(updates)) {
      if (allowedFields.includes(key)) {
        updateExpressions.push(`#${key} = :${key}`);
        expressionAttributeNames[`#${key}`] = key;
        expressionAttributeValues[`:${key}`] = value;
      }
    }

    updateExpressions.push('#updatedAt = :updatedAt');
    expressionAttributeNames['#updatedAt'] = 'updatedAt';

    const params = {
      TableName: this.tableName,
      Key: { userId },
      UpdateExpression: `SET ${updateExpressions.join(', ')}`,
      ExpressionAttributeNames: expressionAttributeNames,
      ExpressionAttributeValues: expressionAttributeValues,
      ReturnValues: 'ALL_NEW'
    };

    const result = await this.docClient.send(new UpdateCommand(params));
    return result.Attributes;
  }

  /**
   * Actualizar última vez usado el API key
   */
  async updateApiKeyLastUsed(apiKey) {
    // Primero buscar el usuario por API key
    const user = await this.getUserByApiKey(apiKey);
    if (!user) return null;

    const params = {
      TableName: this.tableName,
      Key: { userId: user.userId },
      UpdateExpression: 'SET apiKeyLastUsed = :lastUsed',
      ExpressionAttributeValues: {
        ':lastUsed': nowColombiaISO()
      }
    };

    await this.docClient.send(new UpdateCommand(params));
  }

  /**
   * Eliminar usuario (soft delete - marcar como inactivo)
   */
  async deleteUser(userId) {
    return await this.updateUser(userId, { isActive: false });
  }

  /**
   * Eliminar usuario permanentemente
   */
  async deleteUserPermanently(userId) {
    const params = {
      TableName: this.tableName,
      Key: { userId }
    };

    await this.docClient.send(new DeleteCommand(params));
  }

  /**
   * Listar todos los usuarios con paginación
   */
  async listUsers(options = {}) {
    const { limit = 50, lastEvaluatedKey, filterByRole, filterByStatus } = options;

    // Filtro defensivo para asegurar que solo se retornen usuarios reales
    const filterExpressions = [
      'attribute_exists(email)',
      'NOT begins_with(userId, :aggPrefix)',
      'NOT begins_with(userId, :dimPrefix)',
      'NOT begins_with(userId, :dedupPrefix)',
      'NOT begins_with(email, :aggPrefix)'
    ];
    const expressionAttributeNames = {};
    const expressionAttributeValues = {
      ':aggPrefix': 'AGG#',
      ':dimPrefix': 'DIM#',
      ':dedupPrefix': 'DEDUP#'
    };

    if (filterByRole) {
      filterExpressions.push('#role = :role');
      expressionAttributeNames['#role'] = 'role';
      expressionAttributeValues[':role'] = filterByRole;
    }

    if (filterByStatus !== undefined) {
      filterExpressions.push('isActive = :isActive');
      expressionAttributeValues[':isActive'] = filterByStatus;
    }

    const users = [];
    let currentKey = lastEvaluatedKey;

    do {
      const params = {
        TableName: this.tableName,
        FilterExpression: filterExpressions.join(' AND '),
        ExpressionAttributeValues: expressionAttributeValues
      };

      if (Object.keys(expressionAttributeNames).length > 0) {
        params.ExpressionAttributeNames = expressionAttributeNames;
      }

      if (currentKey) {
        params.ExclusiveStartKey = currentKey;
      }

      const result = await this.docClient.send(new ScanCommand(params));
      if (result.Items && result.Items.length > 0) {
        users.push(...result.Items);
      }
      currentKey = result.LastEvaluatedKey;
    } while (currentKey && users.length < limit);

    const slicedUsers = users.slice(0, limit);

    return {
      users: slicedUsers,
      lastEvaluatedKey: currentKey,
      count: slicedUsers.length
    };
  }

  /**
   * Contar usuarios por rol
   */
  async countUsersByRole() {
    const counts = {
      admin: 0,
      user: 0,
      api_user: 0,
      total: 0
    };

    let currentKey;
    do {
      const params = {
        TableName: this.tableName,
        ProjectionExpression: '#role',
        FilterExpression:
          'attribute_exists(email) AND NOT begins_with(userId, :aggPrefix) AND NOT begins_with(userId, :dimPrefix) AND NOT begins_with(userId, :dedupPrefix) AND NOT begins_with(email, :aggPrefix)',
        ExpressionAttributeNames: {
          '#role': 'role'
        },
        ExpressionAttributeValues: {
          ':aggPrefix': 'AGG#',
          ':dimPrefix': 'DIM#',
          ':dedupPrefix': 'DEDUP#'
        },
        ...(currentKey && { ExclusiveStartKey: currentKey })
      };

      const result = await this.docClient.send(new ScanCommand(params));
      (result.Items || []).forEach(item => {
        counts.total++;
        if (counts[item.role] !== undefined) {
          counts[item.role]++;
        }
      });
      currentKey = result.LastEvaluatedKey;
    } while (currentKey);

    return counts;
  }

  /**
   * Agregar un clientId a un usuario por email
   */
  async addClientToUser(email, clientId) {
    const user = await this.getUserByEmail(email);
    if (!user) return null;

    const currentClientIds = user.clientIds || [];
    if (currentClientIds.includes(clientId)) {
      return user;
    }

    const updatedClientIds = [...currentClientIds, clientId];
    return await this.updateUser(user.userId, { clientIds: updatedClientIds });
  }

  /**
   * Remover un clientId de un usuario por email
   */
  async removeClientFromUser(email, clientId) {
    const user = await this.getUserByEmail(email);
    if (!user) return null;

    const currentClientIds = user.clientIds || [];
    const updatedClientIds = currentClientIds.filter(id => id !== clientId);
    return await this.updateUser(user.userId, { clientIds: updatedClientIds });
  }
}

module.exports = UserRepository;
