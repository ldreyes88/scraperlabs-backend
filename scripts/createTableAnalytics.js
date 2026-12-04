require('dotenv').config();
const {
  DynamoDBClient,
  CreateTableCommand,
  DescribeTableCommand,
  UpdateTimeToLiveCommand,
  DescribeTimeToLiveCommand,
  waitUntilTableExists
} = require('@aws-sdk/client-dynamodb');

const TABLE_NAME = process.env.ANALYTICS_TABLE_NAME || 'ScraperLab-Analytics';
const REGION = process.env.AWS_REGION || 'us-east-1';

const client = new DynamoDBClient({
  region: REGION,
  ...(process.env.STAGE === 'dev' && {
    endpoint: 'http://localhost:8000'
  })
});

async function ensureTTL() {
  try {
    const ttlDesc = await client.send(
      new DescribeTimeToLiveCommand({ TableName: TABLE_NAME })
    );
    const status = ttlDesc.TimeToLiveDescription?.TimeToLiveStatus;
    if (status === 'ENABLED' || status === 'ENABLING') {
      console.log(`✅ TTL ya está ${status} en '${TABLE_NAME}' (atributo: ttl).`);
      return;
    }

    await client.send(
      new UpdateTimeToLiveCommand({
        TableName: TABLE_NAME,
        TimeToLiveSpecification: {
          Enabled: true,
          AttributeName: 'ttl'
        }
      })
    );
    console.log(`✅ TTL habilitado en '${TABLE_NAME}' sobre atributo 'ttl'.`);
  } catch (err) {
    console.warn(`⚠️ No se pudo configurar TTL automáticamente: ${err.message}`);
  }
}

async function createTable() {
  let exists = false;
  try {
    await client.send(new DescribeTableCommand({ TableName: TABLE_NAME }));
    console.log(`✅ La tabla DynamoDB '${TABLE_NAME}' ya existe en ${REGION}.`);
    exists = true;
  } catch (err) {
    if (err.name !== 'ResourceNotFoundException') {
      throw err;
    }
  }

  if (!exists) {
    console.log(`🚀 Creando tabla DynamoDB '${TABLE_NAME}' en ${REGION} con GSI SiteDayIndex...`);
    await client.send(
      new CreateTableCommand({
        TableName: TABLE_NAME,
        AttributeDefinitions: [
          { AttributeName: 'pk', AttributeType: 'S' },
          { AttributeName: 'siteId', AttributeType: 'S' },
          { AttributeName: 'aggDay', AttributeType: 'S' }
        ],
        KeySchema: [
          { AttributeName: 'pk', KeyType: 'HASH' }
        ],
        GlobalSecondaryIndexes: [
          {
            IndexName: 'SiteDayIndex',
            KeySchema: [
              { AttributeName: 'siteId', KeyType: 'HASH' },
              { AttributeName: 'aggDay', KeyType: 'RANGE' }
            ],
            Projection: {
              ProjectionType: 'ALL'
            }
          }
        ],
        BillingMode: 'PAY_PER_REQUEST'
      })
    );

    console.log(`⏳ Esperando a que '${TABLE_NAME}' esté ACTIVE...`);
    await waitUntilTableExists(
      { client, maxWaitTime: 120 },
      { TableName: TABLE_NAME }
    );
    console.log(`✅ Tabla '${TABLE_NAME}' creada y ACTIVE (PAY_PER_REQUEST + SiteDayIndex).`);
  }

  await ensureTTL();
}

createTable().catch((err) => {
  console.error('❌ Error creando la tabla Analytics:', err);
  process.exit(1);
});
