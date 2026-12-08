// src/middleware/tenant.js
const ClientRepository = require('../repositories/ClientRepository');
const UserRepository = require('../repositories/UserRepository');

const userRepo = new UserRepository();

const DEFAULT_PLAN_LIMITS = {
  maxBots: 3,
  maxPipelines: 3
};

const buildPersonalWorkspaceId = (user) => {
  const raw = user?.userId || user?.sub || user?.email || 'personal';
  const clean = String(raw)
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, '_')
    .replace(/_+/g, '_')
    .slice(0, 48);
  return `user_${clean}`;
};

/**
 * Middleware para resolver el contexto multi-tenant del usuario autenticado.
 * - Si es admin: req.tenant = { isAdmin: true, clientIds: [], planLimits: { maxBots: Infinity, maxPipelines: Infinity } }
 * - Si es usuario empresarial: req.tenant = { isAdmin: false, isEnterprise: true, clientIds: ['lubricantes-caribe', ...], defaultClientId: ... }
 * - Si es usuario individual (self-service): recibe automáticamente su workspace personal `user_<userId>`
 */
const resolveTenant = async (req, res, next) => {
  try {
    const user = req.user;

    // Si no hay usuario autenticado (endpoints públicos), continuar
    if (!user) {
      req.tenant = { isAdmin: false, clientIds: [], isEnterprise: false, defaultClientId: null, planLimits: DEFAULT_PLAN_LIMITS };
      return next();
    }

    const userId = user.userId || user.sub || null;
    const email = user.email ? String(user.email).toLowerCase() : null;

    // Admins tienen visibilidad y control global sin límites de cuota
    if (user.role === 'admin') {
      req.tenant = {
        isAdmin: true,
        clientIds: [],
        isEnterprise: false,
        isPersonalWorkspace: false,
        defaultClientId: 'scraperlab',
        userId,
        email,
        planLimits: { maxBots: Infinity, maxPipelines: Infinity }
      };
      return next();
    }

    // Para usuarios con rol no admin, determinar empresas asignadas y límites de plan
    let clientIds = [];
    let dbUser = null;

    if (userId) {
      dbUser = await userRepo.getUserById(userId).catch(() => null);
    }
    if (!dbUser && email) {
      dbUser = await userRepo.getUserByEmail(email).catch(() => null);
    }

    if (Array.isArray(user.clientIds) && user.clientIds.length > 0) {
      clientIds = [...user.clientIds];
    } else if (dbUser && Array.isArray(dbUser.clientIds) && dbUser.clientIds.length > 0) {
      clientIds = [...dbUser.clientIds];
    }

    // Fallback de contingencia sólo si no se encontraron clientIds en el usuario
    if (clientIds.length === 0 && email) {
      const userClients = await ClientRepository.getClientsByUser(email).catch(() => []);
      clientIds = userClients.map(c => c.clientId).filter(Boolean);
    }

    // Workspace personal automático para usuarios self-service sin empresa asignada
    const isPersonalWorkspace = clientIds.length === 0;
    if (isPersonalWorkspace) {
      clientIds = [buildPersonalWorkspaceId(dbUser || user)];
    }

    const planLimits = {
      maxBots: Number(dbUser?.planLimits?.maxBots) || DEFAULT_PLAN_LIMITS.maxBots,
      maxPipelines: Number(dbUser?.planLimits?.maxPipelines) || DEFAULT_PLAN_LIMITS.maxPipelines
    };

    req.tenant = {
      isAdmin: false,
      isEnterprise: true,
      isPersonalWorkspace,
      clientIds,
      defaultClientId: clientIds[0],
      userId: dbUser?.userId || userId,
      email: dbUser?.email || email,
      planLimits
    };

    next();
  } catch (error) {
    console.error('Error resolviendo tenant context:', error);
    const fallbackWorkspace = buildPersonalWorkspaceId(req.user);
    req.tenant = {
      isAdmin: false,
      isEnterprise: true,
      isPersonalWorkspace: true,
      clientIds: [fallbackWorkspace],
      defaultClientId: fallbackWorkspace,
      userId: req.user?.userId || null,
      email: req.user?.email || null,
      planLimits: DEFAULT_PLAN_LIMITS
    };
    next();
  }
};

module.exports = {
  resolveTenant
};
