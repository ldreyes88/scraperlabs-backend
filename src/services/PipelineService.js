// src/services/PipelineService.js
/**
 * Orquestador central de ejecución de pipelines.
 * Responsabilidades:
 * - Ciclo de vida del proceso (creación, ejecución síncrona/asíncrona, trazas en ProcessRepository)
 * - Hidratación de nodos referenciados desde NodeRepository
 * - Recorrido del grafo de nodos y manejo de transiciones, branches y errores
 *
 * La lógica específica de cada tipo de nodo vive en `src/services/pipeline/nodes/`
 * y el motor de e-commerce/Hunter vive aislado en `src/services/hunter/HunterService.js`.
 */
const PipelineRepository = require('../repositories/PipelineRepository');
const ProcessRepository = require('../repositories/ProcessRepository');
const ProcessDetailRepository = require('../repositories/ProcessDetailRepository');
const NodeRepository = require('../repositories/NodeRepository');
const { nowColombiaISO } = require('../utils/time');

const TemplateEngine = require('./pipeline/TemplateEngine');
const { getNodeHandler } = require('./pipeline/NodeRegistry');
const HunterService = require('./hunter/HunterService');
const {
  HUNTER_CACHE_TTL_MS,
  liveHunterProcessCache,
  liveHunterProcessInFlight,
  buildHunterCacheKey,
  getValidCache,
  setBoundedCache
} = require('./pipeline/PipelineCache');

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

    // Política de caché declarativa desde la definición del pipeline en DynamoDB
    const pipelineDef = await PipelineRepository.getById(pipelineId).catch(() => null);
    const cacheCfg = pipelineDef?.cache || null;
    const pipelineTtlDays = Math.min(
      30,
      Number(pipelineDef?.ttlDays || (pipelineId === 'live-search-hunter' ? 7 : 30))
    );
    const cacheTtlMs = Number(cacheCfg?.ttlMs || HUNTER_CACHE_TTL_MS);
    const shouldCacheProcess =
      Boolean(cacheCfg?.enabled) &&
      !inputData?.bypassCache &&
      !inputData?.forceRefresh &&
      cacheTtlMs > 0;

    if (shouldCacheProcess) {
      const cacheKey = `${pipelineId}:${buildHunterCacheKey(inputData, { clientId })}`;
      const cached = getValidCache(liveHunterProcessCache, cacheKey);
      if (cached?.processId) {
        console.log(`[PipelineService] ⚡ Cache HIT para ${pipelineId} ("${inputData?.query || inputData?.name || ''}") -> processId: ${cached.processId}`);
        return cached.processId;
      }

      const existingInFlight = liveHunterProcessInFlight.get(cacheKey);
      if (existingInFlight) {
        console.log(`[PipelineService] ⏳ Dedup in-flight para ${pipelineId} ("${inputData?.query || inputData?.name || ''}")`);
        return existingInFlight;
      }

      const ddbCachedProcessId = await ProcessRepository.findRecentPipelineCacheHit(
        pipelineId,
        cacheKey,
        cacheTtlMs,
        { allowRunning: !isSync }
      );
      if (ddbCachedProcessId) {
        console.log(`[PipelineService] ⚡ Cache HIT DynamoDB (cross-Lambda) para ${pipelineId} ("${inputData?.query || inputData?.name || ''}") -> processId: ${ddbCachedProcessId}`);
        setBoundedCache(liveHunterProcessCache, cacheKey, { processId: ddbCachedProcessId }, cacheTtlMs);
        return ddbCachedProcessId;
      }

      const runPromise = (async () => {
        const processId = await this._startUncached(pipelineId, inputData, {
          isSync,
          trigger,
          userId,
          userEmail,
          clientId,
          cacheKey,
          ttlDays: pipelineTtlDays
        });
        setBoundedCache(liveHunterProcessCache, cacheKey, { processId }, cacheTtlMs);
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
      clientId,
      ttlDays: pipelineTtlDays
    });
  }

  async _startUncached(pipelineId, inputData = {}, options = {}) {
    const {
      isSync = false,
      trigger = 'manual',
      userId = null,
      userEmail = null,
      clientId = null,
      cacheKey = null,
      ttlDays = null
    } = options;

    const processRecord = await ProcessRepository.create({
      processType: 'pipeline',
      pipelineId,
      clientId: clientId || null,
      userId: userId || null,
      userEmail: userEmail || null,
      status: 'pending',
      input: inputData,
      trigger,
      steps: [],
      ...(cacheKey ? { cacheKey } : {}),
      ...(ttlDays ? { ttlDays } : {})
    });

    const processId = processRecord.processId;

    const execution = this.execute(pipelineId, inputData, processId, {
      userId,
      userEmail,
      clientId,
      trigger
    });

    if (isSync) {
      await execution;
    } else {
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

    const ttlDays = Math.min(30, Number(pipeline.ttlDays || (pipelineId === 'live-search-hunter' ? 7 : 30)));
    let detailSuccessCount = 0;
    let detailFailedCount = 0;

    console.log(`Iniciando ejecución de pipeline: ${pipelineId}${processId ? ` (Process: ${processId})` : ''}`);

    if (processId) {
      await ProcessRepository.updateStatus(processId, 'running');
    }

    const buildPersistedStep = (step, subDetails = null) => {
      if (step.type === 'HUNTER_SCRAPING' || step.type === 'LIVE_HUNTER_SEARCH') {
        const out = step.output || {};
        return {
          nodeId: step.nodeId,
          type: step.type,
          success: step.success,
          duration: step.duration,
          ...(step.error ? { error: step.error } : {}),
          output: {
            success: out.success !== false,
            query: out.query || state.input?.query || state.input?.name || '',
            foundCount: out.foundCount || 0,
            totalMarketsFound: out.totalMarketsFound || 0,
            fromCache: Boolean(out.fromCache),
            ...(Array.isArray(subDetails)
              ? {
                  storesQueried: subDetails.length,
                  storesSucceeded: subDetails.filter(d => d.success).length,
                  storesFailed: subDetails.filter(d => !d.success).length
                }
              : {})
          }
        };
      }
      return step;
    };

    const persistedSteps = [];
    let currentNodeId = pipeline.startNodeId || (pipeline.nodes && pipeline.nodes[0]?.id);

    while (currentNodeId) {
      const rawNode = pipeline.nodes.find(n => n.id === currentNodeId);
      if (!rawNode) {
        console.warn(`Nodo ${currentNodeId} no encontrado en el pipeline`);
        break;
      }

      const node = await this.resolveNodeDefinition(rawNode);
      console.log(`Ejecutando nodo: ${node.id} (${node.type})${node.nodeRef ? ` [ref: ${node.nodeRef}]` : ''}`);

      const startTime = Date.now();
      try {
        const nodeResult = await this.executeNode(node, state, pipeline);
        const duration = Date.now() - startTime;

        state.nodes[node.id] = nodeResult;

        const isSuccess = Array.isArray(nodeResult)
          ? nodeResult.some(r => r.success !== false && r.data?.success !== false)
          : nodeResult?.success !== false && nodeResult?.data?.success !== false;

        const stepEntry = {
          nodeId: node.id,
          type: node.type,
          success: isSuccess,
          output: nodeResult,
          duration
        };
        state.results.push(stepEntry);

        const subDetails = state._lastNodeDetails?.[node.id];
        persistedSteps.push(buildPersistedStep(stepEntry, subDetails));

        if (Array.isArray(subDetails) && subDetails.length > 0) {
          const storeOk = subDetails.filter(d => d.success).length;
          const storeFail = subDetails.length - storeOk;
          detailSuccessCount += storeOk;
          detailFailedCount += storeFail;

          if (processId) {
            const batchDetails = subDetails.map(sd => ({
              processId,
              nodeId: node.id,
              nodeType: node.type,
              detailType: 'marketplace_search',
              domainId: sd.domainId,
              url: sd.url || undefined,
              scraperProvider: sd.connector,
              scrapeType: 'search',
              success: sd.success,
              responseTime: sd.responseTime,
              ...(sd.error ? { error: sd.error } : {}),
              data: {
                storeKey: sd.storeKey,
                marketplace: sd.marketplace,
                connector: sd.connector,
                query: sd.query,
                candidatesCount: sd.candidatesCount,
                matchedCount: sd.matchedCount,
                minPrice: sd.minPrice,
                topTitle: sd.topTitle,
                fromCache: Boolean(sd.fromCache)
              },
              ttlDays
            }));
            await ProcessDetailRepository.createBatch(batchDetails)
              .catch(e => console.error(`Error guardando detalles por tienda del nodo ${node.id}:`, e));
          }
        } else {
          if (isSuccess) detailSuccessCount += 1;
          else detailFailedCount += 1;

          if (processId) {
            await ProcessDetailRepository.create({
              processId,
              nodeId: node.id,
              nodeType: node.type,
              success: isSuccess,
              data: nodeResult,
              responseTime: duration,
              ttlDays
            }).catch(e => console.error(`Error guardando detalle del nodo ${node.id}:`, e));
          }
        }

        if (!isSuccess) {
          throw new Error(nodeResult.error ? JSON.stringify(nodeResult.error) : `El nodo ${node.id} no devolvió resultados satisfactorios`);
        }

        if (nodeResult && nodeResult.action === 'STOP') {
          console.log(`[Pipeline] Deteniendo ejecución por solicitud del nodo ${node.id}: ${nodeResult.message || 'Sin detalles'}`);
          currentNodeId = null;
          state.stopped = true;
        } else if (nodeResult && nodeResult.nextNode !== undefined) {
          console.log(`[Pipeline] Transición dinámica desde nodo ${node.id} hacia -> ${nodeResult.nextNode || 'FIN'}`);
          currentNodeId = nodeResult.nextNode;
        } else if (node.branches && Array.isArray(node.branches)) {
          const branchedNext = TemplateEngine.evaluateBranches(node.branches, state);
          currentNodeId = branchedNext !== undefined ? branchedNext : node.next;
        } else {
          currentNodeId = node.next;
        }
      } catch (error) {
        const duration = Date.now() - startTime;
        console.error(`[Pipeline Error] pipeline: ${pipelineId} | process: ${processId} | node: ${node.id} (${node.type}) - Details:`, error.message);

        if (!state.results.find(r => r.nodeId === node.id && r.success === false)) {
          const errStep = {
            nodeId: node.id,
            type: node.type,
            success: false,
            error: error.message,
            duration
          };
          state.results.push(errStep);
          persistedSteps.push(errStep);
          detailFailedCount += 1;

          if (processId) {
            await ProcessDetailRepository.create({
              processId,
              nodeId: node.id,
              nodeType: node.type,
              success: false,
              error: error.message,
              responseTime: duration,
              ttlDays
            }).catch(e => console.error(`Error guardando detalle de error en nodo ${node.id}:`, e));
          }
        }

        currentNodeId = node.onError || null;
      }

      if (processId) {
        await ProcessRepository.updateSteps(processId, persistedSteps);
      }

      if (!currentNodeId) break;
    }

    state.endTime = nowColombiaISO();

    if (processId) {
      const hasFailedStep = state.results.some(r => !r.success);
      let finalStatus = 'completed';
      if (hasFailedStep) {
        finalStatus = 'failed';
      } else if (state.stopped) {
        finalStatus = 'stopped';
      }

      const finalOutput = state.output ||
        state.results.find(r => r.type === 'HUNTER_SCRAPING' || r.type === 'LIVE_HUNTER_SEARCH')?.output ||
        null;

      await ProcessRepository.updateStatus(processId, finalStatus, finalOutput, {
        successCount: detailSuccessCount,
        failedCount: detailFailedCount,
        totalUrls: detailSuccessCount + detailFailedCount,
        endTime: state.endTime
      });
    }

    return state;
  }

  /**
   * Ejecutar un nodo específico delegando al NodeRegistry
   */
  async executeNode(node, state, pipeline) {
    const handler = getNodeHandler(node.type);
    if (!handler) {
      throw new Error(`Tipo de nodo no soportado: ${node.type}`);
    }
    return await handler(node, state, pipeline);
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

  // Delegaciones de compatibilidad para consumidores externos
  resolveTemplate(template, state) {
    return TemplateEngine.resolveTemplate(template, state);
  }

  evaluateConditionRule(config, state) {
    return TemplateEngine.evaluateConditionRule(config, state);
  }

  evaluateExpression(expression, state) {
    return TemplateEngine.evaluateExpression(expression, state);
  }

  compareValues(left, operator, right) {
    return TemplateEngine.compareValues(left, operator, right);
  }

  evaluateBranches(branches, state) {
    return TemplateEngine.evaluateBranches(branches, state);
  }

  async handleHunterScraping(node, state) {
    return HunterService.runHunterSearch(node, state);
  }

  async handleHunterVerifyVariants(node, state) {
    return HunterService.verifyVariants(node, state);
  }
}

module.exports = new PipelineService();
