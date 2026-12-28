const UserService = require('../services/UserService');
const CognitoService = require('../services/CognitoService');
const ClientService = require('../services/ClientService');
const { getPlanConfig, normalizePlanId } = require('../config/plans');

const userService = new UserService();
const cognitoService = new CognitoService();

/**
 * GET /api/users
 * Listar todos los usuarios (solo admin)
 */
const getAllUsers = async (req, res) => {
  try {
    const { limit, lastEvaluatedKey, role, status } = req.query;

    const options = {
      limit: limit ? parseInt(limit) : 50,
      lastEvaluatedKey: lastEvaluatedKey ? JSON.parse(lastEvaluatedKey) : undefined,
      filterByRole: role,
      filterByStatus: status !== undefined ? status === 'true' : undefined
    };

    const result = await userService.listUsers(options);

    res.json({
      users: result.users,
      pagination: {
        count: result.count,
        lastEvaluatedKey: result.lastEvaluatedKey
      }
    });
  } catch (error) {
    console.error('Error listando usuarios:', error);
    
    res.status(500).json({ 
      error: 'InternalServerError',
      message: 'Error obteniendo lista de usuarios' 
    });
  }
};

/**
 * GET /api/users/stats
 * Obtener estadísticas de usuarios (solo admin)
 */
const getUserStats = async (req, res) => {
  try {
    const stats = await userService.getUserStats();

    res.json({
      stats
    });
  } catch (error) {
    console.error('Error obteniendo estadísticas:', error);
    
    res.status(500).json({ 
      error: 'InternalServerError',
      message: 'Error obteniendo estadísticas' 
    });
  }
};

/**
 * GET /api/users/:userId
 * Obtener un usuario específico
 */
const getUser = async (req, res) => {
  try {
    const { userId } = req.params;

    const user = await userService.getUserById(userId);

    res.json({
      user
    });
  } catch (error) {
    console.error('Error obteniendo usuario:', error);
    
    if (error.message.includes('no encontrado')) {
      return res.status(404).json({ 
        error: 'NotFoundError',
        message: 'Usuario no encontrado' 
      });
    }

    res.status(500).json({ 
      error: 'InternalServerError',
      message: 'Error obteniendo usuario' 
    });
  }
};

/**
 * POST /api/users
 * Crear nuevo usuario (solo admin)
 */
