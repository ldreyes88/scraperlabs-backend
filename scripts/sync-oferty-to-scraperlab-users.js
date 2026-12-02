const { dynamoDB, TABLES } = require('../src/config/database');
const { ScanCommand, BatchWriteCommand } = require('@aws-sdk/lib-dynamodb');

const SOURCE_TABLE = TABLES.OFERTY_USERS || 'Oferty-Users';
const TARGET_TABLE = TABLES.USERS || 'ScraperLab-Users';
const SITE_ID = 'oferty';

const NUMERIC_TOTALS_FIELDS = [
  'pageViews',
  'productViews',
  'outboundClicks',
  'searches',
  'liveSearches',
  'liveSearchCompleted',
  'giftSearches',
  'totalLatencyMs',
  'outboundGMV',
  'giftAdvisorStarts',
  'giftBudgetCount',
  'totalGiftBudget',
  'giftRecommendationClicks',
  'uniqueVisitors',
  'uniqueIPs'
];

function ttl180DaysFromDay(dayStr) {
  const baseTs = Date.parse(`${dayStr}T23:59:59Z`);
  return Math.floor(baseTs / 1000) + 180 * 24 * 60 * 60;
}

async function batchWrite(tableName, requests) {
  let processed = 0;
  for (let i = 0; i < requests.length; i += 25) {
    let batch = requests.slice(i, i + 25);
    let attempts = 0;
    while (batch.length > 0 && attempts < 6) {
      const res = await dynamoDB.send(
        new BatchWriteCommand({
          RequestItems: { [tableName]: batch }
        })
      );
      const unprocessed = res.UnprocessedItems?.[tableName] || [];
      processed += batch.length - unprocessed.length;
      batch = unprocessed;
      if (batch.length > 0) {
        attempts++;
        await new Promise(r => setTimeout(r, 200 * attempts));
      }
    }
    if (batch.length > 0) {
      console.warn(`Quedaron ${batch.length} items sin procesar.`);
    }
  }
  return processed;
}

