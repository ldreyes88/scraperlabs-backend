// src/services/orchestrator/flow/nodes/askInputNode.js
/**
 * Nodo ASK_INPUT: solicita un dato al cliente, pausa el flujo y al reanudar
 * valida el tipo esperado (text, number, email, phone, option) y guarda en `vars.<field>`.
 */
const TemplateEngine = require('../../../pipeline/TemplateEngine');

function validateInput(rawValue, inputType = 'text', options = []) {
  const value = String(rawValue || '').trim();
  if (!value) return { ok: false, error: 'Por favor escribe una respuesta para continuar.' };

  if (inputType === 'email') {
    const ok = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
    return ok ? { ok: true, parsed: value.toLowerCase() } : { ok: false, error: 'Ese correo no parece válido. Intenta de nuevo (ej. nombre@correo.com).' };
  }

  if (inputType === 'phone') {
    const digits = value.replace(/\D/g, '');
    return digits.length >= 7
      ? { ok: true, parsed: digits }
      : { ok: false, error: 'Por favor indícame un número de teléfono válido (al menos 7 dígitos).' };
  }

  if (inputType === 'number') {
    const num = Number(value.replace(/[$,.\s]/g, ''));
    return !Number.isNaN(num)
      ? { ok: true, parsed: num }
      : { ok: false, error: 'Por favor ingresa un valor numérico válido.' };
  }

  if (inputType === 'option' && Array.isArray(options) && options.length > 0) {
    const lower = value.toLowerCase();
    const matched = options.find(
      (opt) =>
        String(opt.id || '').toLowerCase() === lower ||
        String(opt.title || '').toLowerCase() === lower ||
        String(opt.value || '').toLowerCase() === lower
    );
    if (!matched) {
      return { ok: false, error: 'Elige una de las opciones disponibles para continuar.' };
    }
    return { ok: true, parsed: matched.value || matched.title || matched.id };
  }

  return { ok: true, parsed: value };
}

async function handleAskInput({ node, flowState, isResuming, bot, channel, message, metadata = {} }) {
  const cfg = node.config || {};
  const field = String(cfg.field || node.id).trim();
  const inputType = cfg.inputType || 'text';
  const options = Array.isArray(cfg.options) ? cfg.options.filter((o) => o && o.title) : [];

  if (isResuming) {
    const replyId = String(metadata?.interactiveReplyId || '').trim();
    const candidate = replyId.startsWith(`flow:opt:${node.id}:`)
      ? replyId.replace(`flow:opt:${node.id}:`, '')
      : message;

    const check = validateInput(candidate, inputType, options);
    if (!check.ok) {
      return {
        status: 'WAIT_INPUT',
        resumeNodeId: node.id,
        action: 'FLOW_ASK_RETRY',
        reply: cfg.invalidMessage || check.error,
        traceDetail: `Validación fallida para "${field}"`
      };
    }

    return {
      status: 'CONTINUE',
      nextNodeId: node.next || null,
      varsPatch: { [field]: check.parsed },
      traceDetail: `Guardó ${field} = "${String(check.parsed).slice(0, 32)}"`
    };
  }

  const tplState = {
    bot: { name: bot?.name || bot?.botId || '' },
    channel,
    vars: flowState?.vars || {}
  };
  const questionText = String(
    TemplateEngine.resolveTemplate(cfg.question || '¿Qué dato deseas compartirnos?', tplState)
  );

  const interactiveOptions =
    options.length > 0
      ? {
          type: options.length <= 3 ? 'buttons' : 'list',
          buttonLabel: 'Elegir opción',
          sectionTitle: String(node.label || 'Opciones').slice(0, 24),
          items: options.slice(0, 10).map((o, idx) => ({
            id: `flow:opt:${node.id}:${o.value || o.id || idx}`,
            title: String(o.title).slice(0, options.length <= 3 ? 20 : 24),
            value: o.value || o.title
          }))
        }
      : null;

  return {
    status: 'WAIT_INPUT',
    resumeNodeId: node.id,
    action: 'FLOW_ASK_INPUT',
    reply: questionText,
    interactiveOptions,
    traceDetail: `Solicitó "${field}" (${inputType})`
  };
}

module.exports = { handleAskInput };
