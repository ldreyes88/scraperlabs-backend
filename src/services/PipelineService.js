// src/services/PipelineService.js
const PipelineRepository = require('../repositories/PipelineRepository');
const ProcessRepository = require('../repositories/ProcessRepository');
const ProcessDetailRepository = require('../repositories/ProcessDetailRepository');
const NodeRepository = require('../repositories/NodeRepository');
const AIService = require('./AIService');
const CatalogRAGService = require('./CatalogRAGService');
const ScraperService = require('./ScraperService');
const { calculateHomologyScore } = require('../utils/HomologyMatcher');
const { nowColombiaISO } = require('../utils/time');
const { searchVtexProducts } = require('../utils/vtex');

const HUNTER_CACHE_TTL_MS = Number(process.env.HUNTER_CACHE_TTL_MS || 15 * 60 * 1000);
const HUNTER_CACHE_MAX_ENTRIES = Number(process.env.HUNTER_CACHE_MAX_ENTRIES || 300);

const liveHunterProcessCache = new Map();
const liveHunterProcessInFlight = new Map();
const hunterResultCache = new Map();
const hunterResultInFlight = new Map();

function normalizeTextKey(val) {
  return String(val || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

function buildHunterCacheKey(inputData = {}, extra = {}) {
  const rawQuery = extra.searchTerms || inputData?.query || inputData?.name || inputData?.product_family_name || '';
  const rawMarkets = extra.targetMarkets || inputData?.marketplaces || ['exito', 'alkosto', 'mercadolibre'];
  const markets = (Array.isArray(rawMarkets) ? rawMarkets : String(rawMarkets).split(','))
    .map(m => String(m || '').trim().toLowerCase().replace(/[^a-z]/g, ''))
    .filter(Boolean)
    .sort();

  return JSON.stringify({
    q: normalizeTextKey(rawQuery),
    m: markets,
    d: Boolean(extra.isDiscoveryMode ?? inputData?.discoveryMode),
    l: Number(extra.limitPerMarket || 0),
    p: Number(inputData?.price || inputData?.currentPrice || 0) || 0,
    b: normalizeTextKey(inputData?.brand),
    c: normalizeTextKey(inputData?.category),
    mod: normalizeTextKey(inputData?.model || inputData?.modelName),
    cid: normalizeTextKey(extra.clientId)
  });
}

function getValidCache(map, key) {
  const entry = map.get(key);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    map.delete(key);
    return null;
  }
  return entry;
}

function setBoundedCache(map, key, payload, ttlMs = HUNTER_CACHE_TTL_MS) {
  const now = Date.now();
  if (map.size >= HUNTER_CACHE_MAX_ENTRIES) {
    for (const [k, v] of map.entries()) {
      if (v.expiresAt <= now) map.delete(k);
    }
    if (map.size >= HUNTER_CACHE_MAX_ENTRIES) {
      const oldestKey = map.keys().next().value;
      if (oldestKey !== undefined) map.delete(oldestKey);
    }
  }
  map.set(key, { ...payload, expiresAt: now + ttlMs });
}

class PipelineService {
  /**
   * Iniciar la ejecución de un pipeline
   * @param {string} pipelineId
   * @param {Object} inputData
   * @param {Object} options - { isSync: boolean }
   */
  async start(pipelineId, inputData = {}, options = {}) {
    const {
      isSync = false,
      trigger = 'manual',
      userId = null,
      userEmail = null,
      clientId = null
    } = options;

    const shouldCacheLiveHunter =
      pipelineId === 'live-search-hunter' &&
      !inputData?.bypassCache &&
      !inputData?.forceRefresh &&
      HUNTER_CACHE_TTL_MS > 0;

    if (shouldCacheLiveHunter) {
      const cacheKey = buildHunterCacheKey(inputData, { clientId });
      const cached = getValidCache(liveHunterProcessCache, cacheKey);
      if (cached?.processId) {
        console.log(`[PipelineService] ⚡ Cache HIT para live-search-hunter ("${inputData?.query || inputData?.name || ''}") -> processId: ${cached.processId}`);
        return cached.processId;
      }

      const existingInFlight = liveHunterProcessInFlight.get(cacheKey);
      if (existingInFlight) {
        console.log(`[PipelineService] ⏳ Dedup in-flight para live-search-hunter ("${inputData?.query || inputData?.name || ''}")`);
        return existingInFlight;
      }

      const runPromise = (async () => {
        const processId = await this._startUncached(pipelineId, inputData, {
          isSync,
          trigger,
          userId,
          userEmail,
          clientId
        });
        setBoundedCache(liveHunterProcessCache, cacheKey, { processId });
        return processId;
      })();

      liveHunterProcessInFlight.set(cacheKey, runPromise);
      try {
        return await runPromise;
      } finally {
        liveHunterProcessInFlight.delete(cacheKey);
      }
    }

    return this._startUncached(pipelineId, inputData, {
      isSync,
      trigger,
      userId,
      userEmail,
      clientId
    });
  }

  async _startUncached(pipelineId, inputData = {}, options = {}) {
    const {
      isSync = false,
      trigger = 'manual',
      userId = null,
      userEmail = null,
      clientId = null
    } = options;

    // Crear el registro de proceso
    const processRecord = await ProcessRepository.create({
      processType: 'pipeline',
      pipelineId: pipelineId,
      clientId: clientId || null,
      userId: userId || null,
      userEmail: userEmail || null,
      status: 'pending',
      input: inputData,
      trigger: trigger,
      steps: []
    });

    const processId = processRecord.processId;

    // Ejecución
    const execution = this.execute(pipelineId, inputData, processId, {
      userId,
      userEmail,
      clientId,
      trigger
    });

    if (isSync) {
      await execution;
    } else {
      // Disparar ejecución en background (para API)
      execution.catch(err => {
        console.error(`[PipelineService] Error crítico:`, err);
        ProcessRepository.updateStatus(processId, 'failed');
      });
    }

    return processId;
  }

  /**
   * Ejecutar un pipeline por ID
   */
  async execute(pipelineId, inputData = {}, processId = null, executionContext = {}) {
    const pipeline = await PipelineRepository.getById(pipelineId);
    if (!pipeline) {
      throw new Error(`Pipeline ${pipelineId} no encontrado`);
    }

    if (!pipeline.enabled) {
      throw new Error(`Pipeline ${pipelineId} está desactivado`);
    }

    const state = {
      input: inputData,
      nodes: {},
      results: [],
      config: process.env,
      executionContext: {
        clientId: pipeline.clientId || executionContext.clientId || 'scraperlabs',
        userId: executionContext.userId || pipeline.ownerUserId || 'system',
        userEmail: executionContext.userEmail || pipeline.ownerEmail || '',
        pipelineId: pipeline.pipelineId,
        pipelineName: pipeline.name || pipeline.pipelineId,
        trigger: executionContext.trigger || 'manual'
      },
      startTime: nowColombiaISO()
    };

    console.log(`Iniciando ejecución de pipeline: ${pipelineId}${processId ? ` (Process: ${processId})` : ''}`);

    if (processId) {
      await ProcessRepository.updateStatus(processId, 'running');
    }

    // Empezar por el nodo 'start' o el primero de la lista
    let currentNodeId = pipeline.startNodeId || (pipeline.nodes && pipeline.nodes[0]?.id);
    
    while (currentNodeId) {
      const rawNode = pipeline.nodes.find(n => n.id === currentNodeId);
      if (!rawNode) {
        console.warn(`Nodo ${currentNodeId} no encontrado en el pipeline`);
        break;
      }

      // Hidratar nodo desde el catálogo si viene referenciado (nodeRef)
      const node = await this.resolveNodeDefinition(rawNode);

      console.log(`Ejecutando nodo: ${node.id} (${node.type})${node.nodeRef ? ` [ref: ${node.nodeRef}]` : ''}`);
      
      const startTime = Date.now();
      try {
        const nodeResult = await this.executeNode(node, state, pipeline);
        const duration = Date.now() - startTime;
        
        state.nodes[node.id] = nodeResult;
        
        // Detección inteligente de éxito para arrays (como SCRAPE_SEARCH) o objetos simples
        const isSuccess = Array.isArray(nodeResult) 
          ? nodeResult.some(r => r.success !== false && r.data?.success !== false) 
          : nodeResult?.success !== false && nodeResult?.data?.success !== false;

        state.results.push({
          nodeId: node.id,
          type: node.type,
          success: isSuccess,
          output: nodeResult,
          duration
        });

        if (processId) {
          await ProcessDetailRepository.create({
            processId,
            nodeId: node.id,
            nodeType: node.type,
            success: isSuccess,
            data: nodeResult,
            responseTime: duration
          }).catch(e => console.error(`Error guardando detalle del nodo ${node.id}:`, e));
        }

        if (!isSuccess) {
          throw new Error(nodeResult.error ? JSON.stringify(nodeResult.error) : `El nodo ${node.id} no devolvió resultados satisfactorios`);
        }

        // Determinar siguiente nodo considerando bifurcaciones, branches y acciones
        if (nodeResult && nodeResult.action === 'STOP') {
          console.log(`[Pipeline] Deteniendo ejecución por solicitud del nodo ${node.id}: ${nodeResult.message || 'Sin detalles'}`);
          currentNodeId = null;
          state.stopped = true;
        } else if (nodeResult && nodeResult.nextNode !== undefined) {
          console.log(`[Pipeline] Transición dinámica desde nodo ${node.id} hacia -> ${nodeResult.nextNode || 'FIN'}`);
          currentNodeId = nodeResult.nextNode;
        } else if (node.branches && Array.isArray(node.branches)) {
          const branchedNext = this.evaluateBranches(node.branches, state);
          currentNodeId = branchedNext !== undefined ? branchedNext : node.next;
        } else {
          currentNodeId = node.next;
        }
      } catch (error) {
        const duration = Date.now() - startTime;
        console.error(`[Pipeline Error] pipeline: ${pipelineId} | process: ${processId} | node: ${node.id} (${node.type}) - Details:`, error.message);
        // Ya se registró el error si el try falló limpiamente con success: false,
        // pero si fue una excepción directa, lo registramos.
        if (!state.results.find(r => r.nodeId === node.id && r.success === false)) {
          state.results.push({
            nodeId: node.id,
            type: node.type,
            success: false,
            error: error.message,
            duration
          });

          if (processId) {
            await ProcessDetailRepository.create({
              processId,
              nodeId: node.id,
              nodeType: node.type,
              success: false,
              error: error.message,
              responseTime: duration
            }).catch(e => console.error(`Error guardando detalle de error en nodo ${node.id}:`, e));
          }
        }

        // Determinar siguiente paso desde el error handler
        currentNodeId = node.onError || null;
      }
      
      // Actualizar progreso en el repositorio de procesos si aplica
      if (processId) {
        await ProcessRepository.updateSteps(processId, state.results);
      }
      
      // Si no hay nodo siguiente, rompemos el ciclo
      if (!currentNodeId) break;
    }

    if (processId) {
      // Determinar el status final analizando si hubo error
      const hasFailedStep = state.results.some(r => !r.success);
      let finalStatus = 'completed';
      
      if (hasFailedStep) {
        finalStatus = 'failed';
      } else if (state.stopped) {
        finalStatus = 'stopped';
      }

      // Extraer output final si un nodo lo generó (ej: Hunter scraping o Save Result)
      const finalOutput = state.output || 
        state.results.find(r => r.type === 'HUNTER_SCRAPING' || r.type === 'LIVE_HUNTER_SEARCH')?.output || 
        null;
      
      await ProcessRepository.updateStatus(processId, finalStatus, finalOutput);
    }

    state.endTime = nowColombiaISO();
    return state;
  }

  /**
   * Ejecutar un nodo específico
   */
  async executeNode(node, state, pipeline) {
    let output;
    switch (node.type) {
      case 'TRIGGER':
        output = state.input; // El trigger solo pasa el input inicial
        break;
      case 'AI_PROMPT':
        output = await this.handleAIPrompt(node, state);
        break;
      case 'SCRAPE_SEARCH':
        output = await this.handleScrapeSearch(node, state);
        break;
      case 'SCRAPE_DETAIL':
        output = await this.handleScrapeDetail(node, state);
        break;
      case 'DATA_MAPPING':
        output = await this.handleDataMapping(node, state);
        break;
      case 'SAVE_RESULT':
        output = await this.handleSaveResult(node, state, pipeline);
        break;
      case 'API_REQUEST':
        output = await this.handleApiRequest(node, state);
        break;
      case 'CONDITION':
        output = await this.handleCondition(node, state, pipeline);
        break;
      case 'HUNTER_SCRAPING':
      case 'LIVE_HUNTER_SEARCH':
        output = await this.handleHunterScraping(node, state);
        break;
      case 'HUNTER_VERIFY_VARIANTS':
        output = await this.handleHunterVerifyVariants(node, state);
        break;
      default:
        throw new Error(`Tipo de nodo no soportado: ${node.type}`);
    }
    return output;
  }

  /**
   * Manejador de AI_PROMPT
   */
  async handleAIPrompt(node, state) {
    const { promptTemplate, model, config, isJson = false, useCatalogRAG = false } = node.config;
    const isCatalogNode =
      useCatalogRAG ||
      node.id === 'gemini_cataloger' ||
      (typeof promptTemplate === 'string' && promptTemplate.includes('{{rag.'));

    // Inyectar contexto RAG de catálogo (fuente única: BotKnowledge + catálogo en vivo de Oferty)
    if (isCatalogNode) {
      const ragNodeOutput =
        state.nodes?.rag_search?.data ||
        state.nodes?.Rag_Search?.data ||
        null;

      const ragBundle = await CatalogRAGService.buildFullRAGContext({
        query: state.input?.product_family_name || state.input?.query || '',
        brand: state.input?.candidate_brand || state.input?.brand || '',
        category: state.input?.candidate_category || state.input?.category || '',
        liveData: ragNodeOutput
      });

      state.rag = {
        catalog_rules: ragBundle.rulesText,
        catalog_examples: ragBundle.livePromptSection,
        catalog_context: ragBundle.combinedContext
      };
    }

    // Resolver variables en el template
    const prompt = this.resolveTemplate(promptTemplate, state);
    const execCtx = state.executionContext || {};
    const telemetry = {
      clientId: execCtx.clientId || 'scraperlabs',
      userId: execCtx.userId || 'system',
      userEmail: execCtx.userEmail || '',
      resourceType: 'pipeline',
      resourceId: execCtx.pipelineId || node.id || 'pipeline',
      resourceName: execCtx.pipelineName || execCtx.pipelineId || 'Pipeline IA',
      operation: node.id || 'ai_prompt'
    };

    if (isJson) {
      const result = await AIService.generateJSON(prompt, model, config, telemetry);
      if (isCatalogNode && result && typeof result === 'object' && result.family) {
        return CatalogRAGService.enforceCatalogStandards(result);
      }
      return result;
    } else {
      return await AIService.generateContent(prompt, model, config, telemetry);
    }
  }

  /**
   * Manejador de SCRAPE_SEARCH
   */
  async handleScrapeSearch(node, state) {
    const { queryTemplate, limit = 5 } = node.config;
    const query = this.resolveTemplate(queryTemplate, state);
    
    // Resolver domainIds dinámicamente si es un template
    let domainIds = this.resolveTemplate(node.config.domainIds, state);
    
    // Asegurarse de que domainIds sea un array
    if (!Array.isArray(domainIds)) {
      if (typeof domainIds === 'string') {
        try {
          // Intentar parsear si viene como string JSON (ej: de un prompt de AI)
          const parsed = JSON.parse(domainIds);
          domainIds = Array.isArray(parsed) ? parsed : [domainIds];
        } catch (e) {
          // Si no es JSON, tratar como un ID único o lista separada por comas
          domainIds = domainIds.includes(',') 
            ? domainIds.split(',').map(d => d.trim()) 
            : [domainIds];
        }
      } else {
        domainIds = [];
      }
    }

    // Obtener configuraciones de los dominios involucrados
    const DomainConfigService = require('./DomainConfigService');
    
    const promises = domainIds.map(async (domainId) => {
      try {
        const config = await DomainConfigService.getConfig(domainId);
        
        // Buscar el template de URL de búsqueda. 
        // Se espera que esté en config.searchUrlTemplate (ej: "https://listado.mercadolibre.com.co/{{query}}")
        const searchUrlTemplate = config.searchUrlTemplate || node.config.searchUrlTemplates?.[domainId];
        
        if (!searchUrlTemplate) {
          throw new Error(`No se encontró searchUrlTemplate para el dominio ${domainId}`);
        }

        // El template del dominio puede usar {{query}}
        const urlNodeState = { ...state, query: encodeURIComponent(query) };
        const searchUrl = this.resolveTemplate(searchUrlTemplate, urlNodeState);

        console.log(`Ejecutando scraping de búsqueda en ${domainId}: ${searchUrl}`);
        
        // saveLog = false para no polucionar la tabla de procesos con logs individuales de cada tienda dentro de un pipeline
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

  /**
   * Manejador de SCRAPE_DETAIL
   */
  async handleScrapeDetail(node, state) {
    const { urlTemplate, saveLog = true } = node.config;
    const url = this.resolveTemplate(urlTemplate, state);
    
    console.log(`[PipelineService] Ejecutando SCRAPE_DETAIL para: ${url}`);
    const result = await ScraperService.scrapeUrl(url, saveLog, 'detail');
    
    // Retornar el objeto completo para que el motor de pipeline vea result.success
    return result;
  }

  /**
   * Manejador de SAVE_RESULT
   */
  async handleSaveResult(node, state, pipeline) {
    const { dataTemplate, resultKey = 'finalResult' } = node.config;
    const dataToSave = this.resolveTemplate(dataTemplate, state);
    
    // Por ahora guardamos en la tabla de resultados de pipelines (si existe)
    // O simplemente marcamos el resultado en el log del proceso
    const item = {
      resultId: require('uuid').v4(),
      pipelineId: pipeline?.pipelineId || 'unknown', 
      data: dataToSave,
      timestamp: new Date().toISOString()
    };
    
    // Simulación de guardado por ahora (podríamos crear una tabla dedicada)
    console.log(`[SAVE_RESULT] Guardando resultado:`, JSON.stringify(item, null, 2));
    
    return { success: true, resultId: item.resultId };
  }

  /**
   * Manejador de DATA_MAPPING
   */
  async handleDataMapping(node, state) {
    const { mapping } = node.config;
    const result = {};
    
    for (const [key, template] of Object.entries(mapping)) {
      result[key] = this.resolveTemplate(template, state);
    }
    
    return result;
  }

  /**
   * Manejador de API_REQUEST (Peticiones HTTP externas)
   */
  async handleApiRequest(node, state) {
    const axios = require('axios');
    const { 
      url: urlTemplate, 
      method = 'GET', 
      headers: headersTemplates = {}, 
      bodyTemplate, 
      timeout = 30000 
    } = node.config;

    let url = this.resolveTemplate(urlTemplate, state);

    // Codificar valores de query string de forma segura (evita errores con espacios, comillas o acentos)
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

    // Resolver headers
    const headers = {};
    for (const [key, template] of Object.entries(headersTemplates)) {
      headers[key] = this.resolveTemplate(template, state);
    }

    // Auto-inyectar API key interna si es para Oferty
    const internalUrl = process.env.OFERTY_INTERNAL_API_URL;
    const internalKey = process.env.OFERTY_INTERNAL_API_KEY;
    if (internalUrl && url.startsWith(internalUrl) && internalKey && !headers['x-internal-api-key']) {
      headers['x-internal-api-key'] = internalKey;
    }

    // Resolver body si aplica
    let data = null;
    if (['POST', 'PUT', 'PATCH'].includes(method.toUpperCase()) && bodyTemplate) {
      // Si el bodyTemplate es un string que parece un objeto/variable completa {{nodes.x.y}}
      // resolveTemplate lo devolverá como stringified JSON si es un objeto.
      const resolvedBody = this.resolveTemplate(bodyTemplate, state);
      
      try {
        // Intentar parsear si es un string que representa un JSON
        data = typeof resolvedBody === 'string' ? JSON.parse(resolvedBody) : resolvedBody;
      } catch (e) {
        // Si no es JSON válido, enviar como string (ej: form-data o texto plano)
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

  /**
   * Utilidad para resolver variables tipo {{input.productName}} o {{nodes.start.id}}
   * Soporta strings, objetos y arrays de forma recursiva.
   */
  resolveTemplate(template, state) {
    if (!template) return template;

    // Si es un objeto o array, procesar recursivamente
    if (typeof template === 'object') {
      if (Array.isArray(template)) {
        return template.map(item => this.resolveTemplate(item, state));
      }
      
      const resolvedObj = {};
      for (const [key, value] of Object.entries(template)) {
        resolvedObj[key] = this.resolveTemplate(value, state);
      }
      return resolvedObj;
    }

    if (typeof template !== 'string') return template;
    
    // Helper para navegación tolerante a mayúsculas en state.nodes (ej: Rag_Search -> rag_search)
    const resolvePath = (pathStr) => {
      const parts = pathStr.split('.');
      let current = state;
      for (let idx = 0; idx < parts.length; idx++) {
        const part = parts[idx];
        if (!current || typeof current !== 'object') {
          return { found: false, missingPart: part };
        }
        if (current[part] !== undefined) {
          current = current[part];
        } else if (idx === 1 && parts[0] === 'nodes') {
          const ciKey = Object.keys(current).find(k => k.toLowerCase() === part.toLowerCase());
          if (ciKey !== undefined) {
            current = current[ciKey];
          } else {
            return { found: false, missingPart: part };
          }
        } else {
          return { found: false, missingPart: part };
        }
      }
      return { found: true, value: current };
    };

    // Si el template es exactamente un tag {{variable}}, devolvemos el valor crudo (obj, array, etc)
    const trimmed = template.trim();
    const tagMatch = trimmed.match(/^\{\{(.+?)\}\}$/);
    
    if (tagMatch && !trimmed.includes('}} {{')) {
      const path = tagMatch[1].trim();
      const lookup = resolvePath(path);
      if (lookup.found) return lookup.value;
    }
    
    // Reemplazo estándar para templates compuestos (devuelve siempre string)
    return template.replace(/\{\{([^}]+)\}\}/g, (match, path) => {
      const trimmedPath = path.trim();

      // Soporte para {{config.ENV_VAR}} usando variables de entorno
      if (trimmedPath.startsWith('config.')) {
        const envVar = trimmedPath.replace(/^config\./, '');
        return process.env[envVar] !== undefined ? process.env[envVar] : '';
      }

      const lookup = resolvePath(trimmedPath);
      if (!lookup.found) {
        console.warn(`[Pipeline] Variable {{${trimmedPath}}} no resuelta. Falta '${lookup.missingPart}' en el estado.`);
        return match;
      }

      const current = lookup.value;
      return typeof current === 'object' ? JSON.stringify(current) : current;
    });
  }
  /**
   * Hidrata un nodo a partir del catálogo independiente si tiene nodeRef
   */
  async resolveNodeDefinition(rawNode) {
    if (!rawNode.nodeRef) {
      return rawNode;
    }

    try {
      const catalogNode = await NodeRepository.getById(rawNode.nodeRef);
      if (!catalogNode) {
        throw new Error(`Nodo referenciado '${rawNode.nodeRef}' no existe en el catálogo ScraperLab-Nodes`);
      }

      return {
        ...catalogNode,
        ...rawNode,
        id: rawNode.id,
        type: rawNode.type || catalogNode.type,
        name: rawNode.name || catalogNode.name,
        category: catalogNode.category || 'general',
        config: {
          ...(catalogNode.defaultConfig || {}),
          ...(rawNode.configOverride || rawNode.config || {})
        },
        next: rawNode.next,
        onError: rawNode.onError,
        branches: rawNode.branches
      };
    } catch (err) {
      console.error(`[resolveNodeDefinition] Error al resolver nodeRef ${rawNode.nodeRef}:`, err.message);
      throw err;
    }
  }

  /**
   * Manejador de CONDITION
   * Soporta tanto evaluación de expresiones lógicas directas (ej: "var > 1" -> onTrue/onFalse)
   * como detección de cambios contra ejecuciones históricas (retrocompatibilidad).
   */
  async handleCondition(node, state, pipeline) {
    const config = node.config || {};
    const { 
      expression, 
      operator, 
      left, 
      onTrue, 
      onFalse,
      compare, 
      onNoChange = 'STOP', 
      onDifference = 'CONTINUE',
      forceEveryHours = null 
    } = config;

    // CASO 1: Condición lógica por expresión o comparación directa ("Si var > 1 --> nodo33")
    if (expression || operator || (left && config.right !== undefined)) {
      const isMet = this.evaluateConditionRule(config, state);
      const nextNode = isMet ? onTrue : onFalse;
      
      console.log(`[ConditionNode] '${node.id}' - Evaluación: ${isMet ? 'TRUE' : 'FALSE'} -> Siguiente nodo: ${nextNode || (isMet ? (node.next || 'TERMINAR') : 'TERMINAR')}`);

      return {
        success: true,
        conditionResult: isMet,
        nextNode: nextNode !== undefined ? nextNode : (isMet ? node.next : null),
        action: nextNode === 'STOP' || (!isMet && onFalse === null) ? 'STOP' : 'CONTINUE',
        message: `Condición ${isMet ? 'cumplida (true)' : 'no cumplida (false)'}`
      };
    }

    // CASO 2: Comparación histórica contra proceso previo (Retrocompatibilidad)
    if (compare) {
      const currentValue = this.resolveTemplate(compare, state);
      console.log(`[ConditionNode] Valor actual para ${node.id}:`, currentValue);

      const lastProcess = await ProcessRepository.findLastByPipeline(pipeline.pipelineId, state.input);
      let hasChanged = true;

      if (lastProcess && lastProcess.steps) {
        const lastNodeResult = lastProcess.steps.find(s => s.nodeId === node.id);
        const lastValue = lastNodeResult?.output?.value;

        console.log(`[ConditionNode] Valor anterior para ${node.id}:`, lastValue);

        if (lastValue !== undefined && lastValue === currentValue) {
          hasChanged = false;

          if (forceEveryHours) {
            const lastTime = new Date(lastProcess.timestamp).getTime();
            const hoursSinceLast = (Date.now() - lastTime) / (1000 * 60 * 60);

            if (hoursSinceLast >= forceEveryHours) {
              console.log(`[ConditionNode] Forzando ejecución por tiempo transcurrido: ${hoursSinceLast.toFixed(1)}h >= ${forceEveryHours}h`);
              hasChanged = true;
            }
          }
        }
      }

      const action = hasChanged ? onDifference : onNoChange;
      console.log(`[ConditionNode] Resultado: ${hasChanged ? 'CAMBIO (o forzado)' : 'SIN CAMBIO'} -> Acción: ${action}`);

      return { 
        success: true, 
        value: currentValue, 
        action: action,
        message: action === 'STOP' ? 'Condición cumplida para detener' : 'Condición cumplida para continuar'
      };
    }

    // Por defecto si no hay configuración
    return { success: true, action: 'CONTINUE' };
  }

  /**
   * Evalúa una regla condicional y retorna true o false
   */
  evaluateConditionRule(config, state) {
    const { expression, left, operator, right } = config;

    // Caso A: Expresión directa, ej: "{{nodes.nodo44.var}} > 1"
    if (expression && typeof expression === 'string') {
      return this.evaluateExpression(expression, state);
    }

    // Caso B: Parámetros estructurados (left, operator, right)
    if (operator) {
      const resolvedLeft = this.resolveTemplate(left, state);
      const resolvedRight = this.resolveTemplate(right, state);
      return this.compareValues(resolvedLeft, operator, resolvedRight);
    }

    return false;
  }

  /**
   * Parsea y evalúa expresiones tipo: "A > B", "A == B", "A <= B", etc.
   */
  evaluateExpression(expression, state) {
    const resolvedExp = this.resolveTemplate(expression, state);

    // Buscar operadores comunes
    const opRegex = /^(.*?)\s*(>=|<=|===|!==|==|!=|>|<|includes|contains)\s*(.*)$/;
    const match = String(resolvedExp).trim().match(opRegex);

    if (!match) {
      const val = this.resolveTemplate(expression, state);
      return Boolean(val && val !== 'false' && val !== '0');
    }

    let [, leftStr, op, rightStr] = match;
    leftStr = leftStr.trim();
    rightStr = rightStr.trim();

    const parseVal = (v) => {
      if (v === 'true') return true;
      if (v === 'false') return false;
      if (v === 'null') return null;
      if (v === 'undefined') return undefined;
      if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
        return v.slice(1, -1);
      }
      if (!isNaN(Number(v))) return Number(v);
      return v;
    };

    const leftVal = parseVal(leftStr);
    const rightVal = parseVal(rightStr);

    return this.compareValues(leftVal, op, rightVal);
  }

  /**
   * Compara dos valores de acuerdo con el operador especificado
   */
  compareValues(left, operator, right) {
    const leftNum = Number(left);
    const rightNum = Number(right);
    const areNumbers = !isNaN(leftNum) && !isNaN(rightNum) && typeof left !== 'boolean' && typeof right !== 'boolean';

    const valL = areNumbers ? leftNum : left;
    const valR = areNumbers ? rightNum : right;

    switch (operator) {
      case '>':
        return valL > valR;
      case '<':
        return valL < valR;
      case '>=':
        return valL >= valR;
      case '<=':
        return valL <= valR;
      case '==':
      case '===':
      case 'equals':
        return valL == valR;
      case '!=':
      case '!==':
        return valL != valR;
      case 'includes':
      case 'contains':
        if (Array.isArray(valL)) return valL.includes(valR);
        return String(valL).includes(String(valR));
      case 'empty':
        return valL === null || valL === undefined || valL === '' || (Array.isArray(valL) && valL.length === 0);
      case 'notEmpty':
        return valL !== null && valL !== undefined && valL !== '' && (!Array.isArray(valL) || valL.length > 0);
      default:
        console.warn(`[Pipeline] Operador condicional desconocido: ${operator}`);
        return false;
    }
  }

  /**
   * Evalúa ramas condicionales opcionales
   */
  evaluateBranches(branches, state) {
    for (const branch of branches) {
      if (branch.if) {
        const matches = this.evaluateExpression(branch.if, state);
        if (matches) {
          return branch.then;
        }
      }
    }
    return undefined;
  }

  /**
   * Manejador de HUNTER_SCRAPING / LIVE_HUNTER_SEARCH
   * Busca simultáneamente en tiempo real en los comercios seleccionados (Alkosto, Éxito, Mercado Libre, etc.)
   * Extrae la posición #1 (Top 1) de cada tienda y clasifica la intención con Gemini.
   */
  async handleHunterScraping(node, state) {
    const query = state.input?.query || state.input?.name || state.input?.product_family_name || '';
    const isDiscoveryMode = node.config?.mode === 'discovery' || Boolean(state.input?.discoveryMode);
    const limitPerMarket = Number(node.config?.limitPerMarket || (isDiscoveryMode ? 6 : 3));
    const rawMarkets = state.input?.marketplaces || node.config?.marketplaces || ['exito', 'alkosto', 'mercadolibre'];
    const isGift = Boolean(state.input?.isGift);

    const targetMarkets = Array.isArray(rawMarkets) 
      ? rawMarkets 
      : String(rawMarkets).split(',').map(m => m.trim().toLowerCase());

    // Extraer pulgadas únicamente para categorías de pantallas grandes (TVs / Monitores)
    const specs = state.input?.specs || {};
    let searchTerms = query;
    const categoryNorm = String(state.input?.category || '').toLowerCase();
    const isLargeScreenCategory = /(televisor|tv|monitor|proyector)/i.test(categoryNorm) || /(televisor|smart\s*tv|uhd|qled|oled|monitor)/i.test(query);
    const inchSpec = specs.tamano_pantalla || specs.pulgadas || (isLargeScreenCategory ? specs.pantalla : null) || state.input?.tamano_pantalla;
    if (inchSpec && isLargeScreenCategory && !/\b\d+\s*(pulgadas|pulg|"|'|cm)\b/i.test(query)) {
      const inchStr = String(inchSpec);
      const explicitMatch = inchStr.match(/(\d+(?:\.\d+)?)\s*(?:pulgadas|pulg|"|')/i) || inchStr.match(/^\s*(\d+)\s*$/);
      const parsedInches = explicitMatch ? Math.round(Number(explicitMatch[1])) : 0;
      if (parsedInches >= 18) {
        searchTerms = `${query} ${parsedInches} Pulgadas`;
      }
    }

    // Si el producto tiene color en specs/variantSpecs y no está en el query, incluirlo en los términos de búsqueda
    const variantSpecs = state.input?.variantSpecs || {};
    const colorSpec = state.input?.color || variantSpecs.color || specs.color || specs.Color || '';
    if (colorSpec && !new RegExp(`\\b${String(colorSpec).trim().split(/\s+/)[0]}\\b`, 'i').test(searchTerms)) {
      searchTerms = `${searchTerms} ${String(colorSpec).trim()}`;
    }

    // Evaluar al menos 6 candidatos por tienda cuando hay variantes definidas para no perder la variante exacta
    const hasVariants = Boolean(colorSpec) || Object.keys(variantSpecs).length > 0;
    const effectiveLimit = hasVariants ? Math.max(limitPerMarket, 6) : limitPerMarket;

    console.log(`[Hunter] Iniciando búsqueda multi-sitio en paralelo para: "${searchTerms}" (Original: "${query}")`, targetMarkets);

    const shouldCacheHunter =
      !state.input?.bypassCache &&
      !state.input?.forceRefresh &&
      HUNTER_CACHE_TTL_MS > 0;

    const hunterCacheKey = shouldCacheHunter
      ? buildHunterCacheKey(state.input, {
          searchTerms,
          targetMarkets,
          isDiscoveryMode,
          limitPerMarket
        })
      : null;

    if (hunterCacheKey) {
      const cachedHunter = getValidCache(hunterResultCache, hunterCacheKey);
      if (cachedHunter?.data) {
        console.log(`[Hunter] ⚡ Cache HIT para "${searchTerms}" (${targetMarkets.join(', ')})`);
        const cloned = { ...cachedHunter.data, fromCache: true };
        state.output = cloned;
        return cloned;
      }

      const inFlightHunter = hunterResultInFlight.get(hunterCacheKey);
      if (inFlightHunter) {
        console.log(`[Hunter] ⏳ Dedup in-flight para "${searchTerms}" (${targetMarkets.join(', ')})`);
        const sharedResult = await inFlightHunter;
        const cloned = { ...sharedResult, fromCache: true };
        state.output = cloned;
        return cloned;
      }
    }

    const executeHunterWork = async () => {

    const MARKETPLACE_CONFIGS = {
      'alkosto': {
        domainId: 'alkosto.com',
        name: 'Alkosto',
        searchUrl: (q) => `https://www.alkosto.com/search?text=${encodeURIComponent(q)}`
      },
      'ktronix': {
        domainId: 'ktronix.com',
        name: 'Ktronix',
        searchUrl: (q) => `https://www.ktronix.com/search?text=${encodeURIComponent(q)}`
      },
      'alkomprar': {
        domainId: 'alkomprar.com',
        name: 'Alkomprar',
        searchUrl: (q) => `https://www.alkomprar.com/search?text=${encodeURIComponent(q)}`
      },
      'exito': {
        domainId: 'exito.com',
        name: 'Éxito',
        vtex: true,
        searchUrl: (q) => `https://www.exito.com/s?q=${encodeURIComponent(q)}`
      },
      'jumbo': {
        domainId: 'jumbocolombia.com',
        name: 'Jumbo',
        vtex: true,
        searchUrl: (q) => `https://www.jumbocolombia.com/${encodeURIComponent(q)}?_q=${encodeURIComponent(q)}&map=ft`
      },
      'metro': {
        domainId: 'tiendasmetro.co',
        name: 'Metro',
        vtex: true,
        searchUrl: (q) => `https://www.tiendasmetro.co/${encodeURIComponent(q)}?_q=${encodeURIComponent(q)}&map=ft`
      },
      'olimpica': {
        domainId: 'olimpica.com',
        name: 'Olímpica',
        vtex: true,
        searchUrl: (q) => `https://www.olimpica.com/${encodeURIComponent(q)}?_q=${encodeURIComponent(q)}&map=ft`
      },
      'panamericana': {
        domainId: 'panamericana.com.co',
        name: 'Panamericana',
        vtex: true,
        searchUrl: (q) => `https://www.panamericana.com.co/${encodeURIComponent(q)}?_q=${encodeURIComponent(q)}&map=ft`
      },
      'homecenter': {
        domainId: 'homecenter.com.co',
        name: 'Homecenter',
        searchUrl: (q) => `https://www.homecenter.com.co/homecenter-co/search/?Ntt=${encodeURIComponent(q)}`
      },
      'mercadolibre': {
        domainId: 'mercadolibre.com.co',
        name: 'Mercado Libre',
        searchUrl: (q) => `https://listado.mercadolibre.com.co/${encodeURIComponent(q)}`
      },
      'falabella': {
        domainId: 'falabella.com.co',
        name: 'Falabella',
        searchUrl: (q) => `https://www.falabella.com.co/falabella-co/search?Ntt=${encodeURIComponent(q)}`
      },
      'maccenter': {
        domainId: 'mac-center.com',
        name: 'Mac Center',
        searchUrl: (q) => `https://mac-center.com/search?q=${encodeURIComponent(q)}`
      },
      'ishop': {
        domainId: 'co.tiendasishop.com',
        name: 'iShop',
        searchUrl: (q) => `https://co.tiendasishop.com/search?q=${encodeURIComponent(q)}`
      },
      'claro': {
        domainId: 'tienda.claro.com.co',
        name: 'Tienda Claro',
        searchUrl: (q) => `https://tienda.claro.com.co/claro/catalogo?q=${encodeURIComponent(q)}`
      }
    };

    const toSafeNumber = (val, fallback = 0) => {
      const n = Number(val);
      return Number.isFinite(n) ? n : fallback;
    };

    // Datos base para evaluación de homología
    const baseProductInfo = {
      name: searchTerms,
      price: toSafeNumber(state.input?.price || state.input?.currentPrice || 0),
      brand: state.input?.brand || '',
      category: state.input?.category || '',
      model: state.input?.model || state.input?.modelName || '',
      color: colorSpec || '',
      ram: state.input?.ram || variantSpecs.ram || specs.ram || specs.memoria_ram || specs.RAM || '',
      storage: state.input?.storage || variantSpecs.storage || specs.storage || specs.almacenamiento || specs.capacidad || '',
      variantSpecs,
      variantType: Array.isArray(state.input?.variantType) ? state.input.variantType : []
    };

    // Scraping en paralelo para todos los comercios seleccionados
    const promises = targetMarkets.map(async (marketKey) => {
      const key = marketKey.toLowerCase().replace(/[^a-z]/g, '');
      console.log(`[Hunter] Ejecutando búsqueda live para ${key} con término "${searchTerms}"...`);

      let candidates = [];
      const marketCfg = MARKETPLACE_CONFIGS[key];

      // 1. TIENDAS VTEX COLOMBIA (Éxito, Jumbo, Metro, Olímpica, Panamericana — API directa < 200ms)
      if (marketCfg?.vtex) {
        try {
          const items = await searchVtexProducts(marketCfg.domainId, searchTerms, effectiveLimit);
          if (items.length > 0) {
            candidates = items.slice(0, effectiveLimit).map((item, idx) => ({
              marketplace: marketCfg.name,
              marketplaceName: marketCfg.name,
              store: marketCfg.name,
              domainId: marketCfg.domainId,
              seller: item.seller || marketCfg.name,
              name: item.title || query,
              productName: item.title || query,
              title: item.title || query,
              brand: item.brand || '',
              currentPrice: item.currentPrice,
              originalPrice: item.originalPrice,
              discount: item.discount,
              pay_options: item.pay_options || {},
              url: item.url || marketCfg.searchUrl(searchTerms),
              image: item.image || null,
              position: idx + 1
            }));
          }
        } catch (err) {
          console.warn(`[Hunter] Error en conector directo VTEX de ${marketCfg.name}:`, err.message);
        }
      }

      // 2. ALKOSTO / KTRONIX / ALKOMPRAR (Conector oficial Algolia Search < 100ms)
      else if (key === 'alkosto' || key === 'ktronix' || key === 'alkomprar') {
        try {
          const appId = 'QX5IPS1B1Q';
          const apiKey = 'ODNiNzFhOTg5MWEyNWYxZGIyMmMyODFjYjNkMWU3NjVhNjUzYzgzZWUwMjkwODI3NmM4MDliNTY4OTEzODc5NCZmaWx0ZXJzPWF2YWlsYWJsZUJ1eUJ1dE5vdFZpc2libGVfYm9vbGVhbiUzQWZhbHNl';
          const algoliaMap = {
            alkosto: { index: 'alkostoIndexAlgoliaPRD', host: 'https://www.alkosto.com', name: 'Alkosto' },
            ktronix: { index: 'ktronixIndexAlgoliaPRD', host: 'https://www.ktronix.com', name: 'Ktronix' },
            alkomprar: { index: 'alkomprarIndexAlgoliaPRD', host: 'https://www.alkomprar.com', name: 'Alkomprar' }
          };
          const { index: indexName, host, name: storeName } = algoliaMap[key];
          const algoliaUrl = `https://${appId}-dsn.algolia.net/1/indexes/${indexName}/query`;

          const res = await fetch(algoliaUrl, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'X-Algolia-Application-Id': appId,
              'X-Algolia-API-Key': apiKey
            },
            body: JSON.stringify({ query: searchTerms, hitsPerPage: effectiveLimit })
          });

          if (res.ok) {
            const data = await res.json();
            if (Array.isArray(data.hits) && data.hits.length > 0) {
              candidates = data.hits.slice(0, effectiveLimit).map((hit, idx) => {
                const price = toSafeNumber(hit.lowestprice_double || hit.discountprice_double || hit.pricevalue_cop_double, 0);
                const origPrice = toSafeNumber(hit.baseprice_cop_string || hit.pricevalue_cop_double, price);
                const discount = toSafeNumber(hit.percentagediscount_string, (origPrice > price && origPrice > 0 ? Math.round(((origPrice - price) / origPrice) * 100) : 0));
                const pUrl = hit.url_es_string ? `${host}${hit.url_es_string}` : `${host}/search?text=${encodeURIComponent(searchTerms)}`;
                const pImg = hit['img-750wx750h_string'] || hit['img-310wx310h_string'] || hit['img-1400wx1400h_string'] || null;
                const pName = hit.name_text_es || query;
                const pBrand = hit.brand_string || (Array.isArray(hit.brand_string_mv) ? hit.brand_string_mv[0] : hit.marca_text) || '';

                return {
                  marketplace: storeName,
                  marketplaceName: storeName,
                  store: storeName,
                  domainId: `${key}.com`,
                  name: pName,
                  productName: pName,
                  title: pName,
                  brand: pBrand,
                  currentPrice: price,
                  originalPrice: origPrice,
                  discount,
                  url: pUrl,
                  image: pImg,
                  position: idx + 1
                };
              });
            }
          }
        } catch (err) {
          console.warn(`[Hunter] Error en conector directo de ${key}:`, err.message);
        }
      }

      // 3. HOMECENTER COLOMBIA (Conector oficial BFF Search API < 200ms)
      else if (key === 'homecenter') {
        try {
          const hcUrl = `https://www.homecenter.com.co/s/search/v1/soco?q=${encodeURIComponent(searchTerms)}&currentpage=1&priceGroup=10`;
          const res = await fetch(hcUrl, {
            headers: {
              'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
              'Accept': 'application/json'
            }
          });
          if (res.ok) {
            const json = await res.json();
            const results = json?.data?.results || [];
            if (Array.isArray(results) && results.length > 0) {
              candidates = results.slice(0, limitPerMarket).map((item, idx) => {
                const prices = Array.isArray(item.prices) ? item.prices : [];
                const internetObj = prices.find((p) => String(p.type).toUpperCase() === 'INTERNET') || prices[0];
                const normalObj = prices.find((p) => String(p.type).toUpperCase() === 'NORMAL') || internetObj;
                const cmrObj = prices.find((p) => String(p.type).toUpperCase() === 'CMR');

                const price = toSafeNumber(internetObj?.priceWithoutFormatting, 0);
                const origPrice = toSafeNumber(normalObj?.priceWithoutFormatting, price);
                const discount = (origPrice > price && origPrice > 0) ? Math.round(((origPrice - price) / origPrice) * 100) : 0;
                const pName = item.displayName || query;
                const pUrl = item.productId
                  ? `https://www.homecenter.com.co/homecenter-co/product/${item.productId}`
                  : marketCfg.searchUrl(searchTerms);

                const pay_options = {};
                const cmrPrice = toSafeNumber(cmrObj?.priceWithoutFormatting, 0);
                if (cmrPrice > 0 && cmrPrice < price) {
                  pay_options.cmr = {
                    id: 'cmr',
                    name: 'Tarjeta CMR',
                    price: cmrPrice,
                    currency: 'COP',
                    discount_percentage: Math.round((1 - (cmrPrice / price)) * 100),
                    badge: 'CMR'
                  };
                }

                return {
                  marketplace: 'Homecenter',
                  marketplaceName: 'Homecenter',
                  store: 'Homecenter',
                  domainId: 'homecenter.com.co',
                  name: pName,
                  productName: pName,
                  title: pName,
                  brand: item.brand || '',
                  currentPrice: price,
                  originalPrice: origPrice,
                  discount,
                  pay_options,
                  url: pUrl,
                  image: item.mediaUrls?.[0] || null,
                  position: idx + 1
                };
              }).filter((c) => c.currentPrice > 0);
            }
          }
        } catch (err) {
          console.warn('[Hunter] Error en conector directo de Homecenter:', err.message);
        }
      }

      // 3. MERCADO LIBRE / FALABELLA / OTROS (ScraperService Fallback)
      else {
        const config = MARKETPLACE_CONFIGS[key];
        if (!config) return null;

        const searchUrl = config.searchUrl(searchTerms);
        console.log(`[Hunter] Buscando vía ScraperService en ${config.name}: ${searchUrl}`);

        try {
          // saveLog = false para no duplicar un registro 'simple' por cada tienda consultada dentro de un pipeline
          // limit: 3 para extraer únicamente el top 2-3 de resultados por comercio
          const scrapeRes = await ScraperService.scrapeUrl(searchUrl, false, 'search', null, null, 'simple', { limit: limitPerMarket });
          if (scrapeRes && scrapeRes.success && Array.isArray(scrapeRes.data?.results) && scrapeRes.data.results.length > 0) {
            candidates = scrapeRes.data.results.slice(0, limitPerMarket).map((res, idx) => {
              const price = toSafeNumber(res.currentPrice || res.price, 0);
              const origPrice = toSafeNumber(res.originalPrice || res.price, price);
              const discount = toSafeNumber(res.discount, (origPrice > price && origPrice > 0 ? Math.round(((origPrice - price) / origPrice) * 100) : 0));
              const pName = res.title || res.name || query;

              return {
                marketplace: config.name,
                marketplaceName: config.name,
                store: config.name,
                domainId: config.domainId,
                name: pName,
                productName: pName,
                title: pName,
                currentPrice: price,
                originalPrice: origPrice,
                discount,
                url: res.url || res.productUrl || searchUrl,
                image: res.image || res.imageUrl || null,
                position: idx + 1
              };
            });
          }
        } catch (err) {
          console.warn(`[Hunter] Error buscando en ${config.name}:`, err.message);
        }
      }

      if (candidates.length === 0) return null;

      // En modo discovery devolvemos todos los resultados con precio válido de la tienda
      // para que Gemini identifique todas las variantes realmente disponibles en Colombia
      if (isDiscoveryMode) {
        const validItems = candidates
          .filter(c => Number(c.currentPrice) > 0)
          .map(c => ({
            ...c,
            success: true,
            storeKey: key,
            scrapedTitle: c.name
          }));
        return validItems.length > 0 ? validItems : null;
      }

      // Evaluar cada candidato con el motor de scoring lógico de homología
      let bestCandidate = null;
      let highestScore = -1;

      for (const cand of candidates) {
        const homology = calculateHomologyScore(baseProductInfo, cand);
        cand.homologyScore = homology.score;
        cand.isMatch = homology.isMatch;
        cand.homologyReasons = homology.reasons;

        if (homology.isMatch && homology.score > highestScore) {
          highestScore = homology.score;
          bestCandidate = cand;
        }
      }

      // Si ningún candidato superó el umbral de homología, no registrar coincidencia espuria
      if (!bestCandidate) {
        console.log(`[Hunter] ⚠️ No se encontró producto homólogo válido en ${key} (Candidatos evaluados: ${candidates.length})`);
        return null;
      }

      console.log(`[Hunter] ✅ Homólogo encontrado en ${key}: "${bestCandidate.name}" con score ${bestCandidate.homologyScore}%`);
      bestCandidate.success = true;
      bestCandidate.storeKey = key;
      bestCandidate.scrapedTitle = bestCandidate.name;
      return bestCandidate;
    });

    const settled = await Promise.all(promises);
    const flatSettled = isDiscoveryMode
      ? settled.filter(Boolean).flat()
      : settled.filter(Boolean);
    const marketplacesFound = flatSettled;

    // Resumen compacto de descubrimiento para inyectar en prompts de Gemini (hunter_first)
    const discoveryItems = flatSettled.map(m => ({
      marketplace: m.marketplace || m.store,
      title: m.name || m.title,
      brand: m.brand || '',
      currentPrice: m.currentPrice,
      originalPrice: m.originalPrice,
      discount: m.discount || 0,
      url: m.url,
      image: m.image || null
    }));

    const discoverySummary = discoveryItems.length > 0
      ? discoveryItems.map((it, idx) =>
          `${idx + 1}. [${it.marketplace}] ${it.title} | Precio: $${Number(it.currentPrice || 0).toLocaleString('es-CO')} COP | URL: ${it.url}`
        ).join('\n')
      : 'No se encontraron ofertas activas en los marketplaces consultados de Colombia.';

    // Clasificación Determinística / Heurística (100% libre de IA para máximo rendimiento y costo $0)
    const normalizedText = `${query} ${marketplacesFound.map(m => m.name).join(' ')}`
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '');

    const ELECTRO_KEYWORDS = [
      'televisor', 'televisores', 'tv', 'smart tv', 'nevera', 'neveras', 'refrigerador',
      'lavadora', 'lavadoras', 'secadora', 'microondas', 'freidora', 'aire acondicionado',
      'aspiradora', 'licuadora', 'cafetera', 'estufa', 'horno'
    ];

    const TECH_KEYWORDS = [
      'celular', 'celulares', 'smartphone', 'telefono', 'iphone', 'samsung', 'xiaomi',
      'motorola', 'huawei', 'computador', 'computadores', 'laptop', 'portatil', 'portátil',
      'macbook', 'lenovo', 'asus', 'dell', 'hp', 'tablet', 'tablets', 'ipad', 'audifonos', 'audífonos',
      'airpods', 'auriculares', 'smartwatch', 'reloj inteligente', 'consola', 'playstation',
      'ps5', 'xbox', 'nintendo', 'switch', 'monitor', 'teclado', 'mouse', 'gamer',
      'microfono', 'micrófono', 'mic', 'parlante', 'altavoz', 'camara', 'cámara', 'drone', 'dji'
    ];

    const isElectro = ELECTRO_KEYWORDS.some(kw => normalizedText.includes(kw));
    const isTech = TECH_KEYWORDS.some(kw => normalizedText.includes(kw));
    const isTechOrElectro = isElectro || isTech;

    let category = 'Otros';
    if (isElectro) {
      category = 'Electrodomésticos';
    } else if (isTech) {
      category = 'Tecnología';
    }

    // Extracción de nombre representativo desde los comercios o la consulta
    const topMarketName = marketplacesFound.length > 0 ? marketplacesFound[0].name : query;

    const classification = {
      isTechOrElectro,
      category,
      name: topMarketName || query,
      brand: 'Genérica',
      giftRecommendation: null
    };

    const outputResult = {
      success: true, // El nodo Hunter se ejecutó exitosamente
      foundCount: marketplacesFound.length,
      query,
      name: classification.name || query,
      brand: classification.brand || 'Genérica',
      category: classification.category || 'Tecnología',
      isTechOrElectro: Boolean(classification.isTechOrElectro),
      giftRecommendation: null,
      marketplacesFound,
      totalMarketsFound: marketplacesFound.length,
      discoveryItems,
      discoverySummary
    };

    return outputResult;
    };

    if (!hunterCacheKey) {
      const outputResult = await executeHunterWork();
      state.output = outputResult;
      return outputResult;
    }

    const workPromise = executeHunterWork();
    hunterResultInFlight.set(hunterCacheKey, workPromise);
    try {
      const outputResult = await workPromise;
      setBoundedCache(hunterResultCache, hunterCacheKey, { data: outputResult });
      state.output = outputResult;
      return outputResult;
    } finally {
      hunterResultInFlight.delete(hunterCacheKey);
    }
  }

  /**
   * Manejador de HUNTER_VERIFY_VARIANTS (Estrategia gemini_first)
   * Recibe la familia y variantes propuestas por Gemini y valida cada variante en Colombia
   * usando Hunter IA para filtrar variantes fantasma que no se venden en el país.
   */
  async handleHunterVerifyVariants(node, state) {
    const sourceNodeId = node.config?.sourceNodeId || 'gemini_cataloger';
    const catalogData = state.nodes?.[sourceNodeId] || state.output || {};
    const family = catalogData.family || null;
    const proposedProducts = Array.isArray(catalogData.products) ? catalogData.products : [];
    const targetMarkets = node.config?.marketplaces || state.input?.marketplaces || [
      'alkosto', 'exito', 'mercadolibre', 'falabella', 'ktronix', 'homecenter'
    ];

    console.log(`[HunterVerify] Validando ${proposedProducts.length} variantes propuestas por Gemini en Colombia...`);

    const verifiedProducts = [];
    const discardedProducts = [];

    // Procesar en lotes de 3 para mantener velocidad y evitar saturar scrapers
    const BATCH_SIZE = 3;
    for (let i = 0; i < proposedProducts.length; i += BATCH_SIZE) {
      const batch = proposedProducts.slice(i, i + BATCH_SIZE);
      const batchResults = await Promise.all(batch.map(async (prod) => {
        const subState = {
          input: {
            query: prod.name,
            name: prod.name,
            brand: prod.brand || family?.brand || '',
            category: prod.category || family?.category || '',
            model: prod.model || '',
            specs: prod.specs || {},
            variantSpecs: prod.variantSpecs || {},
            variantType: Array.isArray(prod.variantType) ? prod.variantType : [],
            marketplaces: targetMarkets
          },
          nodes: {}
        };

        try {
          const hunterRes = await this.handleHunterScraping(
            { id: `${node.id}_check`, type: 'HUNTER_SCRAPING', config: { marketplaces: targetMarkets, limitPerMarket: 3 } },
            subState
          );
          const offers = (hunterRes?.marketplacesFound || []).map(o => ({
            marketplace: o.marketplace || o.store,
            title: o.name || o.title,
            currentPrice: o.currentPrice,
            originalPrice: o.originalPrice,
            discount: o.discount || 0,
            url: o.url,
            image: o.image || null,
            homologyScore: o.homologyScore || 0
          }));

          const firstImg = offers.find(o => o.image)?.image || null;
          return {
            product: {
              ...prod,
              image: prod.image || firstImg || undefined,
              availableInColombia: offers.length > 0,
              verifiedOffersCount: offers.length,
              verifiedOffers: offers
            },
            hasOffers: offers.length > 0
          };
        } catch (err) {
          console.warn(`[HunterVerify] Error verificando variante "${prod.name}":`, err.message);
          return {
            product: {
              ...prod,
              availableInColombia: false,
              verifiedOffersCount: 0,
              verifiedOffers: []
            },
            hasOffers: false
          };
        }
      }));

      for (const r of batchResults) {
        if (r.hasOffers) {
          verifiedProducts.push(r.product);
        } else {
          discardedProducts.push(r.product);
        }
      }
    }

    const result = {
      success: true,
      strategy: 'gemini_first',
      family,
      products: verifiedProducts,
      discardedProducts,
      stats: {
        proposedCount: proposedProducts.length,
        verifiedCount: verifiedProducts.length,
        discardedCount: discardedProducts.length
      }
    };

    state.output = result;
    return result;
  }
}

module.exports = new PipelineService();
