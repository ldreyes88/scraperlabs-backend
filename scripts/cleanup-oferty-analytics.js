const { DynamoDBClient } = require('@aws-sdk/client-dynamodb');
const {
  DynamoDBDocumentClient,
  ScanCommand,
  BatchWriteCommand
} = require('@aws-sdk/lib-dynamodb');

const client = new DynamoDBClient({ region: 'us-east-1' });
const ddb = DynamoDBDocumentClient.from(client);

const TABLE_NAME = 'Oferty-Users';

async function cleanupOfertyAnalytics() {
  console.log(`🧹 Iniciando limpieza de registros analíticos en ${TABLE_NAME}...`);
  console.log(`⚠️ REGLA DE SEGURIDAD: Solo se eliminarán registros cuya clave 'email' empiece con 'AGG#'`);
  console.log(`🔒 Los usuarios reales, roles y perfiles NO serán tocados.`);

  // 1. Escanear exclusivamente los registros AGG#
  let itemsToDelete = [];
  let lastEvaluatedKey;

  do {
    const res = await ddb.send(
      new ScanCommand({
        TableName: TABLE_NAME,
        FilterExpression: 'begins_with(email, :p)',
        ExpressionAttributeValues: { ':p': 'AGG#' },
        ProjectionExpression: 'email',
        ExclusiveStartKey: lastEvaluatedKey
      })
    );
    itemsToDelete.push(...(res.Items || []));
    lastEvaluatedKey = res.LastEvaluatedKey;
  } while (lastEvaluatedKey);

  console.log(`📦 Registros analíticos 'AGG#' encontrados para eliminar: ${itemsToDelete.length}`);

  if (itemsToDelete.length === 0) {
    console.log(`✨ No hay registros analíticos para eliminar en ${TABLE_NAME}.`);
    return;
  }

  // 2. Eliminar en lotes de 25 mediante BatchWrite
  const batchSize = 25;
  let deletedCount = 0;

  for (let i = 0; i < itemsToDelete.length; i += batchSize) {
    const chunk = itemsToDelete.slice(i, i + batchSize);
    const deleteRequests = chunk.map((item) => ({
      DeleteRequest: { Key: { email: item.email } }
    }));

    let params = {
      RequestItems: {
        [TABLE_NAME]: deleteRequests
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

    deletedCount += chunk.length;
    if (deletedCount % 500 === 0 || deletedCount === itemsToDelete.length) {
      console.log(`   ... eliminados ${deletedCount} / ${itemsToDelete.length} registros`);
    }
  }

  console.log(`🎉 ¡LIMPIEZA FINALIZADA! Se eliminaron con éxito ${deletedCount} registros analíticos en ${TABLE_NAME}.`);
}

cleanupOfertyAnalytics().catch((err) => {
  console.error('❌ Error en la limpieza:', err);
  process.exit(1);
});
