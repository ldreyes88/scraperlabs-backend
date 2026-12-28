// src/config/plans.js

const PLANS = {
  free: {
    id: 'free',
    name: 'Plan Básico',
    priceCop: 0,
    createsEnterpriseClient: false,
    maxBots: 1,
    maxPipelines: 0,
    maxItems: 5,
    aiEnabled: false,
    allowedCapabilities: ['web_chat'],
    allowedTemplates: ['services']
  },
  basic_flows: {
    id: 'basic_flows',
    name: 'Starter',
    priceCop: 49000,
    createsEnterpriseClient: true,
    maxBots: 1,
    maxPipelines: 0,
    maxItems: 100,
    aiEnabled: false,
    allowedCapabilities: ['web_chat', 'whatsapp', 'appointments', 'catalog'],
    allowedTemplates: ['services', 'barbershop', 'ecommerce', 'store', 'distributor', 'restaurant', 'hybrid']
  },
  starter: {
    id: 'starter',
    name: 'Starter IA',
    priceCop: 79000,
    createsEnterpriseClient: true,
    maxBots: 1,
    maxPipelines: 1,
    maxItems: 300,
    aiEnabled: true,
    allowedCapabilities: ['web_chat', 'whatsapp', 'rag_scraping', 'appointments', 'catalog'],
    allowedTemplates: ['services', 'barbershop', 'ecommerce', 'store', 'distributor', 'restaurant', 'hybrid']
  },
  pro: {
    id: 'pro',
    name: 'Negocio Pro',
    priceCop: 149000,
    createsEnterpriseClient: true,
    maxBots: 2,
    maxPipelines: 2,
    maxItems: 1000,
    aiEnabled: true,
    allowedCapabilities: ['web_chat', 'whatsapp', 'rag_scraping', 'appointments', 'catalog', 'followups'],
    allowedTemplates: ['services', 'barbershop', 'ecommerce', 'store', 'distributor', 'restaurant', 'hybrid']
  },
  enterprise: {
    id: 'enterprise',
    name: 'Empresa / Escala',
    priceCop: 299000,
    createsEnterpriseClient: true,
    maxBots: 5,
    maxPipelines: 5,
    maxItems: 5000,
    aiEnabled: true,
    allowedCapabilities: ['*'],
    allowedTemplates: ['services', 'barbershop', 'ecommerce', 'store', 'distributor', 'restaurant', 'hybrid']
  }
};

const VALID_PLAN_IDS = Object.keys(PLANS);

function normalizePlanId(planId) {
  const clean = String(planId || '').trim().toLowerCase();
  if (PLANS[clean]) return clean;
  return null;
}

function getPlanConfig(planId = 'free') {
  const normalized = normalizePlanId(planId);
  return PLANS[normalized || 'free'];
}

function hasCapability(allowedCapabilities = [], capability) {
  if (!Array.isArray(allowedCapabilities)) return false;
  if (allowedCapabilities.includes('*')) return true;
  return allowedCapabilities.includes(capability);
}

/**
 * Resuelve el plan efectivo y cuotas de un usuario de DynamoDB.
 * - Si el usuario tiene `dbUser.plan` válido, usa ese plan como base.
 * - Retrocompatibilidad: usuarios empresariales antiguos sin campo `plan`
 *   conservan acceso completo tipo `pro` (y `maxBots: 3` si no tenían límite).
 * - Usuarios nuevos sin plan explícito caen en `free` (1 bot, sin IA y sin WhatsApp).
 */
function resolveUserPlan(dbUser = null) {
  if (!dbUser) {
    const freePlan = PLANS.free;
    return {
      plan: freePlan.id,
      planName: freePlan.name,
      aiEnabled: freePlan.aiEnabled,
      allowedCapabilities: [...freePlan.allowedCapabilities],
      allowedTemplates: [...freePlan.allowedTemplates],
      planLimits: {
        maxBots: freePlan.maxBots,
        maxPipelines: freePlan.maxPipelines,
        maxItems: freePlan.maxItems
      }
    };
  }

  const explicitPlanId = normalizePlanId(dbUser.plan);
  const isLegacyEnterprise =
    !explicitPlanId &&
    (dbUser.hasEnterpriseAccess === true ||
      (Array.isArray(dbUser.clientIds) && dbUser.clientIds.length > 0));

  const basePlan = explicitPlanId
    ? PLANS[explicitPlanId]
    : isLegacyEnterprise
      ? PLANS.pro
      : PLANS.free;

  const rawMaxBots = dbUser?.planLimits?.maxBots;
  const rawMaxPipelines = dbUser?.planLimits?.maxPipelines;

  const maxBots =
    rawMaxBots !== undefined && rawMaxBots !== null && !Number.isNaN(Number(rawMaxBots))
      ? Math.max(0, Number(rawMaxBots))
      : isLegacyEnterprise
        ? 3
        : basePlan.maxBots;

  const maxPipelines =
    rawMaxPipelines !== undefined && rawMaxPipelines !== null && !Number.isNaN(Number(rawMaxPipelines))
      ? Math.max(0, Number(rawMaxPipelines))
      : isLegacyEnterprise
        ? 3
        : basePlan.maxPipelines;

  const rawMaxItems = dbUser?.planLimits?.maxItems;

  const maxItems =
    rawMaxItems !== undefined && rawMaxItems !== null && !Number.isNaN(Number(rawMaxItems))
      ? Math.max(0, Number(rawMaxItems))
      : basePlan.maxItems;

  return {
    plan: basePlan.id,
    planName: basePlan.name,
    aiEnabled: basePlan.aiEnabled,
    allowedCapabilities: [...basePlan.allowedCapabilities],
    allowedTemplates: [...basePlan.allowedTemplates],
    planLimits: {
      maxBots,
      maxPipelines,
      maxItems
    }
  };
}

module.exports = {
  PLANS,
  VALID_PLAN_IDS,
  normalizePlanId,
  getPlanConfig,
  hasCapability,
  resolveUserPlan
};
