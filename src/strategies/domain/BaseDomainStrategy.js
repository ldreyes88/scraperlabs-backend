// scraperlab-backend/src/strategies/domain/BaseDomainStrategy.js

const cheerio = require('cheerio');
const { nowColombiaISO } = require('../../utils/time');
const { cleanPrice, getCurrencyConfig } = require('../../utils/currency');
const { selectVtexSeller, extractVtexPayOptions } = require('../../utils/vtex');
const { computeMedian, evaluatePriceAgainstAnchor } = require('../../utils/PriceOutlierFilter');

class BaseDomainStrategy {
  constructor(providerStrategy) {
    if (this.constructor === BaseDomainStrategy) {
      throw new Error('BaseDomainStrategy es abstracta y no puede ser instanciada');
    }
    
    this.provider = providerStrategy;
    this.providerName = providerStrategy.providerName;
  }

  /**
   * Método principal que deben implementar las estrategias de dominio
   */
  async scrape(url, domainConfig = {}) {
    throw new Error('El método scrape() debe ser implementado por la estrategia de dominio');
  }

  /**
   * Helper para obtener HTML usando el provider configurado
   * Este método adapta la interfaz de batch-process a scraperlab-backend
   * SOLO incluye en providerConfig los parámetros que se pasan explícitamente
   */
  async fetchHtml(url, options = {}) {

    // Incluir parámetros configurados (preserva render, wait, cookies, headers, timeouts, etc.)
    const providerConfig = { ...options };

    const domainConfig = {
      providerConfig,
      scraperConfig: {} // No necesitamos selectores para estrategias custom
    };

    // Usar el provider para hacer scraping genérico y obtener el HTML
    const response = await this.provider.scrape(url, domainConfig);
    
    // El provider retorna HTML cuando no hay selectores definidos
    // Necesitamos acceder al HTML crudo
    const html = response.rawHtml || response;

    // Verificar si estamos bloqueados antes de retornar
    if (this.isBlocked(html)) {
      throw new Error(`Acceso bloqueado por el dominio (Captcha/Bot Detection)`);
    }

    return html;
  }

  /**
   * Extrae datos directamente de un objeto JSON usando mapeo de rutas
   * @param {Object} json 
   * @param {Object} mapping { campo: "ruta.del.campo" }
   */
  extractFromJson(json, mapping = {}) {
    const data = {};
    for (const [key, path] of Object.entries(mapping)) {
      if (path) {
        data[key] = this.getValueByPath(json, path);
      }
    }
    return data;
  }

  /**
   * Detecta si el HTML recibido indica un bloqueo o captcha
   */
  isBlocked(html) {
    if (!html || typeof html !== 'string') return false;
    
    // 0. Limpiar HTML de scripts para evitar falsos positivos
    // (Ej: scripts de shoplift que mencionan "blocked" o "g-recaptcha")
    const cleanHtml = html.replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, '');

    // Patrones específicos de captchas y retos de bots
    const specificPatterns = [
      'nav-header-captcha', 'challenge-form', 'robot_check', 
      'cf-challenge', 'cf-browser-verification', 'challenges.cloudflare.com',
      'g-recaptcha', 'captcha-delivery',
      'protection by cloudflare', 'access denied',
      'suspicious-traffic-frontend', 'account-verification', 'gz/account-verification'
    ];

    const lowerHtml = cleanHtml.toLowerCase();
    
    // 1. Verificar patrones específicos (alta confianza)
    if (specificPatterns.some(pattern => lowerHtml.includes(pattern))) {
      return true;
    }

    // 2. Verificar páginas de reto Cloudflare ("Just a moment...") o 'blocked' en título/encabezado
    if (/<title>\s*just a moment\.{0,3}\s*<\/title>/i.test(cleanHtml) ||
        /<title>[^<]*blocked[^<]*<\/title>/i.test(cleanHtml) || 
        /<h1[^>]*>[^<]*blocked[^<]*<\/h1>/i.test(cleanHtml)) {
      return true;
    }

