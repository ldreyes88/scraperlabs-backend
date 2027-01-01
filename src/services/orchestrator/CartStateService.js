// src/services/orchestrator/CartStateService.js
/**
 * Fuente única de verdad para el estado del carrito, moneda, modalidades de entrega,
 * medios de pago y horarios comerciales.
 *
 * Compartido entre:
 * - `OrderFlowService` (flujo determinista guiado de botones / 0 tokens)
 * - `catalogHandler` (asistente de catálogo y pedidos con IA)
 * - `IntentRouter` (atajos 0-tokens y contexto del carrito activo)
 *
 * Garantiza que un cliente pueda mezclar botones y preguntas libres sin perder ítems
 * y mantiene retrocompatibilidad con sesiones antiguas (`orderFlow` y `pendingOrder`).
 */
const ChatSessionRepository = require('../../repositories/ChatSessionRepository');
const { nowColombiaISO } = require('../../utils/time');

const DEFAULT_PAYMENT_CATALOG = {
  contra_entrega: {
    id: 'contra_entrega',
    label: '💵 Contra entrega',
    keywords: ['contra', 'contra entrega', 'efectivo', 'cash']
  },
  nequi: {
    id: 'nequi',
    label: '💜 Transferencia Nequi',
    keywords: ['nequi']
  },
  daviplata: {
    id: 'daviplata',
    label: '❤️ Daviplata',
    keywords: ['daviplata']
  },
  transferencia: {
    id: 'transferencia',
    label: '🏦 Transferencia',
    keywords: ['transferencia', 'transfer', 'bancolombia', 'pse', 'bre-b', 'breb']
  },
  tarjeta: {
    id: 'tarjeta',
    label: '💳 Tarjeta / Datáfono',
    keywords: ['tarjeta', 'datafono', 'datáfono', 'credito', 'debito']
  },
  wompi: {
    id: 'wompi',
    label: '💳 Pago en línea (Wompi)',
    keywords: ['wompi', 'online', 'linea', 'link', 'pse'],
    provider: 'wompi',
    online: true
  },
  bold: {
    id: 'bold',
    label: '💳 Pago en línea (Bold)',
    keywords: ['bold', 'online', 'linea', 'link'],
    provider: 'bold',
    online: true
  }
};

const DEFAULT_ORDER_STATUS_LABELS = {
  pending: '⏳ Recibido (pendiente de preparación)',
  preparing: '👨‍🍳 En preparación',
  shipped: '🛵 En camino',
  delivered: '✅ Entregado',
  paid: '💳 Pagado',
  cancelled: '❌ Cancelado'
};

