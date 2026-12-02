require('dotenv').config();
const { DynamoDBClient, CreateTableCommand, DescribeTableCommand } = require('@aws-sdk/client-dynamodb');

const TABLE_NAME = process.env.AGENT_TASKS_TABLE_NAME || 'ScraperLab-AgentTasks';
const REGION = process.env.AWS_REGION || 'us-east-1';

const client = new DynamoDBClient({
  region: REGION,
  ...(process.env.STAGE === 'dev' && {
    endpoint: 'http://localhost:8000'
  })
});

async function createTable() {
  try {
    await client.send(new DescribeTableCommand({ TableName: TABLE_NAME }));
    console.log(`✅ La tabla DynamoDB '${TABLE_NAME}' ya existe en ${REGION}.`);
    return;
  } catch (err) {
    if (err.name !== 'ResourceNotFoundException') {
      throw err;
    }
  }

  console.log(`🚀 Creando tabla DynamoDB '${TABLE_NAME}' en ${REGION}...`);
  await client.send(
    new CreateTableCommand({
      TableName: TABLE_NAME,
      AttributeDefinitions: [
        { AttributeName: 'taskId', AttributeType: 'S' }
      ],
      KeySchema: [
        { AttributeName: 'taskId', KeyType: 'HASH' }
      ],
      BillingMode: 'PAY_PER_REQUEST'
    })
  );

  console.log(`✅ Tabla '${TABLE_NAME}' creada exitosamente (PAY_PER_REQUEST).`);
}

createTable().catch((err) => {
  console.error('❌ Error creando la tabla AgentTasks:', err);
  process.exit(1);
});
