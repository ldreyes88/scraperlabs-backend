/**
 * Crea la tabla única ScraperLab-BotRecords (Single-Table Design) en DynamoDB.
 * Almacena citas (APPT), bloqueos (BLOCK), productos (PROD) y pedidos (ORDER)
 * para todos los bots multi-tenant sin crear múltiples tablas.
 */
require('dotenv').config();
const {
  DynamoDBClient,
  CreateTableCommand,
  DescribeTableCommand,
  UpdateTimeToLiveCommand,
  DescribeTimeToLiveCommand
} = require('@aws-sdk/client-dynamodb');

const TABLE_NAME = process.env.BOT_RECORDS_TABLE_NAME || 'ScraperLab-BotRecords';
const client = new DynamoDBClient({ region: process.env.AWS_REGION || 'us-east-1' });

async function ensureTtlEnabled() {
  const ttlDesc = await client.send(new DescribeTimeToLiveCommand({ TableName: TABLE_NAME }));
  const status = ttlDesc.TimeToLiveDescription?.TimeToLiveStatus;
  if (status === 'ENABLED' || status === 'ENABLING') {
    console.log(`✅ TTL ya está ${status} en "${TABLE_NAME}" (atributo: ${ttlDesc.TimeToLiveDescription?.AttributeName}).`);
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
  console.log(`✅ TTL habilitado en "${TABLE_NAME}" sobre el atributo "ttl".`);
}

async function ensureBotRecordsTable() {
  try {
    const existing = await client.send(new DescribeTableCommand({ TableName: TABLE_NAME }));
    console.log(`✅ La tabla "${TABLE_NAME}" ya existe (Estado: ${existing.Table?.TableStatus}).`);
    await ensureTtlEnabled();
    return;
  } catch (err) {
    if (err.name !== 'ResourceNotFoundException') {
      throw err;
    }
  }

  console.log(`🚀 Creando tabla DynamoDB "${TABLE_NAME}" (PAY_PER_REQUEST)...`);
  await client.send(
    new CreateTableCommand({
      TableName: TABLE_NAME,
      BillingMode: 'PAY_PER_REQUEST',
      AttributeDefinitions: [
        { AttributeName: 'pk', AttributeType: 'S' },
        { AttributeName: 'sk', AttributeType: 'S' },
        { AttributeName: 'gsi1pk', AttributeType: 'S' },
        { AttributeName: 'gsi1sk', AttributeType: 'S' }
      ],
      KeySchema: [
        { AttributeName: 'pk', KeyType: 'HASH' },
        { AttributeName: 'sk', KeyType: 'RANGE' }
      ],
      GlobalSecondaryIndexes: [
        {
          IndexName: 'gsi1-index',
          KeySchema: [
            { AttributeName: 'gsi1pk', KeyType: 'HASH' },
            { AttributeName: 'gsi1sk', KeyType: 'RANGE' }
          ],
          Projection: { ProjectionType: 'ALL' }
        }
      ]
    })
  );

  console.log(`✅ Tabla "${TABLE_NAME}" creada exitosamente con gsi1-index.`);
}

ensureBotRecordsTable().catch((err) => {
  console.error('❌ Error creando tabla ScraperLab-BotRecords:', err);
  process.exit(1);
});
