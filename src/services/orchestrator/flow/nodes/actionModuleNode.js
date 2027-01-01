// src/services/orchestrator/flow/nodes/actionModuleNode.js
/**
 * Nodo ACTION_MODULE: ejecuta un módulo de negocio probado como un solo bloque
 * dentro del flujo visual (`order`, `booking`, `lead_capture`, `live_commerce`, `payment`, `human_handoff`).
 *
 * Mantiene estado único con `CartStateService` y `pendingBooking`, y si el módulo completa
 * su transacción (ej. pedido o cita confirmada) puede encadenar hacia `node.onComplete`
 * (por ejemplo, un nodo `RUN_PIPELINE` o `payment`).
 */
const OrderFlowService = require('../../../OrderFlowService');
const BookingFlowService = require('../../../BookingFlowService');
const PaymentService = require('../../../PaymentService');
const TemplateEngine = require('../../../pipeline/TemplateEngine');
const { handleCatalog } = require('../../handlers/catalogHandler');
const { handleBooking } = require('../../handlers/bookingHandler');
const { handleLead } = require('../../handlers/leadHandler');
const { handleWhatsAppHandoff } = require('../../handlers/whatsappHandoffHandler');
const { handleLiveProductSearch, handleGiftAdvisor } = require('../../handlers/liveCommerceHandler');

const ORDER_COMPLETED_ACTIONS = new Set(['ORDER_CONFIRMED', 'ORDER_FLOW_CONFIRMED']);
const BOOKING_COMPLETED_ACTIONS = new Set(['BOOKING_CONFIRMED', 'BOOKING_FLOW_CONFIRMED']);

