// scraperlab-backend/src/strategies/ResidentialNodeStrategy.js

const BaseStrategy = require('./BaseStrategy');
const axios = require('axios');

/**
 * ResidentialNodeStrategy - Proveedor para enrutar scraping complejo a un Nodo Residencial
 * Envía la petición a un worker dedicado (ej: PC Windows con red móvil 4G/5G y perfil real de Chrome).
 * Ideal para MercadoLibre, Amazon y dominios con retos anti-bot agresivos.
 */
class ResidentialNodeStrategy extends BaseStrategy {
  constructor() {
    super('ResidentialNode');
  }

  /**
   * Ejecuta el scraping delegándolo al nodo residencial configurado
   * @param {string} url - URL del producto o búsqueda
   * @param {Object} domainConfig - Configuración del dominio y selectores
   */
  async scrape(url, domainConfig = {}) {
    const { providerConfig = {} } = domainConfig;

    // URL del nodo residencial: puede venir configurado en BD o en variables de entorno
    const nodeEndpoint = providerConfig.node_url || process.env.RESIDENTIAL_NODE_URL;
    const nodeAuthToken = providerConfig.node_token || process.env.RESIDENTIAL_NODE_TOKEN || 'scraperlabs_residential_secret';

    if (!nodeEndpoint) {
      throw new Error(
        'ResidentialNodeStrategy: No se configuró RESIDENTIAL_NODE_URL en variables de entorno ni en providerConfig'
      );
    }

    const targetUrl = `${nodeEndpoint.replace(/\/$/, '')}/scrape`;
    const timeout = parseInt(providerConfig.timeout || 60000, 10);

    console.log(`[ResidentialNode] Delegando scraping a nodo residencial: ${targetUrl} -> ${url}`);

    try {
      const response = await axios.post(
        targetUrl,
        {
          url,
          domainConfig,
          scrapeType: domainConfig.scrapeType || 'detail'
        },
        {
          headers: {
            'Content-Type': 'application/json',
            'x-node-token': nodeAuthToken
          },
          timeout
        }
      );

      if (response.data && response.data.success) {
        // Puede retornar rawHtml o directamente el resultado procesado
        return response.data.rawHtml || response.data.html || response.data.data || response.data;
      }

      throw new Error(response.data?.error || 'Respuesta fallida del nodo residencial');
    } catch (error) {
      console.error(`[ResidentialNode] Error comunicando con nodo residencial (${targetUrl}):`, error.message);

      // Si el nodo residencial no está disponible y hay fallback configurado, usar ScraperLabsApi local
      if (providerConfig.fallback_to_local !== false) {
        console.warn(`[ResidentialNode] Fallback activado: ejecutando con ScraperLabsApi local...`);
        const ScraperLabsApiStrategy = require('./ScraperLabsApiStrategy');
        const fallbackStrategy = new ScraperLabsApiStrategy();
        return await fallbackStrategy.scrape(url, domainConfig);
      }

      throw new Error(`Fallo en nodo residencial: ${error.response?.data?.error || error.message}`);
    }
  }
}

module.exports = ResidentialNodeStrategy;
