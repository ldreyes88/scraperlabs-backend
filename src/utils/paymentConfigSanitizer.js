// src/utils/paymentConfigSanitizer.js
/**
 * Enmascara y preserva secretos de `bot.paymentConfig` (Wompi / Bold / futuras pasarelas)
 * para que las llaves privadas nunca se expongan al frontend ni se borren al guardar formularios parciales.
 */

function sanitizePaymentConfig(raw = null) {
  if (!raw || typeof raw !== 'object') {
    return {
      enabled: false,
      provider: 'manual',
      mode: 'sandbox',
      redirectUrl: '',
      wompi: { publicKey: '', hasPrivateKey: false, hasEventsSecret: false },
      bold: { hasApiKey: false, hasWebhookSecret: false },
      manual: { instructions: '' }
    };
  }

  const wompi = raw.wompi || {};
  const bold = raw.bold || {};
  const manual = raw.manual || {};

  return {
    enabled: Boolean(raw.enabled),
    provider: raw.provider || 'manual',
    mode: raw.mode || 'sandbox',
    redirectUrl: raw.redirectUrl || '',
    wompi: {
      publicKey: wompi.publicKey || '',
      collectShipping: Boolean(wompi.collectShipping),
      hasPrivateKey: Boolean(wompi.privateKey && String(wompi.privateKey).trim()),
      hasEventsSecret: Boolean(wompi.eventsSecret && String(wompi.eventsSecret).trim())
    },
    bold: {
      hasApiKey: Boolean(bold.apiKey && String(bold.apiKey).trim()),
      hasWebhookSecret: Boolean(bold.webhookSecret && String(bold.webhookSecret).trim())
    },
    manual: {
      instructions: manual.instructions || raw.instructions || ''
    }
  };
}

function mergePaymentConfig(existing = {}, incoming = {}) {
  const prev = existing && typeof existing === 'object' ? existing : {};
  const next = incoming && typeof incoming === 'object' ? incoming : {};

  const prevWompi = prev.wompi || {};
  const nextWompi = next.wompi || {};
  const mergedWompi = {
    publicKey: nextWompi.publicKey !== undefined ? nextWompi.publicKey : prevWompi.publicKey || '',
    collectShipping:
      nextWompi.collectShipping !== undefined
        ? Boolean(nextWompi.collectShipping)
        : Boolean(prevWompi.collectShipping),
    privateKey:
      nextWompi.clearPrivateKey
        ? ''
        : nextWompi.privateKey && String(nextWompi.privateKey).trim()
        ? String(nextWompi.privateKey).trim()
        : prevWompi.privateKey || '',
    eventsSecret:
      nextWompi.clearEventsSecret
        ? ''
        : nextWompi.eventsSecret && String(nextWompi.eventsSecret).trim()
        ? String(nextWompi.eventsSecret).trim()
        : prevWompi.eventsSecret || ''
  };

  const prevBold = prev.bold || {};
  const nextBold = next.bold || {};
  const mergedBold = {
    apiKey:
      nextBold.clearApiKey
        ? ''
        : nextBold.apiKey && String(nextBold.apiKey).trim()
        ? String(nextBold.apiKey).trim()
        : prevBold.apiKey || '',
    webhookSecret:
      nextBold.clearWebhookSecret
        ? ''
        : nextBold.webhookSecret && String(nextBold.webhookSecret).trim()
        ? String(nextBold.webhookSecret).trim()
        : prevBold.webhookSecret || ''
  };

  const prevManual = prev.manual || {};
  const nextManual = next.manual || {};
  const mergedManual = {
    instructions:
      nextManual.instructions !== undefined
        ? nextManual.instructions
        : prevManual.instructions || prev.instructions || ''
  };

  return {
    enabled: next.enabled !== undefined ? Boolean(next.enabled) : Boolean(prev.enabled),
    provider: next.provider || prev.provider || 'manual',
    mode: next.mode || prev.mode || 'sandbox',
    redirectUrl: next.redirectUrl !== undefined ? next.redirectUrl : prev.redirectUrl || '',
    wompi: mergedWompi,
    bold: mergedBold,
    manual: mergedManual
  };
}

module.exports = {
  sanitizePaymentConfig,
  mergePaymentConfig
};