async function handleActionModule({
  node,
  flowState,
  botConfig,
  bot,
  botId,
  session,
  sessionId,
  message,
  history = [],
  channel = 'web',
  mode = null,
  metadata = {},
  userContact = null
}) {
  const cfg = node.config || {};
  const moduleType = String(cfg.module || 'lead_capture').toLowerCase();
  const replyId = String(metadata?.interactiveReplyId || '').trim();
  const aiEnabled = botConfig?.aiConfig?.enabled && botConfig?.aiConfig?.mode !== 'off';
  const entities = flowState?.vars?.lastEntities || {};

  // 1. MÓDULO DE PEDIDOS Y CARRITO
  if (moduleType === 'order') {
    let res = await OrderFlowService.tryHandle({
      message,
      bot,
      botConfig,
      session,
      userContact,
      channel,
      sessionId,
      interactiveReplyId: replyId
    });

    if (!res && aiEnabled) {
      res = await handleCatalog({
        botConfig,
        bot,
        botId,
        sessionId,
        session,
        message,
        history,
        channel,
        userContact,
        intent: 'ORDER',
        entities
      });
    }

    if (!res) {
      // Fallback determinista: mostrar menú de pedidos
      const profile = OrderFlowService.resolveProfile(bot, botConfig);
      res = OrderFlowService.buildMenuResponse(bot, { items: [] }, profile, botConfig.template);
    }

    const completed = ORDER_COMPLETED_ACTIONS.has(res.action);
    if (completed && node.onComplete) {
      return {
        status: 'CONTINUE',
        nextNodeId: node.onComplete,
        intent: 'ORDER',
        action: res.action,
        actionData: res.actionData || null,
        reply: res.reply,
        interactiveOptions: res.interactiveOptions || null,
        varsPatch: {
          lastOrderId: res.actionData?.orderId || null,
          lastOrderTotal: res.actionData?.total || null
        },
        traceDetail: 'Pedido confirmado -> encadena a siguiente paso'
      };
    }

    return {
      status: 'WAIT_INPUT',
      resumeNodeId: completed ? node.next || null : node.id,
      intent: 'ORDER',
      action: res.action || 'ORDER_FLOW',
      actionData: res.actionData || null,
      reply: res.reply,
      interactiveOptions: res.interactiveOptions || null,
      traceDetail: completed ? 'Pedido confirmado' : `En flujo de pedido (${res.action || 'activo'})`
    };
  }

  // 2. MÓDULO DE CITAS Y AGENDA
  if (moduleType === 'booking') {
    let res = await BookingFlowService.tryHandle({
      message,
      bot,
      session,
      userContact,
      channel,
      sessionId,
      interactiveReplyId: replyId
    });

    if (!res && aiEnabled) {
      res = await handleBooking({
        botConfig,
        bot,
        botId,
        sessionId,
        session,
        message,
        history,
        channel,
        userContact,
        intent: 'BOOKING',
        entities
      });
    }

    if (!res) {
      const profile = BookingFlowService.resolveProfile(bot);
      res = BookingFlowService.buildMenuResponse(bot, profile);
    }

    const completed = BOOKING_COMPLETED_ACTIONS.has(res.action);
    if (completed && node.onComplete) {
      return {
        status: 'CONTINUE',
        nextNodeId: node.onComplete,
        intent: 'BOOKING',
        action: res.action,
        actionData: res.actionData || null,
        reply: res.reply,
        interactiveOptions: res.interactiveOptions || null,
        varsPatch: {
          lastAppointmentId: res.actionData?.appointmentId || null
        },
        traceDetail: 'Cita confirmada -> encadena a siguiente paso'
      };
    }

    return {
      status: 'WAIT_INPUT',
      resumeNodeId: completed ? node.next || null : node.id,
      intent: 'BOOKING',
      action: res.action || 'BOOKING_FLOW',
      actionData: res.actionData || null,
      reply: res.reply,
      interactiveOptions: res.interactiveOptions || null,
      traceDetail: completed ? 'Cita confirmada' : `En flujo de citas (${res.action || 'activo'})`
    };
  }

  // 3. MÓDULO DE CAPTURA DE LEADS
  if (moduleType === 'lead_capture') {
    const res = await handleLead({
      botConfig,
      bot,
      botId,
      sessionId,
      session,
      message,
      history,
      channel,
      userContact,
      intent: 'LEAD',
      entities
    });

    return {
      status: 'WAIT_INPUT',
      resumeNodeId: node.next || node.id,
      intent: 'LEAD',
      action: res?.action || 'LEAD_CAPTURE',
      actionData: res?.actionData || null,
      reply: res?.reply || '',
      interactiveOptions: res?.interactiveOptions || null,
      traceDetail: 'Lead calificado / capturado'
    };
  }

  // 4. MÓDULO LIVE COMMERCE (COMPARADOR / REGALOS)
  if (moduleType === 'live_commerce') {
    const isGift = mode === 'gift_advisor' || flowState?.vars?.lastIntent === 'GIFT_ADVICE';
    const handler = isGift ? handleGiftAdvisor : handleLiveProductSearch;
    const res = await handler({
      botConfig,
      bot,
      botId,
      sessionId,
      session,
      message,
      history,
      channel,
      mode,
      userContact,
      intent: isGift ? 'GIFT_ADVICE' : 'PRODUCT',
      entities
    });

    return {
      status: 'WAIT_INPUT',
      resumeNodeId: node.next || node.id,
      intent: isGift ? 'GIFT_ADVICE' : 'PRODUCT',
      action: res?.action || 'LIVE_COMMERCE',
      actionData: res?.actionData || null,
      reply: res?.reply || '',
      interactiveOptions: res?.interactiveOptions || null,
      traceDetail: isGift ? 'Asesor de regalos' : 'Comparación en vivo'
    };
  }

  // 5. MÓDULO DE COBRO AGNÓSTICO (PaymentService)
  if (moduleType === 'payment') {
    const state = { vars: flowState?.vars || {}, bot: { name: bot?.name || '' } };
    const amount = Number(
      TemplateEngine.resolveTemplate(cfg.amount || '{{vars.lastOrderTotal}}', state) ||
        flowState?.vars?.selectedItemPrice ||
        0
    );
    const description = String(
      TemplateEngine.resolveTemplate(cfg.description || `Pago en ${bot?.name || botId}`, state)
    );

    if (amount > 0) {
      const payment = await PaymentService.createPaymentIntent({
        tenantId: bot.clientId || botId,
        referenceType: cfg.referenceType || 'bot_flow_payment',
        referenceId: flowState?.vars?.lastOrderId || flowState?.vars?.lastAppointmentId || sessionId,
        amount,
        currency: cfg.currency || bot?.commerceConfig?.currency || 'COP',
        description,
        provider: cfg.provider || undefined,
        paymentConfig: bot.paymentConfig,
        customer: {
          name: userContact?.name || session?.leadData?.name || '',
          phone: userContact?.phone || session?.leadData?.phone || ''
        }
      }).catch((err) => {
        console.warn('[ActionModuleNode:payment] No se pudo crear intención de pago:', err.message);
        return null;
      });

      if (payment) {
        const payText = payment.paymentUrl
          ? `💳 Aquí tienes tu enlace seguro de pago por *$${amount.toLocaleString('es-CO')}*:\n${payment.paymentUrl}`
          : payment.instructions || `💳 Pago registrado por *$${amount.toLocaleString('es-CO')}*.`;
        return {
          status: 'WAIT_INPUT',
          resumeNodeId: node.next || null,
          intent: 'PAYMENT',
          action: 'PAYMENT_LINK_CREATED',
          actionData: { paymentId: payment.paymentId, paymentUrl: payment.paymentUrl || null },
          reply: payText,
          varsPatch: { lastPaymentId: payment.paymentId, lastPaymentUrl: payment.paymentUrl || null },
          traceDetail: `Enlace de pago generado ($${amount})`
        };
      }
    }

    return {
      status: 'CONTINUE',
      nextNodeId: node.next || null,
      traceDetail: 'Sin monto para pago -> continúa'
    };
  }

  // 6. ESCALACIÓN A HUMANO / WHATSAPP
  const res = await handleWhatsAppHandoff({
    botConfig,
    bot,
    botId,
    session,
    sessionId,
    message,
    channel,
    userContact,
    entities
  });

  return {
    status: 'END',
    nextNodeId: node.next || null,
    intent: 'WHATSAPP',
    action: res?.action || 'HUMAN_HANDOFF',
    actionData: res?.actionData || null,
    reply: res?.reply || '',
    interactiveOptions: res?.interactiveOptions || null,
    traceDetail: 'Escalado a asesor humano'
  };
}

module.exports = { handleActionModule };
