// scripts/seed-oferty-welcome-campaign.js
require('dotenv').config();
const EmailCampaignService = require('../src/services/EmailCampaignService');

async function seed() {
  const result = await EmailCampaignService.seedOfertyWelcomeCampaign();
  if (result.created) {
    console.log('✅ Campaña oficial "Campaña de bienvenida a Oferty" creada en DynamoDB.');
  } else {
    console.log('ℹ️  La campaña "Campaña de bienvenida a Oferty" ya existía en DynamoDB.');
  }
  console.log(JSON.stringify(result.campaign, null, 2));
}

seed().catch((err) => {
  console.error('❌ Error creando la campaña de bienvenida de Oferty:', err);
  process.exit(1);
});
