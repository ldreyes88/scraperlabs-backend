// scripts/syncDeclarativePipelines.js
/**
 * Sincroniza la configuración declarativa (cache, homology) en los pipelines de Hunter
 * en DynamoDB sin sobrescribir prompts, nodos ni conexiones existentes.
 *
 * Uso: node -r dotenv/config scripts/syncDeclarativePipelines.js
 */
const PipelineRepository = require('../src/repositories/PipelineRepository');

(async () => {
  const updates = [
    {
      pipelineId: 'live-search-hunter',
      cache: { enabled: true, ttlMs: 15 * 60 * 1000 },
      nodeConfigDefaults: {
        hunter_node: {
          homology: { threshold: 65, openSearchThreshold: 50 },
          cache: { enabled: true, ttlMs: 15 * 60 * 1000 }
        }
      }
    },
    {
      pipelineId: 'product-hunter',
      cache: { enabled: false },
      nodeConfigDefaults: {
        hunter_scrape: {
          homology: { threshold: 65, openSearchThreshold: 50 },
          cache: { enabled: true, ttlMs: 15 * 60 * 1000 }
        }
      }
    },
    {
      pipelineId: 'catalog-hunter-first',
      cache: { enabled: false },
      nodeConfigDefaults: {
        hunter_discovery: {
          mode: 'discovery',
          limitPerMarket: 6,
          cache: { enabled: true, ttlMs: 15 * 60 * 1000 }
        }
      }
    },
    {
      pipelineId: 'catalog-gemini-first',
      cache: { enabled: false },
      nodeConfigDefaults: {
        hunter_verify_variants: {
          batchSize: 3,
          homology: { threshold: 65, openSearchThreshold: 50 }
        }
      }
    }
  ];

  for (const spec of updates) {
    const existing = await PipelineRepository.getById(spec.pipelineId);
    if (!existing) {
      console.warn(`⚠️ Pipeline ${spec.pipelineId} no encontrado — omitido.`);
      continue;
    }

    const updatedNodes = (existing.nodes || []).map(node => {
      const defaults = spec.nodeConfigDefaults?.[node.id];
      if (!defaults) return node;
      return {
        ...node,
        config: {
          ...defaults,
          ...(node.config || {})
        }
      };
    });

    await PipelineRepository.update(spec.pipelineId, {
      cache: existing.cache || spec.cache,
      nodes: updatedNodes
    });

    console.log(`✅ Pipeline ${spec.pipelineId} actualizado con configuración declarativa.`);
  }

  console.log('\n🎉 Sincronización declarativa de pipelines completada.');
})();
