/**
 * Sanitiza recursivamente payloads antes de escribir en DynamoDB v3 (@aws-sdk/lib-dynamodb):
 * evita fallos por números > Number.MAX_SAFE_INTEGER, < Number.MIN_SAFE_INTEGER, NaN o Infinity.
 */
function sanitizeForDynamo(value, seen = new WeakSet()) {
  if (value === null || value === undefined) return value;
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value > Number.MAX_SAFE_INTEGER || value < Number.MIN_SAFE_INTEGER) {
      return null;
    }
    return value;
  }
  if (typeof value !== 'object') return value;
  if (seen.has(value)) return null;
  seen.add(value);

  if (Array.isArray(value)) {
    return value.map((item) => sanitizeForDynamo(item, seen));
  }
  const clean = {};
  for (const [k, v] of Object.entries(value)) {
    if (v !== undefined) {
      clean[k] = sanitizeForDynamo(v, seen);
    }
  }
  return clean;
}

module.exports = { sanitizeForDynamo };
