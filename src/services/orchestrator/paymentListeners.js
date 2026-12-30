// src/services/orchestrator/paymentListeners.js
/**
 * Listeners desacoplados que conectan el `DomainEventBus` del módulo agnóstico de Pagos
 * con los consumidores del ecosistema:
 * - `plan_upgrade`: activa automáticamente el plan SaaS del usuario y aprovisiona su empresa
 * - `bot_order`: marca el pedido como `paid` y notifica al cliente por WhatsApp
 *
 * `PaymentService` NUNCA importa `CatalogService`, `BookingService`, `UserService` ni `WhatsAppService`;
 * son estos listeners los que reaccionan al evento `payment.approved`.
 */
const DomainEventBus = require('../events/DomainEventBus');
const BotRepository = require('../../repositories/BotRepository');
const CatalogService = require('../CatalogService');
const UserService = require('../UserService');
const ClientService = require('../ClientService');
const { normalizePlanId, getPlanConfig } = require('../../config/plans');
const { nowColombiaISO } = require('../../utils/time');

let registered = false;

function registerBotPaymentListeners() {
  if (registered) return;
  registered = true;

  // 1. Activación automática de planes SaaS (ScraperLabs / AgentyLabs)
  DomainEventBus.on(
    'payment.approved',
    async (event) => {
      if (event.referenceType !== 'plan_upgrade') {
        return null;
      }

      let userId = event.metadata?.userId || null;
      let rawPlan = event.metadata?.planId || event.metadata?.plan || null;
      if ((!userId || !rawPlan) && typeof event.referenceId === 'string' && event.referenceId.includes(':')) {
        const [refUser, refPlan] = event.referenceId.split(':');
        if (!userId) userId = refUser;
        if (!rawPlan) rawPlan = refPlan;
      }

      const validPlanId = normalizePlanId(rawPlan);
      if (!userId || !validPlanId) {
        console.warn(
          `[PaymentListeners] Evento plan_upgrade incompleto (userId=${userId}, plan=${rawPlan}) para pago ${event.paymentId}`
        );
        return null;
      }

      const planConfig = getPlanConfig(validPlanId);
      const existingUser = await UserService.getUserById(userId);
      if (!existingUser) {
        console.warn(`[PaymentListeners] Usuario ${userId} no encontrado para activar plan ${validPlanId}`);
        return null;
      }

      const updates = {
        plan: planConfig.id,
        planLimits: {
          maxBots: planConfig.maxBots,
          maxPipelines: planConfig.maxPipelines,
          maxItems: planConfig.maxItems
        },
        lastPaymentId: event.paymentId,
        lastPaymentProvider: event.provider,
        ...(event.metadata?.originChannel ? { lastPaymentChannel: event.metadata.originChannel } : {}),
        planActivatedAt: nowColombiaISO()
      };

      if (planConfig.createsEnterpriseClient === true) {
        updates.hasEnterpriseAccess = true;
      }

      await UserService.updateUser(userId, updates);

      let enterpriseClientId = null;
      if (planConfig.createsEnterpriseClient === true && existingUser.email) {
        const existingClientIds = Array.isArray(existingUser.clientIds) ? existingUser.clientIds : [];
        if (existingClientIds.length === 0) {
          try {
            const provisioned = await ClientService.ensureEnterpriseClientForUser(
              existingUser.email,
              existingUser.metadata?.name || existingUser.name || ''
            );
            enterpriseClientId = provisioned.clientId;
          } catch (clientErr) {
            console.warn(
              `[PaymentListeners] Error aprovisionando empresa para ${existingUser.email}:`,
              clientErr.message
            );
          }
        } else {
          enterpriseClientId = existingClientIds[0];
        }
      }

      console.log(
        `[PaymentListeners] ✅ Plan ${planConfig.id} activado automáticamente para usuario ${userId} vía pago ${event.paymentId} (${event.provider})`
      );

      if (existingUser.email) {
        try {
          const EmailService = require('../EmailService');
          const originChannel = event.metadata?.originChannel || 'scraperlabs-web';
          const isAgenty = originChannel === 'agentylabs-web';
          const brandId = isAgenty ? 'agentylabs' : 'scraperlabs';
          const brandName = isAgenty ? 'AgentyLabs' : 'ScraperLabs';
          const panelBaseUrl = isAgenty ? 'https://agentylabs.com.co' : 'https://scraperlabs.com.co';
          const fmtAmount = `$${Number(event.amount || planConfig.priceCop || 0).toLocaleString('es-CO')} COP`;

          await EmailService.sendEmail({
            brandId,
            to: existingUser.email,
            template: 'generic',
            subject: `✅ Tu ${planConfig.name} ya está activo en ${brandName}`,
            data: {
              heading: `¡${planConfig.name} activado con éxito!`,
              paragraphs: [
                `Confirmamos la aprobación de tu pago (${fmtAmount}) con referencia ${event.paymentId}.`,
                `Tu cuenta ahora cuenta con hasta ${planConfig.maxBots} agente(s) y ${planConfig.maxPipelines} pipeline(s) activos.${
                  enterpriseClientId
                    ? ` Además, aprovisionamos automáticamente tu espacio empresarial (${enterpriseClientId}).`
                    : ''
                }`
              ],
              ctaUrl: `${panelBaseUrl}/admin/profile?payment=success&plan=${planConfig.id}`,
              ctaText: `Ir a mi panel en ${brandName}`
            },
            tags: {
              event: 'plan_upgrade_approved',
              planId: planConfig.id,
              originChannel
            }
          });
        } catch (emailErr) {
          console.warn(
            `[PaymentListeners] No se pudo enviar correo de confirmación de plan a ${existingUser.email}:`,
            emailErr.message
          );
        }
      }

      return { userId, plan: planConfig.id, enterpriseClientId };
    },
    'plan_upgrade_payment_approved'
  );

  // 2. Conciliación automática de pedidos de bots (`bot_order`)
  DomainEventBus.on(
    'payment.approved',
    async (event) => {
      if (event.referenceType !== 'bot_order' || !event.botId || !event.referenceId) {
        return null;
      }

      const order = await CatalogService.findOrderByOrderId(event.botId, event.referenceId);
      if (!order) {
        console.warn(
          `[PaymentListeners] Orden ${event.referenceId} no encontrada en bot ${event.botId} para pago ${event.paymentId}`
        );
        return null;
      }

      const bot = await BotRepository.getById(event.botId).catch(() => null);
      if (order.status !== 'paid') {
        await CatalogService.updateOrderStatus(event.botId, order.sk, 'paid', {
          bot,
          notifyCustomer: false
        });
      }

      const toPhone = String(order.customerPhone || '').replace(/\D/g, '');
      if (toPhone && bot) {
        try {
          const WhatsAppService = require('../WhatsAppService');
          const fmtAmount = `$${Number(event.amount || order.total || 0).toLocaleString('es-CO')}`;
          await WhatsAppService.sendTextMessage({
            to: toPhone,
            text: `✅ *¡Pago confirmado para tu pedido #${order.orderId}!*\n\nRecibimos tu pago de *${fmtAmount}* (${event.provider}) en *${bot.name}*. Tu pedido ya pasó a despacho 🙌.`,
            bot
          });
        } catch (waErr) {
          console.warn('[PaymentListeners] No se pudo notificar pago al cliente por WhatsApp:', waErr.message);
        }
      }

      return { updatedOrderId: order.orderId, status: 'paid' };
    },
    'bot_order_payment_approved'
  );
}

module.exports = { registerBotPaymentListeners };
