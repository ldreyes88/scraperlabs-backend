// src/utils/promptCompressor.js
// Compresor ligero de contexto ("Token Crusher") para reducir tokens de entrada sin perder precisión.
// - Nunca altera precios, SKUs ni reglas críticas de negocio.
// - Comprime datos repetitivos, historiales largos y texto scrapeado.

/**
 * Normaliza espacios en blanco excesivos y elimina líneas duplicadas consecutivas o repetidas.
 * Ideal para texto raspado (BotTrainingService) y contexto RAG.
 */
function deduplicateText(text = '', maxChars = 0) {
  if (!text || typeof text !== 'string') return '';

  const lines = text
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]{2,}/g, ' ')
    .split('\n');

  const seen = new Set();
  const result = [];

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    const fingerprint = line.toLowerCase().replace(/[^a-z0-9áéíóúñ]+/g, '');
    if (fingerprint.length > 18 && seen.has(fingerprint)) {
      continue;
    }
    if (fingerprint.length > 18) {
      seen.add(fingerprint);
    }
    result.push(line);
  }

  const joined = result.join('\n');
  if (maxChars > 0 && joined.length > maxChars) {
    return `${joined.slice(0, maxChars - 3)}...`;
  }
  return joined;
}

/**
 * Poda inteligentemente el historial de conversación para ahorrar 30%-45% de tokens en chats largos.
 * - Conserva los últimos N turnos.
 * - Trunca mensajes largos antiguos del asistente/usuario a maxCharsPerMsg sin perder el último turno.
 */
function compressHistory(history = [], options = {}) {
  const {
    maxMessages = 4,
    maxCharsPerMsg = 240,
    userLabel = 'Usuario',
    assistantLabel = 'Asistente'
  } = options;

  if (!Array.isArray(history) || history.length === 0) return '(Sin historial previo)';

  const slice = history.slice(-maxMessages);
  return slice
    .map((h, idx) => {
      const isLast = idx === slice.length - 1;
      const limit = isLast ? Math.max(maxCharsPerMsg, 360) : maxCharsPerMsg;
      const role = h.role === 'user' ? userLabel : assistantLabel;
      const cleanContent = String(h.content || '')
        .replace(/\s+/g, ' ')
        .trim();
      const text = cleanContent.length > limit
        ? `${cleanContent.slice(0, limit - 1)}…`
        : cleanContent;
      return `${role}: ${text}`;
    })
    .join('\n');
}

/**
 * Serializa listas de productos en formato tabular compacto (estilo TSV/Pipe)
 * ahorrando 35%-50% de tokens frente a JSON o listas con etiquetas repetitivas.
 */
function compressProductsTable(products = [], maxItems = 6) {
  if (!Array.isArray(products) || products.length === 0) return '';

  const rows = products.slice(0, maxItems).map((p) => {
    const sku = p.sku || '-';
    const oem = p.referenciaOEM ? ` (OEM:${p.referenciaOEM})` : '';
    const name = String(p.name || p.title || '').replace(/\|/g, ' ').trim();
    const brand = p.brand ? String(p.brand).replace(/\|/g, ' ').trim() : '-';
    const price = p.priceFormatted || `$${Number(p.price || 0).toLocaleString('es-CO')}`;
    const stock = `${p.stock ?? 0} ${p.unit || 'und'}`.trim();
    const desc = p.description
      ? String(p.description).replace(/\s+/g, ' ').replace(/\|/g, ' ').trim().slice(0, 90)
      : '';
    return `${sku}${oem}|${name}|${brand}|${price}|${stock}${desc ? `|${desc}` : ''}`;
  });

  return `SKU|PRODUCTO|MARCA|PRECIO_REAL|STOCK|DETALLE\n${rows.join('\n')}`;
}

/**
 * Elimina llaves nulas, undefined o vacías de un objeto antes de serializarlo al prompt.
 */
function compactJson(obj) {
  if (!obj || typeof obj !== 'object') return '{}';
  const cleaned = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v === null || v === undefined || v === '') continue;
    if (Array.isArray(v) && v.length === 0) continue;
    cleaned[k] = v;
  }
  return JSON.stringify(cleaned);
}

module.exports = {
  deduplicateText,
  compressHistory,
  compressProductsTable,
  compactJson
};
