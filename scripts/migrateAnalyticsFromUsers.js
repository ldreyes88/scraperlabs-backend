require('dotenv').config();
const { DynamoDBClient } = require('@aws-sdk/client-dynamodb');
const {
  DynamoDBDocumentClient,
  ScanCommand,
  BatchWriteCommand
} = require('@aws-sdk/lib-dynamodb');

const REGION = process.env.AWS_REGION || 'us-east-1';
const USERS_TABLE = process.env.USERS_TABLE_NAME || 'ScraperLab-Users';
const ANALYTICS_TABLE = process.env.ANALYTICS_TABLE_NAME || 'ScraperLab-Analytics';
const DRY_RUN = process.argv.includes('--dry-run');

const client = new DynamoDBClient({
  region: REGION,
  ...(process.env.STAGE === 'dev' && {
    endpoint: 'http://localhost:8000'
  })
});

const ddb = DynamoDBDocumentClient.from(client, {
  marshallOptions: {
    removeUndefinedValues: true,
    convertEmptyValues: false
  }
});

function isAnalyticsItem(item) {
  const uid = String(item?.userId || '');
  return (
    uid.startsWith('AGG#') ||
    uid.startsWith('DIM#') ||
    uid.startsWith('DEDUP#')
  );
}

function transformToAnalyticsItem(item) {
  const uid = String(item.userId);
  const next = { ...item };
  delete next.userId;
  delete next.email; // Limpiar atributo legacy de Oferty-Users
  next.pk = uid;

  // Inferir siteId si faltara
  if (!next.siteId) {
    const m = uid.match(/^(?:AGG|DIM)#([^#]+)#/);
    if (m && m[1] !== 'DAY' && m[1] !== 'MONTH') {
      next.siteId = m[1].toLowerCase();
    } else {
      next.siteId = 'oferty';
    }
  }

  if (uid.startsWith('DEDUP#')) {
    // Mantener SiteDayIndex sparse excluyendo registros DEDUP#
    delete next.aggDay;
  } else {
    // Asegurar aggDay en registros diarios (AGG#...#DAY#YYYY-MM-DD y DIM#...#DAY#YYYY-MM-DD...)
    const dayMatch = uid.match(/#DAY#(\d{4}-\d{2}-\d{2})/);
    if (dayMatch) {
      next.aggDay = next.aggDay || dayMatch[1];
    } else {
      // Mensuales y LIFETIME no deben llevar aggDay en SiteDayIndex
      delete next.aggDay;
    }
  }

  return next;
}

async function batchWriteWithRetry(tableName, requests) {
  const CHUNK_SIZE = 25;
  let processed = 0;

  for (let i = 0; i < requests.length; i += CHUNK_SIZE) {
    let pending = requests.slice(i, i + CHUNK_SIZE);
    let attempts = 0;

    while (pending.length > 0) {
      attempts++;
      const res = await ddb.send(
        new BatchWriteCommand({
          RequestItems: {
            [tableName]: pending
          }
        })
      );
      const unprocessed = res.UnprocessedItems?.[tableName] || [];
      processed += pending.length - unprocessed.length;
      pending = unprocessed;

      if (pending.length > 0) {
        if (attempts > 6) {
          throw new Error(`Demasiados reintentos en BatchWrite para ${tableName} (${pending.length} pendientes)`);
        }
        await new Promise((r) => setTimeout(r, 150 * attempts));
      }
    }
  }

  return processed;
}

async function run() {
  console.log(`🚀 Migrando analítica: ${USERS_TABLE} -> ${ANALYTICS_TABLE}${DRY_RUN ? ' (DRY RUN)' : ''}`);

  const analyticsItems = [];
  const realUsers = [];
  let lastKey;

  do {
    const res = await ddb.send(
      new ScanCommand({
        TableName: USERS_TABLE,
        ExclusiveStartKey: lastKey
      })
    );

    for (const item of res.Items || []) {
      if (isAnalyticsItem(item)) {
        analyticsItems.push(item);
      } else {
        realUsers.push(item);
      }
    }

    lastKey = res.LastEvaluatedKey;
  } while (lastKey);

  const byPrefix = {
    AGG: 0,
    DIM: 0,
    DEDUP: 0
  };
  for (const item of analyticsItems) {
    if (item.userId.startsWith('AGG#')) byPrefix.AGG++;
    else if (item.userId.startsWith('DIM#')) byPrefix.DIM++;
    else if (item.userId.startsWith('DEDUP#')) byPrefix.DEDUP++;
  }

  console.log(`📊 Escaneo completado de '${USERS_TABLE}':`);
  console.log(`   - Usuarios reales (intactos): ${realUsers.length}`);
  console.log(`   - Registros de analítica a migrar y limpiar: ${analyticsItems.length}`);
  console.log(`     • AGG#: ${byPrefix.AGG}`);
  console.log(`     • DIM#: ${byPrefix.DIM}`);
  console.log(`     • DEDUP#: ${byPrefix.DEDUP}`);

  if (analyticsItems.length === 0) {
    console.log('✅ No hay registros de analítica pendientes en ScraperLab-Users.');
    return;
  }

  if (DRY_RUN) {
    console.log('🧪 DRY RUN finalizado. No se modificó ningún dato.');
    return;
  }

  // 1) Copiar a ScraperLab-Analytics (evitar duplicados de pk en el mismo batch)
  const uniqueByPk = new Map();
  for (const item of analyticsItems) {
    const transformed = transformToAnalyticsItem(item);
    uniqueByPk.set(transformed.pk, transformed);
  }

  const putRequests = Array.from(uniqueByPk.values()).map((Item) => ({
    PutRequest: { Item }
  }));

  console.log(`📤 Escribiendo ${putRequests.length} ítems en '${ANALYTICS_TABLE}'...`);
  const written = await batchWriteWithRetry(ANALYTICS_TABLE, putRequests);
  console.log(`✅ Escritos en '${ANALYTICS_TABLE}': ${written}`);

  // 2) Eliminar de ScraperLab-Users
  const deleteRequests = analyticsItems.map((item) => ({
    DeleteRequest: { Key: { userId: item.userId } }
  }));

  console.log(`🧹 Eliminando ${deleteRequests.length} ítems de analítica de '${USERS_TABLE}'...`);
  const deleted = await batchWriteWithRetry(USERS_TABLE, deleteRequests);
  console.log(`✅ Eliminados de '${USERS_TABLE}': ${deleted}`);
  console.log(`🎉 Migración y limpieza completadas. Usuarios reales conservados: ${realUsers.length}`);
}

run().catch((err) => {
  console.error('❌ Error en migración de analítica:', err);
  process.exit(1);
});