const createUser = async (req, res) => {
  try {
    const { email, password, role, hasEnterpriseAccess, name, metadata, clientIds, plan, planLimits } = req.body;

    // Validaciones
    if (!email || !password) {
      return res.status(400).json({ 
        error: 'ValidationError',
        message: 'Email y password son requeridos' 
      });
    }

    const validRoles = ['admin', 'user', 'api_user'];
    if (role && !validRoles.includes(role)) {
      return res.status(400).json({ 
        error: 'ValidationError',
        message: `Rol inválido. Válidos: ${validRoles.join(', ')}` 
      });
    }

    const mergedMetadata = {
      ...(metadata && typeof metadata === 'object' ? metadata : {}),
      ...(name !== undefined && String(name).trim() ? { name: String(name).trim() } : {})
    };
    const enterpriseEnabled = hasEnterpriseAccess === true || hasEnterpriseAccess === 'true';

    // Crear en Cognito primero
    const cognitoResult = await cognitoService.signUp(email, password, mergedMetadata);

    // Establecer el rol en Cognito (custom:role) para todos los usuarios
    const userRole = role || 'user';
    await cognitoService.updateUserAttributes(email, {
      'custom:role': userRole
    });

    const resolvedPlanConfig = getPlanConfig(plan || (enterpriseEnabled ? 'pro' : 'free'));
    const shouldProvisionEnterprise =
      enterpriseEnabled || resolvedPlanConfig.createsEnterpriseClient === true;
    const resolvedPlanLimits = {
      maxBots:
        planLimits && planLimits.maxBots !== undefined && !Number.isNaN(Number(planLimits.maxBots))
          ? Math.max(0, Number(planLimits.maxBots))
          : resolvedPlanConfig.maxBots,
      maxPipelines:
        planLimits && planLimits.maxPipelines !== undefined && !Number.isNaN(Number(planLimits.maxPipelines))
          ? Math.max(0, Number(planLimits.maxPipelines))
          : resolvedPlanConfig.maxPipelines
    };

    // Crear en DynamoDB
    let user = await userService.createUser({
      userId: cognitoResult.userSub,
      email,
      role: userRole,
      hasEnterpriseAccess: shouldProvisionEnterprise,
      plan: resolvedPlanConfig.id,
      planLimits: resolvedPlanLimits,
      metadata: mergedMetadata
    });

    // Asociar a empresas si fueron seleccionadas, o aprovisionar automáticamente con el correo en planes superiores
    if (shouldProvisionEnterprise) {
      const uniqueClientIds = Array.isArray(clientIds) ? [...new Set(clientIds.filter(Boolean))] : [];
      if (uniqueClientIds.length > 0) {
        for (const clientId of uniqueClientIds) {
          try {
            await ClientService.addUserToClient(clientId, email);
          } catch (clientErr) {
            console.warn(`[createUser] No se pudo asociar ${email} al cliente ${clientId}:`, clientErr.message);
          }
        }
      } else {
        try {
          await ClientService.ensureEnterpriseClientForUser(email, mergedMetadata.name || '');
        } catch (clientErr) {
          console.warn(`[createUser] No se pudo aprovisionar cliente empresarial para ${email}:`, clientErr.message);
        }
      }
      try {
        user = await userService.getUserById(user.userId);
      } catch (refreshErr) {
        console.warn('[createUser] Error recargando usuario tras asignar clientes:', refreshErr.message);
      }
    }

    res.status(201).json({
      message: 'Usuario creado exitosamente',
      user
    });
  } catch (error) {
    console.error('Error creando usuario:', error);
    
    if (error.message.includes('ya está registrado')) {
      return res.status(409).json({ 
        error: 'ConflictError',
        message: 'El email ya está registrado' 
      });
    }

    res.status(500).json({ 
      error: 'InternalServerError',
      message: 'Error creando usuario' 
    });
  }
};

/**
 * PUT /api/users/:userId
 * Actualizar usuario (solo admin)
 */
