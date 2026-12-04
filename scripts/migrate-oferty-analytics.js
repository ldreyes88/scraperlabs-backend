const { DynamoDBClient } = require('@aws-sdk/client-dynamodb');
const {
  DynamoDBDocumentClient,
  ScanCommand,
  BatchWriteCommand,
  PutCommand
} = require('@aws-sdk/lib-dynamodb');

const client = new DynamoDBClient({ region: 'us-east-1' });
const ddb = DynamoDBDocumentClient.from(client, {
  marshallOptions: { removeUndefinedValues: true }
});

const SOURCE_TABLE = 'Oferty-Users';
const TARGET_TABLE = process.env.ANALYTICS_TABLE_NAME || 'ScraperLab-Analytics';
const CUTOFF_DATE = '2026-05-29'; // 6 meses atrás desde hoy (2026-11-29)

async function runMigration() {
  console.log(`🚀 Iniciando migración de ${SOURCE_TABLE} -> ${TARGET_TABLE}...`);
  console.log(`📅 Ventana filtrable detallada: desde ${CUTOFF_DATE} (últimos 6 meses).`);
  console.log(`📦 Datos anteriores a ${CUTOFF_DATE} se consolidarán en AGG#oferty#LIFETIME.`);

  // 1. Escanear todos los registros analíticos de Oferty
  let sourceItems = [];
  let lastEvaluatedKey;

  do {
    const res = await ddb.send(
      new ScanCommand({
        TableName: SOURCE_TABLE,
        FilterExpression: 'begins_with(email, :p)',
        ExpressionAttributeValues: { ':p': 'AGG#' },
        ExclusiveStartKey: lastEvaluatedKey
      })
    );
    sourceItems.push(...(res.Items || []));
    lastEvaluatedKey = res.LastEvaluatedKey;
  } while (lastEvaluatedKey);

  console.log(`✅ Registros analíticos encontrados en Oferty: ${sourceItems.length}`);

  // 2. Acumuladores para el Lifetime (LTV histórico completo)
  const lifetime = {
    pk: 'AGG#oferty#LIFETIME',
    siteId: 'oferty',
    aggKey: 'LIFETIME',
    pageViews: 0,
    searches: 0,
    productViews: 0,
    outboundClicks: 0,
    outboundGMV: 0,
    uniqueVisitors: 0,
    uniqueIPs: 0,
    liveSearches: 0,
    liveSearchCompleted: 0,
    giftAdvisorStarts: 0,
    totalLatencyMs: 0,
    updatedAt: new Date().toISOString()
  };

  const detailedItemsToMigrate = [];

  // Meses anteriores a 6 meses (antes de 2026-06)
  const preSixMonthsTotals = {
    monthsCount: 0,
    pageViews: 0,
    searches: 0
  };

  for (const item of sourceItems) {
    const email = item.email || '';

    // Manejo de Mensuales: AGG#MONTH#YYYY-MM
    if (email.startsWith('AGG#MONTH#')) {
      const monthStr = email.slice(10); // YYYY-MM
      
      // Sumar al total de por vida (LTV)
      lifetime.pageViews += item.pageViews || 0;
      lifetime.searches += (item.searches || 0) + (item.liveSearches || 0);
      lifetime.productViews += item.productViews || 0;
      lifetime.outboundClicks += item.outboundClicks || 0;
      lifetime.outboundGMV += item.outboundGMV || 0;
      lifetime.uniqueVisitors += item.uniqueVisitors || 0;
      lifetime.uniqueIPs += item.uniqueIPs || 0;
      lifetime.liveSearches += item.liveSearches || 0;
      lifetime.liveSearchCompleted += item.liveSearchCompleted || 0;
      lifetime.totalLatencyMs += item.totalLatencyMs || 0;

      // Conservar el mes en ScraperLab-Analytics
      const cleanMonth = {
        ...item,
        pk: `AGG#oferty#MONTH#${monthStr}`,
        siteId: 'oferty',
        aggMonth: monthStr,
        aggKey: 'TOTALS_MONTH'
      };
      delete cleanMonth.email;
      delete cleanMonth.userId;
      delete cleanMonth.aggDay;
      delete cleanMonth.ttl;
      detailedItemsToMigrate.push(cleanMonth);

      if (monthStr < '2026-06') {
        preSixMonthsTotals.monthsCount++;
        preSixMonthsTotals.pageViews += item.pageViews || 0;
        preSixMonthsTotals.searches += item.searches || 0;
      }
    }
    // Manejo de Diarios: AGG#DAY#YYYY-MM-DD...
    else if (email.startsWith('AGG#DAY#')) {
      const match = email.match(/AGG#DAY#(\d{4}-\d{2}-\d{2})(.*)/);
      if (match) {
        const dayStr = match[1];
        const suffix = match[2]; // ej: #ORIGIN#google o vacío

        if (dayStr >= CUTOFF_DATE) {
          // Dentro de los últimos 6 meses: conservar detalle
          const newPk = suffix ? `DIM#oferty#DAY#${dayStr}${suffix}` : `AGG#oferty#DAY#${dayStr}`;
          const cleanDaily = {
            ...item,
            pk: newPk,
            siteId: 'oferty',
            aggDay: dayStr,
            aggKey: item.aggKey || (suffix ? suffix.slice(1) : 'TOTALS')
          };
          delete cleanDaily.email;
          delete cleanDaily.userId;
          detailedItemsToMigrate.push(cleanDaily);
        }
      }
    }
  }

  console.log(`📊 Totales de por vida (LTV acumulado Oferty):`);
  console.log(`   - Total PageViews: ${lifetime.pageViews.toLocaleString('es-CO')}`);
  console.log(`   - Total Searches: ${lifetime.searches.toLocaleString('es-CO')}`);
  console.log(`   - Total Outbound Clicks: ${lifetime.outboundClicks.toLocaleString('es-CO')}`);
  console.log(`   - Meses históricos (> 6 meses totalizados): ${preSixMonthsTotals.monthsCount} (${preSixMonthsTotals.pageViews.toLocaleString('es-CO')} views)`);
  console.log(`   - Items detallados a escribir en ${TARGET_TABLE}: ${detailedItemsToMigrate.length}`);

  // 3. Escribir partición LIFETIME
  await ddb.send(
    new PutCommand({
      TableName: TARGET_TABLE,
      Item: lifetime
    })
  );
  console.log(`✅ Partición permanente AGG#oferty#LIFETIME escrita con éxito.`);

  // 4. Escribir items detallados en lotes de 25 (BatchWrite)
  const batchSize = 25;
  let writtenCount = 0;

  for (let i = 0; i < detailedItemsToMigrate.length; i += batchSize) {
    const chunk = detailedItemsToMigrate.slice(i, i + batchSize);
    const putRequests = chunk.map((item) => ({
      PutRequest: { Item: item }
    }));

    let params = {
      RequestItems: {
        [TARGET_TABLE]: putRequests
      }
    };

    let attempts = 0;
    while (params.RequestItems && Object.keys(params.RequestItems).length > 0 && attempts < 5) {
      const res = await ddb.send(new BatchWriteCommand(params));
      if (res.UnprocessedItems && Object.keys(res.UnprocessedItems).length > 0) {
        params = { RequestItems: res.UnprocessedItems };
        attempts++;
        await new Promise((r) => setTimeout(r, 200 * attempts));
      } else {
        break;
      }
    }

    writtenCount += chunk.length;
    if (writtenCount % 500 === 0 || writtenCount === detailedItemsToMigrate.length) {
      console.log(`   ... migrados ${writtenCount} / ${detailedItemsToMigrate.length} ítems`);
    }
  }

  console.log(`🎉 ¡MIGRACIÓN COMPLETADA CON ÉXITO!`);
  console.log(`Todos los datos de Oferty de los últimos 6 meses detallados + histórico totalizado están en ${TARGET_TABLE}.`);
}

runMigration().catch((err) => {
  console.error('❌ Error en la migración:', err);
  process.exit(1);
});
