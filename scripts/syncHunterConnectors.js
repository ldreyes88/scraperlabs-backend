// scripts/syncHunterConnectors.js
/**
 * Script idempotente para poblar hunterKey, hunterName, searchUrlTemplate y hunterConnector
 * en los registros de dominios existentes en DynamoDB (DomainRepository),
 * preservando intacta toda su configuración previa de scraping y providers.
 *
 * Uso: node -r dotenv/config scripts/syncHunterConnectors.js
 */
const DomainRepository = require('../src/repositories/DomainRepository');
const { FALLBACK_CONFIGS } = require('../src/services/hunter/MarketplaceConfigResolver');

(async () => {
  const entries = Object.values(FALLBACK_CONFIGS);
  let updated = 0;
  let skipped = 0;

  for (const cfg of entries) {
    const existing = await DomainRepository.getByDomain(cfg.domainId);
    if (!existing) {
      console.warn(`⚠️ Dominio ${cfg.domainId} no existe en DynamoDB — omitido.`);
      skipped++;
      continue;
    }

    const merged = {
      ...existing,
      hunterKey: cfg.hunterKey,
      hunterName: cfg.hunterName,
      searchUrlTemplate: existing.searchUrlTemplate || cfg.searchUrlTemplate,
      hunterConnector: cfg.hunterConnector
    };

    await DomainRepository.upsert(cfg.domainId, merged);
    console.log(`✅ Actualizado ${cfg.domainId} -> connector: ${cfg.hunterConnector.type} (key: ${cfg.hunterKey})`);
    updated++;
  }

  console.log(`\n🎉 Sincronización completada: ${updated} dominios actualizados, ${skipped} omitidos.`);
})();