    return false;
  }

  /**
   * Helper para obtener un valor de un objeto usando una ruta de puntos (punto-notación)
   * soporta arreglos ej: "props.pageProps.product.prices[0].price"
   */
  getValueByPath(obj, path) {
    if (!path || !obj) return null;
    
    // Convertir arreglos [n] a .n para facilitar el split
    const cleanPath = path.replace(/\[(\d+)\]/g, '.$1');
    const parts = cleanPath.split('.');
    
    let current = obj;
    for (const part of parts) {
      if (current === null || current === undefined) return null;
      current = current[part];
    }
    return current;
  }

  /**
   * Extrae datos usando JSON-LD (Schema.org)
   */
  extractJSONLD($, config = {}) {
    const data = {};
    $('script[type="application/ld+json"]').each((i, el) => {
      try {
        const jsonData = JSON.parse($(el).html());
        
        const searchProduct = (obj) => {
          if (!obj || typeof obj !== 'object') return;

          if (obj['@type'] === 'Product' || (Array.isArray(obj['@type']) && obj['@type'].includes('Product'))) {
            if (obj.name && !data.title) data.title = obj.name;
            if (obj.image && !data.image) {
              data.image = Array.isArray(obj.image) ? obj.image[0] : obj.image;
              if (typeof data.image === 'object') data.image = data.image.url || data.image['@id'];
            }
            
            if (obj.offers) {
              const rawOffers = Array.isArray(obj.offers)
                ? obj.offers
                : (Array.isArray(obj.offers.offers) ? obj.offers.offers : [obj.offers]);

              // Si hay múltiples ofertas de distintos vendedores (ej: VTEX/Éxito con 3P + seller propio "1"),
              // priorizar el vendedor marcado como sellerDefault en itemOffered.sellers o seller.identifier === "1"
              let allOffers = rawOffers;
              if (rawOffers.length > 1) {
                const defaultSellerId = (() => {
                  for (const o of rawOffers) {
                    const itemSellers = o?.itemOffered?.sellers;
                    if (Array.isArray(itemSellers)) {
                      const def = itemSellers.find(s => s?.sellerDefault && Number(s?.commertialOffer?.AvailableQuantity ?? 1) > 0);
                      if (def?.sellerId) return String(def.sellerId);
                    }
                  }
                  return null;
                })();

                const preferredOffer =
                  (defaultSellerId && rawOffers.find(o => String(o?.seller?.identifier) === defaultSellerId && Number(o?.price) > 0)) ||
                  rawOffers.find(o => String(o?.seller?.identifier) === '1' && Number(o?.price) > 0);

                if (preferredOffer) {
                  allOffers = [preferredOffer];
                }
              }
              
              const offerPrices = [];
              const offerHighPrices = [];
              const offerListPrices = [];
              const offerAvailabilities = [];

              for (const offer of allOffers) {
                // 1. Si hay rutas personalizadas en config, usarlas
                if (config.pricePath) {
                  const customPrice = this.getValueByPath(offer, config.pricePath);
                  if (customPrice && !data.currentPrice) data.currentPrice = customPrice;
                }

                if (config.originalPricePath) {
                  const customOriginalPrice = this.getValueByPath(offer, config.originalPricePath);
                  if (customOriginalPrice && !data.originalPrice) data.originalPrice = customOriginalPrice;
                }

                // 2. Recolectar valores para lógica de fallback inteligente
                const p = parseFloat(offer.price || offer.lowPrice);
                if (!isNaN(p)) offerPrices.push(p);

                const hp = parseFloat(offer.highPrice);
                if (!isNaN(hp)) offerHighPrices.push(hp);

                const lp = parseFloat(offer.listPrice);
                if (!isNaN(lp)) offerListPrices.push(lp);

                if (offer.availability) {
                  offerAvailabilities.push(String(offer.availability));
                }
              }

              // Extraer disponibilidad desde Schema.org JSON-LD
              if (!data.availability && offerAvailabilities.length > 0) {
                const hasInStock = offerAvailabilities.some(a => /(instock|in_stock|onlineonly|limitedavailability)/i.test(a));
                data.availability = hasInStock ? offerAvailabilities[0] : offerAvailabilities[0];
                if (!hasInStock && offerAvailabilities.every(a => /(outofstock|out_of_stock|discontinued|soldout)/i.test(a))) {
                  data.availability = 'OutOfStock';
                }
              }

              // Fallbacks si no se encontró con rutas personalizadas
              if (!data.currentPrice && offerPrices.length > 0) {
                data.currentPrice = Math.min(...offerPrices);
              }

              if (!data.originalPrice) {
                // Prioridad 1: listPrice (Común en VTEX/Exito)
                if (offerListPrices.length > 0) {
                  data.originalPrice = Math.max(...offerListPrices);
                } 
                // Prioridad 2: highPrice (Si es mayor al current)
                else if (offerHighPrices.length > 0) {
                  const maxHp = Math.max(...offerHighPrices);
                  if (maxHp > (data.currentPrice || 0)) {
                    data.originalPrice = maxHp;
                  }
                }
                // Prioridad 3: Heurística de múltiples ofertas (Común en Falabella donde el segundo offer es el original)
                // Solo si pertenecen al mismo vendedor (para evitar mezclar precios de diferentes sellers de marketplace)
                else if (offerPrices.length > 1) {
                  const sellers = allOffers
                    .map(o => (typeof o.seller === 'object' ? (o.seller?.name || o.seller?.identifier) : o.seller))
                    .filter(Boolean);
                  const uniqueSellers = new Set(sellers.map(s => String(s).toLowerCase().trim()));

                  if (uniqueSellers.size <= 1) {
                    const maxP = Math.max(...offerPrices);
                    const minP = Math.min(...offerPrices);
                    if (maxP > minP) {
                      data.originalPrice = maxP;
                    }
                  }
                }
              }
            }
          }

          if (Array.isArray(obj)) {
            obj.forEach(searchProduct);
          } else {
            Object.values(obj).forEach(val => {
              if (val && typeof val === 'object') searchProduct(val);
            });
          }
        };

        searchProduct(jsonData);
      } catch (e) {}
    });
    return data;
  }

  /**
   * Extrae datos de Meta Tags (OpenGraph, Twitter, etc)
   */
  extractMeta($) {
    const data = {};
    
    // Precios
    data.currentPrice = $('meta[property="product:price:amount"]').attr('content') ||
                       $('meta[property="og:price:amount"]').attr('content') ||
                       $('meta[name="twitter:data1"]').attr('content');
    
    data.originalPrice = $('meta[property="product:price:listPrice"]').attr('content') ||
                        $('meta[property="og:price:standard_amount"]').attr('content');

    // Título
    data.title = $('meta[property="og:title"]').attr('content') ||
                $('meta[name="twitter:title"]').attr('content') ||
                $('title').text().trim();

    // Imagen
    data.image = $('meta[property="og:image"]').attr('content') ||
                $('meta[name="twitter:image"]').attr('content');

    return data;
  }

  /**
   * Extrae datos de Next.js __NEXT_DATA__
   */
  extractNextData($, config = {}) {
    const nextData = $('#__NEXT_DATA__').html();
    if (!nextData) return {};

    try {
      const json = JSON.parse(nextData);
      
      // 1. Intentar con ruta personalizada si existe
      let product = null;
      if (config.productPath) {
        product = this.getValueByPath(json, config.productPath);
      }

      // 2. Fallback a rutas conocidas si no hay personalizada o no funcionó
      if (!product) {
        product = json.props?.pageProps?.data?.product ||
                  json.props?.pageProps?.productData || 
                  json.props?.pageProps?.initialState?.product?.detail;
      }
      
      if (product) {
        const data = {};
        
        // Título
        const titlePath = config.titlePath || 'name';
        const title = this.getValueByPath(product, titlePath);
        if (title) data.title = title;

        // Soporte VTEX FastStore (ej: exito.com): sellers[] con commertialOffer y teasers
        if (Array.isArray(product.sellers) && product.sellers.length > 0) {
          const selectedSeller = selectVtexSeller(product.sellers);
          const co = selectedSeller?.commertialOffer;
          if (co) {
            if (!data.currentPrice && (co.Price || co.spotPrice)) {
              data.currentPrice = co.Price || co.spotPrice;
            }
            if (!data.originalPrice && (co.ListPrice || co.PriceWithoutDiscount)) {
              data.originalPrice = co.ListPrice || co.PriceWithoutDiscount;
            }
            if (selectedSeller.sellerName) {
              data.seller = selectedSeller.sellerName;
            }
            const vtexPayOptions = extractVtexPayOptions(co, data.currentPrice);
            if (Object.keys(vtexPayOptions).length > 0) {
              data.pay_options = vtexPayOptions;
            }
          }
        }
        
        // Precios
        const pricePath = config.pricePath;
        if (pricePath) {
          // Intentar primero RELATIVO al producto
          data.currentPrice = this.getValueByPath(product, pricePath);
          
          // FALLBACK: Si no encontró nada y parece una ruta ABSOLUTA (empieza por props o query)
          // o simplemente si falló, intentamos contra el JSON raíz
          if (!data.currentPrice && (pricePath.startsWith('props') || pricePath.startsWith('query'))) {
            data.currentPrice = this.getValueByPath(json, pricePath);
          }
        }

        if (!data.currentPrice && product.prices && product.prices.length > 0) {
          const p = product.prices[0];
          data.currentPrice = p.eventPrice || p.price?.[0] || p.currentPrice;
        }

        const originalPricePath = config.originalPricePath;
        if (originalPricePath) {
          // Intentar primero RELATIVO al producto
          data.originalPrice = this.getValueByPath(product, originalPricePath);
          
          // FALLBACK: Misma lógica para precio original
          if (!data.originalPrice && (originalPricePath.startsWith('props') || originalPricePath.startsWith('query'))) {
            data.originalPrice = this.getValueByPath(json, originalPricePath);
          }
        }

        if (!data.originalPrice && product.prices && product.prices.length > 0) {
          const p = product.prices[0];
          data.originalPrice = p.normalPrice || p.listPrice || p.originalPrice;
        }

        // Imagen
        const imagePath = config.imagePath || 'images[0].url';
        const image = this.getValueByPath(product, imagePath);
        if (image) data.image = image;
        
        return data;
      }
    } catch (e) {}
    return {};
  }

  /**
 * Extrae datos de scripts usando expresiones regulares
 */
