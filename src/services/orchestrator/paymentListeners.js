// src/services/orchestrator/paymentListeners.js
/**
 * Listeners desacoplados que conectan el `DomainEventBus` del módulo agnóstico de Pagos
 * con los consumidores del ecosistema de bots (`bot_order`, `bot_appointment`).
 *
 * `PaymentService` NUNCA importa `CatalogService`, `BookingService` ni `WhatsAppService`;
 * son estos listeners los que reaccionan al evento `payment.approved`.
 */
const DomainEventBus = require('../events/DomainEventBus');
const BotRepository = require('../../repositories/BotRepository');
const CatalogService = require('../CatalogService');

let registered = false;

function registerBotPaymentListeners() {
  if (registered) return;
  registered = true;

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

      // Notificar al cliente por WhatsApp si tiene teléfono registrado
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