const updateUser = async (req, res) => {
  try {
    const { userId } = req.params;
    const updates = { ...(req.body || {}) };

    // Verificar que el usuario existe
    const existingUser = await userService.getUserById(userId);

    // No permitir actualizar campos inmutables
    delete updates.userId;
    delete updates.email;
    delete updates.createdAt;
    delete updates.password;

    // Normalizar nombre dentro de metadata preservando atributos existentes
    if (updates.name !== undefined || (updates.metadata && typeof updates.metadata === 'object')) {
      const nextMetadata = {
        ...(existingUser.metadata && typeof existingUser.metadata === 'object' ? existingUser.metadata : {}),
        ...(updates.metadata && typeof updates.metadata === 'object' ? updates.metadata : {})
      };
      if (updates.name !== undefined) {
        nextMetadata.name = String(updates.name).trim();
      }
      updates.metadata = nextMetadata;
      delete updates.name;
    }

    // Normalizar acceso empresarial como booleano explícito
    if (updates.hasEnterpriseAccess !== undefined) {
      updates.hasEnterpriseAccess =
        updates.hasEnterpriseAccess === true || updates.hasEnterpriseAccess === 'true';
    }

    const autoProvisionEnterprise = updates.autoProvisionEnterprise === true;
    delete updates.autoProvisionEnterprise;

    // Normalizar plan y planLimits
    if (updates.plan !== undefined) {
      const validPlan = normalizePlanId(updates.plan);
      if (!validPlan) {
        return res.status(400).json({
          error: 'ValidationError',
          message: 'Plan inválido. Planes válidos: free, basic_flows, starter, pro, enterprise'
        });
      }
      updates.plan = validPlan;
      const cfg = getPlanConfig(validPlan);
      if (!updates.planLimits) {
        updates.planLimits = {
          maxBots: cfg.maxBots,
          maxPipelines: cfg.maxPipelines
        };
      }
      if (cfg.createsEnterpriseClient && updates.hasEnterpriseAccess === undefined) {
        updates.hasEnterpriseAccess = true;
      }
    }

    if (updates.planLimits && typeof updates.planLimits === 'object') {
      const baseCfg = getPlanConfig(updates.plan || existingUser.plan || 'free');
      updates.planLimits = {
        maxBots:
          updates.planLimits.maxBots !== undefined && !Number.isNaN(Number(updates.planLimits.maxBots))
            ? Math.max(0, Number(updates.planLimits.maxBots))
            : baseCfg.maxBots,
        maxPipelines:
          updates.planLimits.maxPipelines !== undefined && !Number.isNaN(Number(updates.planLimits.maxPipelines))
            ? Math.max(0, Number(updates.planLimits.maxPipelines))
            : baseCfg.maxPipelines
      };
    }

    // Validar isActive
    if (updates.isActive !== undefined) {
      const nextActive = updates.isActive === true || updates.isActive === 'true';
      if (userId === req.user.userId && !nextActive) {
        return res.status(400).json({
          error: 'ValidationError',
          message: 'No puedes desactivar tu propia cuenta'
        });
      }
      updates.isActive = nextActive;
    }

    // Validar y sincronizar cambio de rol con Cognito si cambió
    if (updates.role !== undefined && updates.role !== existingUser.role) {
      const validRoles = ['admin', 'user', 'api_user'];
      if (!validRoles.includes(updates.role)) {
        return res.status(400).json({
          error: 'ValidationError',
          message: `Rol inválido. Válidos: ${validRoles.join(', ')}`
        });
      }
      if (userId === req.user.userId) {
        return res.status(400).json({
          error: 'ValidationError',
          message: 'No puedes cambiar tu propio rol'
        });
      }
      try {
        await cognitoService.updateUserAttributes(existingUser.email, {
          'custom:role': updates.role
        });
        await cognitoService.adminSignOutUser(existingUser.email);
      } catch (cognitoError) {
        console.warn('[updateUser] Error actualizando rol en Cognito:', cognitoError.message);
      }
    }

    // Sincronizar empresas asignadas (bidireccional con ScraperLab-Clients)
    if (Array.isArray(updates.clientIds) && existingUser.email) {
      const desiredClientIds = [...new Set(updates.clientIds.filter(Boolean))];
      let currentClientIds = Array.isArray(existingUser.clientIds) ? [...existingUser.clientIds] : [];
      try {
        const userClientsRes = await ClientService.getClientsByUser(existingUser.email);
        const clientsFromTable = (userClientsRes?.clients || []).map((c) => c.clientId);
        currentClientIds = [...new Set([...currentClientIds, ...clientsFromTable])];
      } catch (fetchErr) {
        console.warn('[updateUser] Error consultando clientes actuales del usuario:', fetchErr.message);
      }

      const toAdd = desiredClientIds.filter((id) => !currentClientIds.includes(id));
      const toRemove = currentClientIds.filter((id) => !desiredClientIds.includes(id));

      for (const clientId of toAdd) {
        try {
          await ClientService.addUserToClient(clientId, existingUser.email);
        } catch (addErr) {
          if (!String(addErr.message || '').includes('ya está asignado')) {
            console.warn(`[updateUser] Error agregando ${existingUser.email} a ${clientId}:`, addErr.message);
          }
        }
      }

      for (const clientId of toRemove) {
        try {
          await ClientService.removeUserFromClient(clientId, existingUser.email);
        } catch (remErr) {
          console.warn(`[updateUser] Error removiendo ${existingUser.email} de ${clientId}:`, remErr.message);
        }
      }

      updates.clientIds = desiredClientIds;
    }

    let user = await userService.updateUser(userId, updates);

    // Si cambió a un plan empresarial (o se solicitó aprovisionamiento) y aún no tiene empresas asignadas,
    // crear automáticamente el cliente empresarial con su correo electrónico.
    const nextPlanCfg = getPlanConfig(user.plan || 'free');
    const existingLinkedIds = Array.isArray(user.clientIds) ? user.clientIds.filter(Boolean) : [];
    if (
      existingUser.email &&
      (autoProvisionEnterprise || (updates.plan !== undefined && nextPlanCfg.createsEnterpriseClient)) &&
      user.hasEnterpriseAccess &&
      existingLinkedIds.length === 0
    ) {
      try {
        await ClientService.ensureEnterpriseClientForUser(
          existingUser.email,
          user.metadata?.name || user.name || ''
        );
        user = await userService.getUserById(userId);
      } catch (provErr) {
        console.warn(`[updateUser] Error aprovisionando cliente empresarial para ${existingUser.email}:`, provErr.message);
      }
    }

    res.json({
      message: 'Usuario actualizado exitosamente',
      user
    });
  } catch (error) {
    console.error('Error actualizando usuario:', error);
    
    if (error.message.includes('no encontrado')) {
      return res.status(404).json({ 
        error: 'NotFoundError',
        message: 'Usuario no encontrado' 
      });
    }

    res.status(500).json({ 
      error: 'InternalServerError',
      message: 'Error actualizando usuario' 
    });
  }
};