extractFromScripts($, patterns = []) {
  const data = {};
  const defaultPatterns = [
    { key: 'currentPrice', regex: /(?:^|[^\w-])["']price["']\s*:\s*["']?(\d+(?:\.\d+)?)/ },
    { key: 'originalPrice', regex: /(?:^|[^\w-])["'](?:original|list|previous)[_-]?price["']\s*:\s*["']?(\d+(?:\.\d+)?)/i }
  ];

  // Convertir strings de regex a objetos RegExp si vienen de la DB
  const customPatterns = patterns.map(p => {
    if (typeof p.regex === 'string') {
      try {
        return { ...p, regex: new RegExp(p.regex) };
      } catch (e) {
        console.error(`Regex inválido: ${p.regex}`, e.message);
        return null;
      }
    }
    return p;
  }).filter(Boolean);

  const scripts = $('script').map((i, el) => $(el).html()).get().filter(c => c && c.length > 10);

  // 1. Intentar primero con patrones CUSTOM en TODOS los scripts
  customPatterns.forEach(p => {
    for (const content of scripts) {
      const match = content.match(p.regex);
      if (match) {
        let value = match[1];
        // Validar títulos sospechosos o cadenas vacías/rotas
        if (p.key === 'title') {
          const cleanVal = (value || '').trim();
          if (!cleanVal || cleanVal === 'null' || cleanVal === 'undefined' || cleanVal.endsWith(',') || cleanVal.startsWith('{') || cleanVal.length < 3) {
            continue;
          }
        }
        // Aplicar divisor si existe (útil para precios en centavos como Shopify/VTEX)
        if (p.divisor && !isNaN(value)) {
          value = parseFloat(value) / p.divisor;
        }
        data[p.key] = value;
        break; // Encontrado para esta clave custom, pasar a la siguiente
      }
    }
  });

  // 2. Llenar los vacíos con patrones DEFAULT
  defaultPatterns.forEach(p => {
    if (data[p.key]) return; // Ya lo encontramos con un patrón custom
    for (const content of scripts) {
      const match = content.match(p.regex);
      if (match) {
        let value = match[1];
        // Validar títulos sospechosos o cadenas vacías/rotas
        if (p.key === 'title') {
          const cleanVal = (value || '').trim();
          if (!cleanVal || cleanVal === 'null' || cleanVal === 'undefined' || cleanVal.endsWith(',') || cleanVal.startsWith('{') || cleanVal.length < 3) {
            continue;
          }
        }
        // Aplicar divisor si existe en el patrón default (aunque por ahora no hay)
        if (p.divisor && !isNaN(value)) {
          value = parseFloat(value) / p.divisor;
        }
        data[p.key] = value;
        break;
      }
    }
  });

  return data;
}

  /**
   * Helper para extraer datos usando los selectores definidos en la configuración del dominio
   * Esto permite que la estrategia sea dinámica y se adapte a cambios en la BD sin tocar el código
   */
  applySelectors($, selectors = {}, url = '') {
    const data = { url };

    if (!selectors || Object.keys(selectors).length === 0) return data;

    // 1. Si los selectores están agrupados en un sub-objeto 'css', usarlos
    const cssSelectors = selectors.css || selectors;

    // Helper para obtener texto del primer elemento que no esté vacío
    // Prioriza atributos sobre el texto directo para evitar ruidos de concatenación (ej: descuentos)
    // y evalúa los selectores separados por coma en orden de precedencia (izquierda a derecha)
    const getFirstNonEmpty = (selector, { excludeInstallments = false } = {}) => {
      if (!selector) return null;
      const selectorList = selector.split(',').map(s => s.trim()).filter(Boolean);

      for (const singleSelector of selectorList) {
        let text = '';
        $(singleSelector).each((i, el) => {
          if (text) return;
          const item = $(el);

          // Evitar elementos dentro de carruseles de recomendaciones o productos relacionados
          if (item.closest('.ui-pdp-recommendations, .ui-recommendations, .poly-card, .andes-carousel, aside.ui-pdp-aside--recommendations').length > 0) {
            return;
          }

          // Evitar precios de cuotas de financiación o combos/promos cruzadas (ej: Alkomprar/Alkosto/Ktronix js-installment-right-price)
          if (excludeInstallments) {
            const installmentSelectors = '[class*="installment"], [class*="cuota"], [class*="credit-info"], .sticky_header-wrapper-adds-promo-container__txt--price, .kasados-promotion__product__prices';
            if (item.is(installmentSelectors) || item.closest(installmentSelectors).length > 0) {
              return;
            }
          }
          
          // 1. Intentar extraer de atributos comunes de precio/disponibilidad si existen
          const isLinkTag = String(el.tagName || el.name || '').toLowerCase() === 'link';
          const attrVal = item.attr('data-internet-price') ||
                          item.attr('data-event-price') || 
                          item.attr('data-price') || 
                          item.attr('data-normal-price') ||
                          item.attr('data-cmr-price') ||
                          item.attr('content') || 
                          item.attr('value') ||
                          (isLinkTag ? item.attr('href') : null);
          
          if (attrVal && !text) {
            text = attrVal.trim();
          }
          
          // 2. Si no hay atributo, usar el texto plano
          if (!text) {
            const val = item.text().trim();
            if (val) {
              text = val;
            }
          }
        });

        if (text) return text;
      }
      return null;
    };

    // 2. Extraer campos estándar
    if (cssSelectors.priceSelector || cssSelectors.price) {
      data.currentPrice = getFirstNonEmpty(cssSelectors.priceSelector || cssSelectors.price, { excludeInstallments: true });
    }
    
    if (cssSelectors.originalPriceSelector || cssSelectors.originalPrice) {
      data.originalPrice = getFirstNonEmpty(cssSelectors.originalPriceSelector || cssSelectors.originalPrice, { excludeInstallments: true });
    }

    if (cssSelectors.cmrPriceSelector || cssSelectors.cmrPrice) {
      data.cmrPrice = getFirstNonEmpty(cssSelectors.cmrPriceSelector || cssSelectors.cmrPrice);
    } else {
      // Detección automática de precio con tarjeta CMR si existe en la página
      const cmrEl = $('[data-cmr-price]').first();
      if (cmrEl.length > 0) {
        data.cmrPrice = cmrEl.attr('data-cmr-price') || cmrEl.text().trim();
      }
    }

    if (cssSelectors.titleSelector || cssSelectors.title) {
      data.title = getFirstNonEmpty(cssSelectors.titleSelector || cssSelectors.title);
    }

    if (cssSelectors.imageSelector || cssSelectors.image) {
      const imgSelector = cssSelectors.imageSelector || cssSelectors.image;
      $(imgSelector).each((i, el) => {
        if (data.image) return;
        const imgEl = $(el);
        let imgSrc = imgEl.attr('src') || 
                     imgEl.attr('data-src') ||
                     imgEl.attr('data-original') ||
                     imgEl.attr('data-lazy-src') ||
                     imgEl.attr('content');
        if (imgSrc) {
          // Normalizar URLs que puedan tener duplicación de dominio/protocolo (ej: Ktronix itemprop="image")
          if (imgSrc.includes('https://') && imgSrc.indexOf('https://') !== imgSrc.lastIndexOf('https://')) {
            imgSrc = imgSrc.slice(imgSrc.lastIndexOf('https://'));
          }
          data.image = imgSrc;
        }
      });
    }

    if (cssSelectors.availabilitySelector || cssSelectors.availability) {
      data.availability = getFirstNonEmpty(cssSelectors.availabilitySelector || cssSelectors.availability);
    }

    // 3. Extraer opciones de pago adicionales configuradas para el dominio (pay_options)
    const payOptionsConfig = selectors.pay_options || 
                             selectors.payOptions || 
                             cssSelectors.pay_options || 
                             cssSelectors.payOptions;
    data.pay_options = this.extractPayOptions($, payOptionsConfig, url);

    return data;
  }

  /**
   * Extrae opciones de pago adicionales configuradas por dominio
   * Ej: Tarjeta CMR (Falabella), Tarjeta Éxito, Tarjeta Alkosto, Meli+, etc.
   * @param {object} $ - Instancia de Cheerio
   * @param {object|array} configPayOptions - Configuración de pay_options del dominio
   * @param {string} url - URL del producto
   */
  extractPayOptions($, configPayOptions = {}, url = '') {
    const options = {};
    if (!configPayOptions) return options;

    // Normalizar a lista de configuraciones de opciones de pago
    const rules = Array.isArray(configPayOptions)
      ? configPayOptions
      : Object.entries(configPayOptions).map(([key, cfg]) => ({ 
          key, 
          ...(typeof cfg === 'object' ? cfg : { selector: cfg }) 
        }));

    for (const rule of rules) {
      const key = rule.key || rule.id;
      if (!key) continue;

      let extractedValue = null;

      // 1. Extracción por selectores CSS / atributos
      if (rule.selector) {
        const selectorList = rule.selector.split(',').map(s => s.trim()).filter(Boolean);
        for (const singleSelector of selectorList) {
          const el = $(singleSelector).first();
          if (el.length > 0) {
            extractedValue = (rule.attribute ? el.attr(rule.attribute) : null) || 
                             el.attr('data-cmr-price') || 
                             el.attr('data-internet-price') ||
                             el.attr('data-price') || 
                             el.attr('value') || 
                             el.text().trim();
            if (extractedValue) break;
          }
        }
      }

      // 2. Extracción por Regex si se configuró
      if (!extractedValue && rule.regex) {
        const html = $.html();
        const rx = new RegExp(rule.regex, 'i');
        const match = html.match(rx);
        if (match && match[1]) {
          extractedValue = match[1];
        }
      }

      if (extractedValue) {
        const cleanVal = cleanPrice(extractedValue, null, url);
        if (cleanVal > 0) {
          options[key] = {
            id: key,
            name: rule.name || key,
            price: cleanVal,
            badge: rule.badge || null,
            ...(rule.installments ? { installments: rule.installments } : {}),
            ...(rule.icon ? { icon: rule.icon } : {})
          };
        }
      }
    }

    // 3. Auto-detecciones inteligentes como fallback estándar
    // 3a. Si no vino en config pero existe data-cmr-price en el DOM (Falabella)
    if (!options.cmr) {
      const cmrEl = $('[data-cmr-price]').first();
      if (cmrEl.length > 0) {
        const cmrRaw = cmrEl.attr('data-cmr-price') || cmrEl.text().trim();
        const cmrPrice = cleanPrice(cmrRaw, null, url);
        if (cmrPrice > 0) {
          options.cmr = {
            id: 'cmr',
            name: 'Tarjeta CMR',
            price: cmrPrice,
            badge: 'CMR'
          };
        }
      }
    }

    // 3b. Auto-detección de opciones de pago VTEX FastStore desde __NEXT_DATA__ (ej: Éxito: CrediÉxito, Tarjeta Éxito, Addi)
    const nextDataRaw = $('#__NEXT_DATA__').html();
    if (nextDataRaw) {
      try {
        const nextJson = JSON.parse(nextDataRaw);
        const sellers = nextJson?.props?.pageProps?.data?.product?.sellers;
        if (Array.isArray(sellers) && sellers.length > 0) {
          const selectedSeller = selectVtexSeller(sellers);
          const vtexOptions = extractVtexPayOptions(selectedSeller?.commertialOffer);
          for (const [k, opt] of Object.entries(vtexOptions)) {
            if (!options[k]) {
              options[k] = opt;
            }
          }
        }
      } catch (e) {}
    }

    return options;
  }

  /**
   * Fusiona datos extraídos por lógica específica con datos extraídos por selectores
   * Priorizando la lógica específica pero llenando vacíos con los selectores
   */
  mergeExternalData(specificData, selectorData) {
    const merged = { ...selectorData, ...specificData };
    
    // Si la lógica específica no obtuvo precios pero los selectores sí, los usamos
    if (!merged.currentPrice && selectorData.currentPrice) merged.currentPrice = selectorData.currentPrice;
    if (!merged.originalPrice && selectorData.originalPrice) merged.originalPrice = selectorData.originalPrice;
    if (!merged.cmrPrice && selectorData.cmrPrice) merged.cmrPrice = selectorData.cmrPrice;

    // Fusionar opciones de pago (pay_options)
    merged.pay_options = {
      ...(selectorData.pay_options || {}),
      ...(specificData.pay_options || {})
    };
    
    // Llenar metadatos adicionales que las estrategias hardcoded suelen omitir
    if (!merged.title && selectorData.title) merged.title = selectorData.title;
    if (!merged.image && selectorData.image) merged.image = selectorData.image;
    if (!merged.availability && selectorData.availability) merged.availability = selectorData.availability;
    
    return merged;
  }

  /**
   * Formatea la respuesta según el formato de oferty
   * Mantiene compatibilidad con el formato original
   * Usado para tipo: detail (página de producto individual)
   */
  formatResponse({
    success,
    marketplace,
    currentPrice = 0,
    originalPrice = 0,
    method = 'N/A',
    error = null,
    url = '',
    details = {} // Permitir pasar un objeto de datos extraído dinámicamente
  }) {
    // Extraer país de la configuración si existe
    const country = details.country || details.countryCode || null;
    const currencyConfig = getCurrencyConfig(country, url);

    // Si se pasa un objeto details, priorizar sus valores
    const finalPrice = details.currentPrice || currentPrice;
    const finalOriginalPrice = details.originalPrice || originalPrice || finalPrice;

    const finalCurrent = cleanPrice(finalPrice, country, url);
    const finalOriginal = cleanPrice(finalOriginalPrice, country, url);
    const finalCmr = details.cmrPrice ? cleanPrice(details.cmrPrice, country, url) : null;

    // Validación de seguridad: Si el precio subió más del 100% respecto al original (o un umbral definido),
    // es probable que sea un error de scraping (como un 0 extra)
    const maxIncrease = details.maxPriceIncrease || 2.0; // Default 100% (x2)
    if (success && finalOriginal > 0 && finalCurrent > finalOriginal * maxIncrease) {
      return {
        success: false,
        marketplace: marketplace || details.marketplace,
        error: `Precio sospechoso: incremento > ${Math.round((maxIncrease - 1) * 100)}% (${finalCurrent} vs ${finalOriginal})`,
        metadata: {
          method,
          timestamp: nowColombiaISO(),
          url,
          suspiciousPrice: true
        }
      };
    }

    // Validación de seguridad: Precio absurdo (bajó demasiado)
    // Se dispara si el precio es < 5% del original y el original es > 1000
    const minRatio = details.minPriceRatio || 0.05;
    if (success && finalOriginal > 1000 && finalCurrent < finalOriginal * minRatio) {
      return {
        success: false,
        marketplace: marketplace || details.marketplace,
        error: `Precio sospechoso (Absurdo): bajó > ${Math.round((1 - minRatio) * 100)}% (${finalCurrent} vs ${finalOriginal})`,
        metadata: {
          method,
          timestamp: nowColombiaISO(),
          url,
          suspiciousPrice: true,
          absurdPrice: true
        }
      };
    }

    // Validación de seguridad contra comparaciones pares (peerPrices o referencePrice opcionales)
    const peerAnchor = Array.isArray(details.peerPrices) && details.peerPrices.length > 0
      ? computeMedian(details.peerPrices)
      : (Number(details.referencePrice) > 0 ? Number(details.referencePrice) : 0);

    if (success && finalCurrent > 0 && peerAnchor > 0) {
      const peerCheck = evaluatePriceAgainstAnchor(finalCurrent, peerAnchor, {
        minRatio: details.outlierMinRatio,
        maxRatio: details.outlierMaxRatio
      });
      if (peerCheck.isOutlier) {
        return {
          success: false,
          marketplace: marketplace || details.marketplace,
          error: peerCheck.reason,
          metadata: {
            method,
            timestamp: nowColombiaISO(),
            url,
            suspiciousPrice: true,
            priceOutlier: true,
            outlierDirection: peerCheck.direction,
            outlierRatio: peerCheck.ratio,
            consensusPrice: Math.round(peerAnchor)
          }
        };
      }
    }

    // Normalizar disponibilidad (inStock booleano)
    const rawAvailability = details.availability;
    const outOfStockRegex = /(outofstock|out_of_stock|out of stock|sin stock|agotado|no disponible|discontinued|soldout|sold out)/i;
    const inStock = typeof details.inStock === 'boolean'
      ? details.inStock
      : (typeof rawAvailability === 'boolean'
        ? rawAvailability
        : (typeof rawAvailability === 'string' && rawAvailability.trim()
          ? !outOfStockRegex.test(rawAvailability)
          : undefined));

    // Formatear opciones de pago (pay_options)
    const rawPayOptions = details.pay_options || details.payOptions || {};
    const formattedPayOptions = {};

    for (const [key, opt] of Object.entries(rawPayOptions)) {
      if (!opt || (!opt.price && typeof opt !== 'number')) continue;
      const optPrice = typeof opt === 'number' ? opt : cleanPrice(opt.price, country, url);
      if (optPrice <= 0) continue;

      const optDiscount = (finalCurrent > 0 && finalCurrent > optPrice)
        ? Math.round((1 - (optPrice / finalCurrent)) * 100)
        : 0;

      formattedPayOptions[key] = {
        id: opt.id || key,
        name: opt.name || key,
        price: optPrice,
        currency: details.currency || currencyConfig.currency || 'COP',
        discount_percentage: optDiscount,
        badge: opt.badge || null,
        ...(opt.installments ? { installments: opt.installments } : {}),
        ...(opt.icon ? { icon: opt.icon } : {})
      };
    }

    return {
      success,
      marketplace: marketplace || details.marketplace,
      prices: {
        current: finalCurrent,
        original: finalOriginal,
        ...(finalCmr ? { cmr: finalCmr } : {}),
        discount_percentage: finalOriginal > finalCurrent
          ? Math.round((1 - (finalCurrent / finalOriginal)) * 100)
          : 0,
        currency: details.currency || currencyConfig.currency || 'COP',
        pay_options: formattedPayOptions
      },
      details: {
        ...details,
        ...(finalCmr ? { cmrPrice: finalCmr } : {}),
        ...(typeof inStock === 'boolean' ? { inStock } : {}),
        pay_options: formattedPayOptions,
        title: details.title || '',
        url: details.url || url,
        image: details.image || ''
      },
      metadata: {
        method,
        timestamp: nowColombiaISO(),
        url
      },
      error
    };
  }

  /**
   * Formatea la respuesta para búsquedas generales (lista de productos)
   * Usado para tipo: search
   */
  formatSearchResponse({
    success,
    marketplace,
    results = [],
    method = 'CSS-Selectors',
    error = null,
    url = ''
  }) {
    return {
      success,
      scrapeType: 'search',
      marketplace,
      results: results.map(item => ({
        ...item,
        title: item.title || '',
        currentPrice: cleanPrice(item.currentPrice || 0, item.country || null, url),
        originalPrice: cleanPrice(item.originalPrice || item.currentPrice || 0, item.country || null, url),
        url: item.url || '',
        image: item.image || '',
        availability: item.availability !== false
      })),
      metadata: {
        totalResults: results.length,
        resultsExtracted: results.length,
        method,
        timestamp: nowColombiaISO(),
        url
      },
      error
    };
  }

  /**
   * Formatea la respuesta para búsqueda específica (primer resultado con datos completos)
   * Usado para tipo: searchSpecific
   */
  formatSearchSpecificResponse({
    success,
    marketplace,
    currentPrice = 0,
    originalPrice = 0,
    title = '',
    image = '',
    productUrl = '',
    method = 'Search-First-Result',
    error = null,
    url = '',
    details = {}
  }) {
    const country = details.country || details.countryCode || null;
    const finalCurrent = cleanPrice(currentPrice, country, url);
    const finalOriginal = cleanPrice(originalPrice || currentPrice, country, url);
    const currencyConfig = getCurrencyConfig(country, url);

    const rawPayOptions = details.pay_options || details.payOptions || {};
    const formattedPayOptions = {};

    for (const [key, opt] of Object.entries(rawPayOptions)) {
      if (!opt || (!opt.price && typeof opt !== 'number')) continue;
      const optPrice = typeof opt === 'number' ? opt : cleanPrice(opt.price, country, url);
      if (optPrice <= 0) continue;

      const optDiscount = (finalCurrent > 0 && finalCurrent > optPrice)
        ? Math.round((1 - (optPrice / finalCurrent)) * 100)
        : 0;

      formattedPayOptions[key] = {
        id: opt.id || key,
        name: opt.name || key,
        price: optPrice,
        currency: currencyConfig.currency || 'COP',
        discount_percentage: optDiscount,
        badge: opt.badge || null,
        ...(opt.installments ? { installments: opt.installments } : {}),
        ...(opt.icon ? { icon: opt.icon } : {})
      };
    }

    return {
      success,
      scrapeType: 'searchSpecific',
      marketplace,
      product: {
        title,
        image,
        url: productUrl
      },
      prices: {
        current: finalCurrent,
        original: finalOriginal,
        discount_percentage: finalOriginal > finalCurrent
          ? Math.round((1 - (finalCurrent / finalOriginal)) * 100)
          : 0,
        currency: currencyConfig.currency || 'COP',
        pay_options: formattedPayOptions
      },
      metadata: {
        method,
        timestamp: nowColombiaISO(),
        searchUrl: url
      },
      error
    };
  }

  /**
   * Limpia precios (delegado a utilidad)
   */
  cleanPrice(val, countryCode, url) {
    return cleanPrice(val, countryCode, url);
  }
}

module.exports = BaseDomainStrategy;