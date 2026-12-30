// scripts/preview-email-templates.js
/**
 * Genera vistas previas HTML locales de todas las plantillas multi-marca en tmp/email-previews/.
 * Útil para verificar diseño visual sin consumir cuota de envío.
 *
 * Uso:
 *   node scripts/preview-email-templates.js
 */
const fs = require('fs');
const path = require('path');
const { getBrandProfile } = require('../src/templates/email/brands');
const { renderEmailTemplate } = require('../src/templates/email/templates');

const outDir = path.join(__dirname, '..', 'tmp', 'email-previews');
fs.mkdirSync(outDir, { recursive: true });

const samples = [
  {
    file: 'agentylabs-welcome.html',
    brandId: 'agentylabs',
    template: 'agentylabs-welcome',
    data: {
      recipientName: 'Luis',
      ctaUrl: 'https://agentylabs.com.co/admin/bots',
      secondaryCtaUrl: 'https://agentylabs.com.co/agentes-ia',
      unsubscribeUrl: 'https://agentylabs.com.co/contacto'
    }
  },
  {
    file: 'oferty-welcome.html',
    brandId: 'oferty',
    template: 'oferty-welcome',
    data: {
      recipientName: 'Luis',
      ctaUrl: 'https://oferty.com.co/ofertas',
      unsubscribeUrl: 'https://oferty.com.co/alertas/unsubscribe?token=demo'
    }
  },
  {
    file: 'oferty-price-drop.html',
    brandId: 'oferty',
    template: 'oferty-price-drop',
    data: {
      recipientName: 'Luis',
      productName: 'Consola PlayStation 5 Slim 1TB Edición Estándar',
      marketplace: 'MercadoLibre',
      oldPrice: 2799000,
      newPrice: 2199000,
      productUrl: 'https://oferty.com.co/producto/ps5-slim',
      unsubscribeUrl: 'https://oferty.com.co/alertas/unsubscribe?token=demo'
    }
  },
  {
    file: 'influenty-campaign.html',
    brandId: 'influenty',
    template: 'influenty-campaign',
    data: {
      creatorName: 'Camila',
      campaignName: 'Lanzamiento Colección Tech Verano 2026',
      brandPartner: 'Samsung Colombia',
      compensation: '$1.800.000 COP + Producto',
      summary: 'Buscamos 2 Reels en Instagram y 1 video en TikTok mostrando unboxing y prueba real de batería.',
      ctaUrl: 'https://influenty.com/campaigns/demo',
      unsubscribeUrl: 'https://influenty.com/preferences/unsubscribe?token=demo'
    }
  },
  {
    file: 'scraperlabs-alert.html',
    brandId: 'scraperlabs',
    template: 'scraperlabs-alert',
    data: {
      heading: 'Nuevo Lead Calificado en Bot Corporativo',
      message: 'El agente IA calificó un nuevo prospecto empresarial interesado en monitoreo de precios.',
      details: {
        Cliente: 'Retail Express S.A.S.',
        Contacto: 'compras@retailexpress.co',
        Volumen: '50,000 SKUs / día',
        Canal: 'WhatsApp Cloud API'
      },
      ctaUrl: 'https://scraperlabs.com.co/admin/leads'
    }
  },
  {
    file: 'generic-otp.html',
    brandId: 'oferty',
    template: 'generic',
    data: {
      heading: 'Tu código de verificación',
      paragraphs: [
        'Usa el siguiente código para confirmar tu cuenta y activar tus alertas de precio.',
        'Este código expira en 10 minutos.'
      ],
      code: '482910'
    }
  }
];

for (const sample of samples) {
  const brand = getBrandProfile(sample.brandId);
  const rendered = renderEmailTemplate(sample.template, sample.data, brand);
  const targetPath = path.join(outDir, sample.file);
  fs.writeFileSync(targetPath, rendered.html, 'utf8');
  console.log(`✅ Generado: ${targetPath} (Subject: ${rendered.subject})`);
}

console.log('\nAbre cualquiera de los archivos HTML en tu navegador para inspeccionar el diseño.');