function normalizeText(str = '') {
  return String(str || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();
}

function createEmptyCartState() {
  return {
    step: 'MENU',
    pendingProduct: null,
    items: [],
    deliveryMode: null,
    address: '',
    paymentMethod: '',
    customerName: '',
    notes: '',
    lastOrderId: null,
    catalogPage: 0
  };
}

class CartStateService {
  static normalizeText(str = '') {
    return normalizeText(str);
  }

  /**
   * Construye el perfil declarativo de comercio a partir de `bot.commerceConfig` y la plantilla.
   * Ningún pago, modalidad de entrega, paso de checkout ni moneda queda hardcodeado.
   */
  static buildCommerceProfile(bot = {}, template = {}) {
    const commerceCfg = bot?.commerceConfig || {};
    const flowCfg = commerceCfg.orderFlow || {};
    const isRestaurantMode = Boolean(commerceCfg.restaurantMode) || template?.id === 'restaurant';

    const locale = flowCfg.locale || commerceCfg.locale || 'es-CO';
    const currency = flowCfg.currency || commerceCfg.currency || 'COP';
    const currencySymbol = flowCfg.currencySymbol || commerceCfg.currencySymbol || '$';

    const defaultBaseFee = Number(commerceCfg.deliveryFee) || 0;
    const defaultFreeMin = Number(commerceCfg.freeDeliveryMin) || 0;
    const pickupLabel = template?.pickupLabel || 'Recoger en tienda';

    // 1. Modalidades de entrega configurables
    let deliveryModes;
    if (Array.isArray(flowCfg.deliveryModes)) {
      deliveryModes = flowCfg.deliveryModes.map((m) => ({
        id: String(m.id || '').trim(),
        label: m.label || m.id,
        shortLabel: m.shortLabel || m.label || m.id,
        requiresAddress: m.requiresAddress !== undefined ? Boolean(m.requiresAddress) : m.id !== 'retiro',
        fee: m.fee !== undefined ? Number(m.fee) || 0 : m.id === 'retiro' ? 0 : defaultBaseFee,
        freeMin: m.freeMin !== undefined ? Number(m.freeMin) || 0 : m.id === 'retiro' ? 0 : defaultFreeMin,
        pickupAddress: m.pickupAddress || commerceCfg.pickupAddress || '',
        keywords: Array.isArray(m.keywords) ? m.keywords : [normalizeText(m.label || m.id)]
      })).filter((m) => m.id);
    } else if (Array.isArray(commerceCfg.deliveryModes)) {
      deliveryModes = commerceCfg.deliveryModes.map((m) =>
        typeof m === 'string'
          ? m === 'retiro'
            ? {
                id: 'retiro',
                label: `🏪 ${pickupLabel}`,
                shortLabel: pickupLabel,
                requiresAddress: false,
                fee: 0,
                freeMin: 0,
                pickupAddress: commerceCfg.pickupAddress || '',
                keywords: ['retiro', 'recoger', 'tienda', 'local', 'punto']
              }
            : {
                id: m,
                label: m === 'domicilio' ? '🛵 Domicilio' : m,
                shortLabel: m === 'domicilio' ? 'Domicilio' : m,
                requiresAddress: true,
                fee: defaultBaseFee,
                freeMin: defaultFreeMin,
                pickupAddress: '',
                keywords: [normalizeText(m), 'envio', 'domicilio']
              }
          : {
              id: String(m.id || '').trim(),
              label: m.label || m.id,
              shortLabel: m.shortLabel || m.label || m.id,
              requiresAddress: m.requiresAddress !== undefined ? Boolean(m.requiresAddress) : m.id !== 'retiro',
              fee: m.fee !== undefined ? Number(m.fee) || 0 : m.id === 'retiro' ? 0 : defaultBaseFee,
              freeMin: m.freeMin !== undefined ? Number(m.freeMin) || 0 : m.id === 'retiro' ? 0 : defaultFreeMin,
              pickupAddress: m.pickupAddress || commerceCfg.pickupAddress || '',
              keywords: Array.isArray(m.keywords) ? m.keywords : [normalizeText(m.label || m.id)]
            }
      ).filter((m) => m.id);
    } else {
      deliveryModes = [
        {
          id: 'domicilio',
          label: '🛵 Domicilio',
          shortLabel: 'Domicilio',
          requiresAddress: true,
          fee: defaultBaseFee,
          freeMin: defaultFreeMin,
          pickupAddress: '',
          keywords: ['domicilio', 'envio', 'enviar', 'delivery']
        },
        {
          id: 'retiro',
          label: `🏪 ${pickupLabel}`,
          shortLabel: pickupLabel,
          requiresAddress: false,
          fee: 0,
          freeMin: 0,
          pickupAddress: commerceCfg.pickupAddress || '',
          keywords: ['retiro', 'recoger', 'tienda', 'local', 'punto']
        }
      ];
    }

    // 2. Medios de pago configurables (soporta strings legacy o objetos ricos { id, label, instructions, keywords })
    const rawPayments =
      Array.isArray(flowCfg.paymentMethods) && flowCfg.paymentMethods.length > 0
        ? flowCfg.paymentMethods
        : Array.isArray(commerceCfg.paymentMethods) && commerceCfg.paymentMethods.length > 0
        ? commerceCfg.paymentMethods
        : ['contra_entrega', 'nequi'];

    const paymentMethods = rawPayments
      .map((entry) => {
        if (typeof entry === 'string') {
          const id = entry.trim();
          const preset = DEFAULT_PAYMENT_CATALOG[id];
          const extraInstructions =
            id === 'nequi' && commerceCfg.nequiNumber ? `Nequi: ${commerceCfg.nequiNumber}` : '';
          return {
            id,
            label: preset?.label || id,
            keywords: preset?.keywords || [normalizeText(id)],
            instructions: extraInstructions,
            ...(preset?.provider ? { provider: preset.provider } : {}),
            ...(preset?.online ? { online: true } : {})
          };
        }
        if (entry && entry.id) {
          const preset = DEFAULT_PAYMENT_CATALOG[entry.id];
          return {
            id: String(entry.id).trim(),
            label: entry.label || preset?.label || entry.id,
            keywords: Array.isArray(entry.keywords) && entry.keywords.length > 0
              ? entry.keywords.map(normalizeText)
              : preset?.keywords || [normalizeText(entry.label || entry.id)],
            instructions:
              entry.instructions ||
              (entry.id === 'nequi' && commerceCfg.nequiNumber ? `Nequi: ${commerceCfg.nequiNumber}` : ''),
            ...(entry.provider || preset?.provider ? { provider: entry.provider || preset?.provider } : {}),
            ...(entry.online !== undefined ? { online: Boolean(entry.online) } : preset?.online ? { online: true } : {})
          };
        }
        return null;
      })
      .filter(Boolean);

    // 3. Pasos de checkout declarativos
    const defaultSteps = ['delivery', 'address', 'payment'];
    if (flowCfg.allowOrderNotes) defaultSteps.push('notes');
    defaultSteps.push('customerName', 'confirm');

    const checkoutSteps =
      Array.isArray(flowCfg.checkoutSteps) && flowCfg.checkoutSteps.length > 0
        ? flowCfg.checkoutSteps
        : defaultSteps;

    // 4. Cantidades y paginación (hasta 9 presets + opción automática "✏️ Otra cantidad" = máx 10 en lista WhatsApp)
    const rawQtyPresets =
      Array.isArray(flowCfg.quantityPresets) && flowCfg.quantityPresets.length > 0
        ? flowCfg.quantityPresets
        : [1, 2, 3];
    const quantityPresets = [
      ...new Set(
        rawQtyPresets
          .map((n) => parseInt(n, 10))
          .filter((n) => Number.isFinite(n) && n > 0)
      )
    ].slice(0, 9);
    if (quantityPresets.length === 0) {
      quantityPresets.push(1, 2, 3);
    }
    const allowCustomQuantity = flowCfg.allowCustomQuantity !== false;

    const maxQuantity = Math.max(1, Number(flowCfg.maxQuantity) || 99);
    const unitLabel = flowCfg.unitLabel || 'unidad';
    const unitPlural = flowCfg.unitPlural || 'unidades';

    const pickerCfg = flowCfg.catalogPicker || {};
    const catalogPicker = {
      pageSize: Math.min(9, Math.max(1, Number(pickerCfg.pageSize) || 9)),
      maxItems: Math.max(1, Number(pickerCfg.maxItems) || 60),
      prioritizeFeatured: pickerCfg.prioritizeFeatured !== false
    };

    const statusLabels = {
      ...DEFAULT_ORDER_STATUS_LABELS,
      ...(flowCfg.statusLabels || {})
    };

    const isExternalDb =
      commerceCfg.originDataType === 'external_db' || bot?.originDataType === 'external_db';

    const orderFlowEnabled =
      flowCfg.enabled !== undefined
        ? Boolean(flowCfg.enabled)
        : !isExternalDb;

    return {
      locale,
      currency,
      currencySymbol,
      isRestaurantMode,
      skipStockDeduction: Boolean(template?.skipStockDeduction) || isRestaurantMode,
      deliveryFee: defaultBaseFee,
      freeDeliveryMin: defaultFreeMin,
      deliveryEta: commerceCfg.deliveryEta || template?.deliveryEta || '',
      nequiNumber: commerceCfg.nequiNumber || '',
      pickupAddress: commerceCfg.pickupAddress || '',
      businessHours: commerceCfg.businessHours || null,
      deliveryModes,
      paymentMethods,
      checkoutSteps,
      quantityPresets,
      allowCustomQuantity,
      maxQuantity,
      unitLabel,
      unitPlural,
      catalogPicker,
      statusLabels,
      messages: flowCfg.messages || {},
      orderFlow: {
        enabled: orderFlowEnabled,
        forceInFullAI: Boolean(flowCfg.forceInFullAI)
      }
    };
  }

  static formatMoney(value = 0, commerceProfile = null) {
    const locale = commerceProfile?.locale || 'es-CO';
    const symbol = commerceProfile?.currencySymbol || '$';
    const amount = Number(value) || 0;
    return `${symbol}${amount.toLocaleString(locale)}`;
  }

  static calcSubtotal(items = []) {
    return (items || []).reduce(
      (sum, item) => sum + (Number(item.unitPrice) || 0) * (Number(item.quantity) || 1),
      0
    );
  }

  static resolveDeliveryMode(commerceProfile, idOrText = '') {
    const modes = commerceProfile?.deliveryModes || [];
    if (modes.length === 0) return null;
    const norm = normalizeText(idOrText);
    if (!norm) return null;

    const exact = modes.find((m) => normalizeText(m.id) === norm);
    if (exact) return exact;

    return (
      modes.find((m) => {
        const labelNorm = normalizeText(m.label);
        const shortNorm = normalizeText(m.shortLabel);
        if (norm === labelNorm || norm === shortNorm) return true;
        return (m.keywords || []).some((kw) => kw && norm.includes(normalizeText(kw)));
      }) || null
    );
  }

  static resolvePaymentMethod(commerceProfile, idOrText = '') {
    const methods = commerceProfile?.paymentMethods || [];
    if (methods.length === 0) return null;
    const norm = normalizeText(idOrText);
    if (!norm) return null;

    const exact = methods.find((m) => normalizeText(m.id) === norm);
    if (exact) return exact;

    return (
      methods.find((m) => {
        const labelNorm = normalizeText(m.label);
        if (norm === labelNorm) return true;
        return (m.keywords || []).some((kw) => kw && norm.includes(normalizeText(kw)));
      }) || null
    );
  }

  static calcDeliveryFee(commerceProfile = {}, subtotal = 0, deliveryModeId = 'domicilio') {
    const mode = this.resolveDeliveryMode(commerceProfile, deliveryModeId);
    if (mode) {
      if (!mode.requiresAddress && Number(mode.fee) === 0) return 0;
      const freeMin = Number(mode.freeMin) || 0;
      if (freeMin > 0 && subtotal >= freeMin) return 0;
      return Number(mode.fee) || 0;
    }
    if (deliveryModeId === 'retiro') return 0;
    const freeMin = Number(commerceProfile.freeDeliveryMin) || 0;
    const baseFee = Number(commerceProfile.deliveryFee) || 0;
    if (freeMin > 0 && subtotal >= freeMin) return 0;
    return baseFee;
  }

  static formatCartLines(items = [], commerceProfile = null) {
    return (items || [])
      .map(
        (i) =>
          `• ${i.quantity}x *${i.name}* — ${this.formatMoney(
            (Number(i.unitPrice) || 0) * (Number(i.quantity) || 1),
            commerceProfile
          )}${i.notes ? ` _(${i.notes})_` : ''}`
      )
      .join('\n');
  }

  static checkBusinessHours(commerceCfg = {}) {
    const bh = commerceCfg?.businessHours;
    if (!bh || !bh.enabled) {
      return { isOpen: true, scheduleLabel: '' };
    }
    const nowIso = nowColombiaISO();
    const timePart = nowIso.slice(11, 16);
    const dateObj = new Date(nowIso);
    const dayKeys = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
    const todayKey = dayKeys[dateObj.getDay()];
    const closedDays = Array.isArray(bh.closedDays) ? bh.closedDays : [];
    const openTime = bh.openTime || '09:00';
    const closeTime = bh.closeTime || '22:00';
    const scheduleLabel = `${openTime} – ${closeTime}`;

    if (closedDays.includes(todayKey)) {
      return { isOpen: false, scheduleLabel, reason: 'Hoy el establecimiento se encuentra cerrado.' };
    }

    const isOpen =
      closeTime >= openTime
        ? timePart >= openTime && timePart <= closeTime
        : timePart >= openTime || timePart <= closeTime;

    return {
      isOpen,
      scheduleLabel,
      reason: isOpen ? '' : `Nuestro horario de pedidos es de ${openTime} a ${closeTime} (hora Colombia).`
    };
  }

  /**
   * Carga el carrito unificado desde `session.metadata.cartState`
   * migrando automáticamente sesiones legadas (`orderFlow` y/o `pendingOrder`).
   */
  static load(session = null, userContact = null) {
    const meta = session?.metadata || {};
    const base = createEmptyCartState();

    if (meta.cartState && typeof meta.cartState === 'object') {
      return {
        ...base,
        ...meta.cartState,
        items: Array.isArray(meta.cartState.items)
          ? meta.cartState.items.map((i) => ({ ...i }))
          : [],
        customerName:
          meta.cartState.customerName || session?.leadData?.name || userContact?.name || ''
      };
    }

    // Retrocompatibilidad: fusionar `orderFlow` + `pendingOrder` de sesiones previas
    const legacyFlow = meta.orderFlow || null;
    const legacyPending = meta.pendingOrder || null;

    const merged = {
      ...base,
      step: legacyFlow?.step || 'MENU',
      pendingProduct: legacyFlow?.pendingProduct || null,
      deliveryMode: legacyFlow?.deliveryMode || legacyPending?.deliveryMode || null,
      address: legacyFlow?.address || legacyPending?.address || '',
      paymentMethod: legacyFlow?.paymentMethod || legacyPending?.paymentMethod || '',
      customerName:
        legacyFlow?.customerName ||
        legacyPending?.customerName ||
        session?.leadData?.name ||
        userContact?.name ||
        '',
      notes: legacyFlow?.notes || legacyPending?.notes || '',
      lastOrderId: legacyFlow?.lastOrderId || null,
      catalogPage: Number(legacyFlow?.catalogPage) || 0,
      items: []
    };

    const flowItems = Array.isArray(legacyFlow?.cart) ? legacyFlow.cart : [];
    const pendingItems = Array.isArray(legacyPending?.items) ? legacyPending.items : [];
    for (const item of [...flowItems, ...pendingItems]) {
      if (item && (item.sku || item.name)) {
        this.addItem(merged, item);
      }
    }

    return merged;
  }

  static addItem(cartState, item) {
    if (!cartState || !item) return cartState;
    if (!Array.isArray(cartState.items)) cartState.items = [];

    const sku = item.sku || item.name;
    const notes = String(item.notes || '').trim();
    const qty = Math.max(1, Number(item.quantity) || 1);
    const unitPrice = Number(item.unitPrice) || 0;

    const idx = cartState.items.findIndex(
      (i) => String(i.sku) === String(sku) && String(i.notes || '').trim() === notes
    );
    if (idx >= 0) {
      cartState.items[idx].quantity += qty;
    } else {
      cartState.items.push({
        sku,
        name: item.name || sku,
        unitPrice,
        quantity: qty,
        ...(notes ? { notes } : {})
      });
    }
    return cartState;
  }

  static async save(sessionId, cartState) {
    if (!sessionId) return;
    await ChatSessionRepository.updateMetadata(sessionId, { cartState }).catch(() => {});
  }

  static async clear(sessionId, prevState = {}) {
    const cleared = {
      ...createEmptyCartState(),
      lastOrderId: prevState.lastOrderId || null,
      customerName: prevState.customerName || ''
    };
    if (sessionId) {
      await ChatSessionRepository.updateMetadata(sessionId, {
        cartState: cleared,
        pendingOrder: null,
        orderFlow: null
      }).catch(() => {});
    }
    return cleared;
  }

  static async completeOrder(sessionId, prevState = {}, orderId) {
    const reset = {
      ...createEmptyCartState(),
      customerName: prevState.customerName || '',
      lastOrderId: orderId || null
    };
    if (sessionId) {
      await ChatSessionRepository.updateMetadata(sessionId, {
        cartState: reset,
        pendingOrder: null,
        orderFlow: null
      }).catch(() => {});
    }
    return reset;
  }
}

module.exports = CartStateService;