/**
 * DELETE /api/users/:userId
 * Eliminar usuario (soporta ?permanent=true para borrado definitivo de DynamoDB/Cognito, o soft delete)
 */
const deleteUser = async (req, res) => {
  try {
    const { userId } = req.params;
    const isPermanent = req.query.permanent === 'true';

    // No permitir que un admin se elimine a sí mismo
    if (userId === req.user.userId) {
      return res.status(400).json({ 
        error: 'ValidationError',
        message: 'No puedes eliminar tu propia cuenta' 
      });
    }

    if (isPermanent) {
      // 1. Obtener datos del usuario antes de borrar
      let user = null;
      try {
        user = await userService.getUserById(userId);
      } catch (e) {
        // Podría no existir en DB
      }

      // 2. Eliminar permanentemente de DynamoDB
      await userService.deleteUserPermanently(userId);

      // 3. Si tiene email, removerlo de la lista de empresas (Clients)
      if (user?.email) {
        try {
          const { dynamoDB, TABLES } = require('../config/database');
          const { ScanCommand, UpdateCommand } = require('@aws-sdk/lib-dynamodb');
          const scanRes = await dynamoDB.send(new ScanCommand({ TableName: TABLES.CLIENTS }));
          for (const clientItem of scanRes.Items || []) {
            if (clientItem.allowedUsers && clientItem.allowedUsers.includes(user.email)) {
              const updatedUsers = clientItem.allowedUsers.filter(e => e !== user.email);
              await dynamoDB.send(new UpdateCommand({
                TableName: TABLES.CLIENTS,
                Key: { clientId: clientItem.clientId },
                UpdateExpression: 'SET allowedUsers = :allowedUsers',
                ExpressionAttributeValues: { ':allowedUsers': updatedUsers }
              }));
            }
          }
        } catch (clientErr) {
          console.warn('[deleteUser] Error limpiando usuario de clients:', clientErr.message);
        }
      }

      // 4. Intentar eliminar de Cognito si corresponde
      try {
        // En Cognito el username puede ser el sub o el email o Google_<id>
        if (user?.email) {
          await cognitoService.deleteUser(user.email);
        }
        await cognitoService.deleteUser(userId);
      } catch (cognitoErr) {
        console.warn('[deleteUser] Error eliminando en Cognito:', cognitoErr.message);
      }

      return res.json({
        message: 'Usuario eliminado permanentemente'
      });
    }

    // Soft delete por defecto
    await userService.deleteUser(userId);

    res.json({
      message: 'Usuario desactivado exitosamente'
    });
  } catch (error) {
    console.error('Error eliminando usuario:', error);
    
    res.status(500).json({ 
      error: 'InternalServerError',
      message: 'Error eliminando usuario' 
    });
  }
};

/**
 * PUT /api/users/:userId/role
 * Cambiar rol de usuario (solo admin)
 */
