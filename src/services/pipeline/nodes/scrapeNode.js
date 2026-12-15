// src/services/pipeline/nodes/scrapeNode.js
const ScraperService = require('../../ScraperService');
const DomainConfigService = require('../../DomainConfigService');
const { resolveTemplate } = require('../TemplateEngine');

async function handleScrapeSearch(node, state) {
  const { queryTemplate, limit = 5 } = node.config;
  const query = resolveTemplate(queryTemplate, state);

  let domainIds = resolveTemplate(node.config.domainIds, state);

  if (!Array.isArray(domainIds)) {
    if (typeof domainIds === 'string') {
      try {
        const parsed = JSON.parse(domainIds);
        domainIds = Array.isArray(parsed) ? parsed : [domainIds];
      } catch (e) {
        domainIds = domainIds.includes(',')
          ? domainIds.split(',').map(d => d.trim())
          : [domainIds];
      }
    } else {
      domainIds = [];
    }
  }

  const promises = domainIds.map(async (domainId) => {
    try {
      const config = await DomainConfigService.getConfig(domainId);
      const searchUrlTemplate = config.searchUrlTemplate || node.config.searchUrlTemplates?.[domainId];

      if (!searchUrlTemplate) {
        throw new Error(`No se encontró searchUrlTemplate para el dominio ${domainId}`);
      }

      const urlNodeState = { ...state, query: encodeURIComponent(query) };
      const searchUrl = resolveTemplate(searchUrlTemplate, urlNodeState);

      console.log(`Ejecutando scraping de búsqueda en ${domainId}: ${searchUrl}`);
      const scrapeResult = await ScraperService.scrapeUrl(searchUrl, false, 'search');

      return {
        domainId,
        success: scrapeResult.success,
        results: (scrapeResult.data?.results || []).slice(0, limit),
        url: searchUrl
      };
    } catch (err) {
      console.error(`Error buscando en dominio ${domainId}:`, err.message);
      return { domainId, success: false, error: err.message };
    }
  });

  return await Promise.all(promises);
}

async function handleScrapeDetail(node, state) {
  const { urlTemplate, saveLog = true } = node.config;
  const url = resolveTemplate(urlTemplate, state);

  console.log(`[PipelineService] Ejecutando SCRAPE_DETAIL para: ${url}`);
  return await ScraperService.scrapeUrl(url, saveLog, 'detail');
}

module.exports = { handleScrapeSearch, handleScrapeDetail };
