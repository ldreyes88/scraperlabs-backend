// src/services/pipeline/nodes/apiRequestNode.js
const axios = require('axios');
const { resolveTemplate } = require('../TemplateEngine');

async function handleApiRequest(node, state) {
  const {
    url: urlTemplate,
    method = 'GET',
    headers: headersTemplates = {},
    bodyTemplate,
    timeout = 30000
  } = node.config;

  let url = resolveTemplate(urlTemplate, state);

  // Codificar valores de query string de forma segura
  if (typeof url === 'string' && url.includes('?')) {
    const [base, ...rest] = url.split('?');
    const rawQuery = rest.join('?');
    const safePairs = rawQuery.split('&').map(pair => {
      const eqIdx = pair.indexOf('=');
      if (eqIdx === -1) return encodeURIComponent(pair);
      const k = pair.slice(0, eqIdx);
      const v = pair.slice(eqIdx + 1);
      let decodedV = v;
      try { decodedV = decodeURIComponent(v); } catch (_) {}
      return `${k}=${encodeURIComponent(decodedV)}`;
    });
    url = `${base}?${safePairs.join('&')}`;
  }

  const headers = {};
  for (const [key, template] of Object.entries(headersTemplates)) {
    headers[key] = resolveTemplate(template, state);
  }

  // Auto-inyectar API key interna si es para Oferty
  const internalUrl = process.env.OFERTY_INTERNAL_API_URL;
  const internalKey = process.env.OFERTY_INTERNAL_API_KEY;
  if (internalUrl && url.startsWith(internalUrl) && internalKey && !headers['x-internal-api-key']) {
    headers['x-internal-api-key'] = internalKey;
  }

  let data = null;
  if (['POST', 'PUT', 'PATCH'].includes(method.toUpperCase()) && bodyTemplate) {
    const resolvedBody = resolveTemplate(bodyTemplate, state);
    try {
      data = typeof resolvedBody === 'string' ? JSON.parse(resolvedBody) : resolvedBody;
    } catch (e) {
      data = resolvedBody;
    }

    // Preservar candidateId e initialMarketplaces al ingestar catálogo en Oferty desde un candidato
    if (
      data &&
      typeof data === 'object' &&
      !Array.isArray(data) &&
      typeof url === 'string' &&
      url.includes('/api/internal/ai/catalogs') &&
      state.input?.candidateId &&
      !data.candidateId
    ) {
      data = {
        ...data,
        candidateId: String(state.input.candidateId),
        ...(Array.isArray(state.input.initialMarketplaces)
          ? { initialMarketplaces: state.input.initialMarketplaces }
          : {})
      };
    }
  }

  console.log(`[API_REQUEST] ${method} ${url}`);

  try {
    const response = await axios({
      url,
      method: method.toUpperCase(),
      headers,
      data,
      timeout
    });

    return {
      success: true,
      status: response.status,
      data: response.data
    };
  } catch (error) {
    const status = error.response?.status || 500;
    const errorData = error.response?.data || error.message;
    console.error(`[API_REQUEST] Error ${status}:`, errorData);
    return {
      success: false,
      status,
      error: errorData
    };
  }
}

module.exports = { handleApiRequest };