async function syncOfertyToScraperLab() {
  console.log(`1) Leyendo analítica normalizada desde ${SOURCE_TABLE} (solo lectura)...`);
  const sourceItems = [];
  let lastKey;
  do {
    const res = await dynamoDB.send(
      new ScanCommand({
        TableName: SOURCE_TABLE,
        FilterExpression: 'begins_with(email, :p)',
        ExpressionAttributeValues: { ':p': 'AGG#' },
        ExclusiveStartKey: lastKey
      })
    );
    sourceItems.push(...(res.Items || []));
    lastKey = res.LastEvaluatedKey;
  } while (lastKey);

  console.log(`   Encontrados ${sourceItems.length} registros AGG# en ${SOURCE_TABLE}.`);

  const targetMap = new Map();
  const lifetime = {
    userId: `AGG#${SITE_ID}#LIFETIME`,
    siteId: SITE_ID,
    aggKey: 'LIFETIME',
    updatedAt: new Date().toISOString()
  };
  for (const f of NUMERIC_TOTALS_FIELDS) lifetime[f] = 0;

  let dailyCount = 0;
  let monthCount = 0;

  for (const item of sourceItems) {
    const email = String(item.email || '');

    if (email.startsWith('AGG#MONTH#')) {
      const monthStr = item.aggMonth || email.slice(10);
      const userId = `AGG#${SITE_ID}#MONTH#${monthStr}`;
      const cleanMonth = {
        ...item,
        userId,
        siteId: SITE_ID,
        aggMonth: monthStr,
        aggKey: 'TOTALS_MONTH'
      };
      delete cleanMonth.ttl; // Permanente sin TTL
      targetMap.set(userId, cleanMonth);
      monthCount++;

      for (const f of NUMERIC_TOTALS_FIELDS) {
        lifetime[f] += Number(item[f] || 0);
      }
    } else if (email.startsWith('AGG#DAY#')) {
      const match = email.match(/^AGG#DAY#(\d{4}-\d{2}-\d{2})(.*)$/);
      if (!match) continue;
      const dayStr = match[1];
      const suffix = match[2]; // '' o '#PAGE#...' etc.
      const userId = suffix
        ? `DIM#${SITE_ID}#DAY#${dayStr}${suffix}`
        : `AGG#${SITE_ID}#DAY#${dayStr}`;

      const cleanDaily = {
        ...item,
        userId,
        siteId: SITE_ID,
        aggDay: dayStr,
        aggKey: item.aggKey || (suffix ? suffix.slice(1) : 'TOTALS'),
        ttl: ttl180DaysFromDay(dayStr)
      };
      targetMap.set(userId, cleanDaily);
      dailyCount++;
    }
  }

  // Agregar LIFETIME permanente sin TTL
  targetMap.set(lifetime.userId, lifetime);

  console.log(`2) Preparados para ${TARGET_TABLE}: ${dailyCount} diarios, ${monthCount} mensuales + 1 LIFETIME = ${targetMap.size} items.`);

  // 3) Detectar claves obsoletas/sucias de siteId='oferty' en ScraperLab-Users (ej: ORIGIN#direct, REF#oferty.com.co)
  console.log(`3) Revisando claves obsoletas de siteId='${SITE_ID}' en ${TARGET_TABLE}...`);
  const existingOfertyIds = [];
  lastKey = undefined;
  do {
    const res = await dynamoDB.send(
      new ScanCommand({
        TableName: TARGET_TABLE,
        FilterExpression: 'siteId = :sid',
        ExpressionAttributeValues: { ':sid': SITE_ID },
        ProjectionExpression: 'userId',
        ExclusiveStartKey: lastKey
      })
    );
    for (const it of res.Items || []) {
      const uid = String(it.userId || '');
      if (uid.startsWith(`AGG#${SITE_ID}#`) || uid.startsWith(`DIM#${SITE_ID}#`)) {
        existingOfertyIds.push(uid);
      }
    }
    lastKey = res.LastEvaluatedKey;
  } while (lastKey);

  const staleIds = existingOfertyIds.filter(uid => !targetMap.has(uid));
  console.log(`   Existentes en ${TARGET_TABLE}: ${existingOfertyIds.length} | Obsoletos/duplicados a limpiar: ${staleIds.length}`);

  if (staleIds.length > 0) {
    const deleted = await batchWrite(
      TARGET_TABLE,
      staleIds.map(userId => ({ DeleteRequest: { Key: { userId } } }))
    );
    console.log(`   Limpiados en ${TARGET_TABLE}: ${deleted}/${staleIds.length}`);
  }

  // 4) Escribir todos los items normalizados en ScraperLab-Users
  const itemsToWrite = Array.from(targetMap.values());
  console.log(`4) Escribiendo ${itemsToWrite.length} items en ${TARGET_TABLE}...`);
  const written = await batchWrite(
    TARGET_TABLE,
    itemsToWrite.map(Item => ({ PutRequest: { Item } }))
  );

  console.log('\n==============================================================');
  console.log(`✅ SINCRONIZACIÓN A ${TARGET_TABLE} COMPLETADA (${written}/${itemsToWrite.length} items).`);
  console.log('Lifetime consolidado (2025-10 a 2026-11):', {
    pageViews: lifetime.pageViews,
    productViews: lifetime.productViews,
    searches: lifetime.searches,
    outboundClicks: lifetime.outboundClicks,
    outboundGMV: lifetime.outboundGMV
  });
  console.log('ℹ️  Oferty-Users NO fue modificado ni limpiado (pendiente paso 4).');
  console.log('==============================================================');
}

syncOfertyToScraperLab()
  .then(() => process.exit(0))
  .catch(err => {
    console.error('Error fatal en sincronización:', err);
    process.exit(1);
  });