const changeUserRole = async (req, res) => {
  try {
    const { userId } = req.params;
    const { role } = req.body;

    if (!role) {
      return res.status(400).json({ 
        error: 'ValidationError',
        message: 'Rol es requerido' 
      });
    }

    // No permitir que un admin cambie su propio rol
    if (userId === req.user.userId) {
      return res.status(400).json({ 
        error: 'ValidationError',
        message: 'No puedes cambiar tu propio rol' 
      });
    }

    // Actualizar en DynamoDB
    const user = await userService.changeUserRole(userId, role);

    // Actualizar en Cognito (atributo custom:role)
    let cognitoResult = null;
    try {
      cognitoResult = await cognitoService.updateUserAttributes(user.email, {
        'custom:role': role
      });

      // Invalidar todas las sesiones del usuario para forzar re-login
      // Esto asegura que el nuevo JWT tenga el rol actualizado
      await cognitoService.adminSignOutUser(user.email);
      
      console.log(`✅ Rol actualizado en Cognito y sesiones invalidadas para: ${user.email}`);
    } catch (cognitoError) {
      console.error('⚠️  Error actualizando Cognito, pero el usuario fue actualizado en DynamoDB:', cognitoError);
      // No fallar la operación si Cognito falla, el rol está actualizado en DB
    }

    res.json({
      message: 'Rol actualizado exitosamente',
      user,
      requiresRelogin: true,
      info: cognitoResult?.success 
        ? 'El usuario debe cerrar sesión y volver a iniciar sesión para que el cambio tome efecto.'
        : 'Rol actualizado en la base de datos. El usuario debe contactar al administrador si tiene problemas de permisos.',
      cognitoUpdated: cognitoResult?.success || false
    });
  } catch (error) {
    console.error('Error cambiando rol:', error);
    
    if (error.message.includes('Rol inválido')) {
      return res.status(400).json({ 
        error: 'ValidationError',
        message: error.message 
      });
    }

    res.status(500).json({ 
      error: 'InternalServerError',
      message: 'Error cambiando rol de usuario' 
    });
  }
};

/**
 * POST /api/users/:userId/api-key
 * Generar API key para usuario (solo admin)
 */
const generateApiKey = async (req, res) => {
  try {
    const { userId } = req.params;

    const result = await userService.generateApiKey(userId);

    res.json({
      message: 'API key generada exitosamente',
      apiKey: result.apiKey, // Mostrar completa solo esta vez
      user: result.user,
      warning: 'Guarda esta API key en un lugar seguro. No podrás verla de nuevo.'
    });
  } catch (error) {
    console.error('Error generando API key:', error);

    if (error.statusCode === 403) {
      return res.status(403).json({
        error: 'Forbidden',
        message: error.message
      });
    }
    
    res.status(500).json({ 
      error: 'InternalServerError',
      message: 'Error generando API key' 
    });
  }
};

/**
 * DELETE /api/users/:userId/api-key
 * Revocar API key de usuario (solo admin)
 */
const revokeApiKey = async (req, res) => {
  try {
    const { userId } = req.params;

    const user = await userService.revokeApiKey(userId);

    res.json({
      message: 'API key revocada exitosamente',
      user
    });
  } catch (error) {
    console.error('Error revocando API key:', error);
    
    res.status(500).json({ 
      error: 'InternalServerError',
      message: 'Error revocando API key' 
    });
  }
};

/**
 * PUT /api/users/:userId/status
 * Activar/desactivar usuario (solo admin)
 */
const toggleUserStatus = async (req, res) => {
  try {
    const { userId } = req.params;
    const { isActive } = req.body;

    if (isActive === undefined) {
      return res.status(400).json({ 
        error: 'ValidationError',
        message: 'isActive es requerido' 
      });
    }

    // No permitir desactivar la propia cuenta
    if (userId === req.user.userId) {
      return res.status(400).json({ 
        error: 'ValidationError',
        message: 'No puedes desactivar tu propia cuenta' 
      });
    }

    const user = await userService.toggleUserStatus(userId, isActive);

    res.json({
      message: `Usuario ${isActive ? 'activado' : 'desactivado'} exitosamente`,
      user
    });
  } catch (error) {
    console.error('Error cambiando estado de usuario:', error);
    
    res.status(500).json({ 
      error: 'InternalServerError',
      message: 'Error cambiando estado de usuario' 
    });
  }
};

module.exports = {
  getAllUsers,
  getUserStats,
  getUser,
  createUser,
  updateUser,
  deleteUser,
  changeUserRole,
  generateApiKey,
  revokeApiKey,
  toggleUserStatus
};
