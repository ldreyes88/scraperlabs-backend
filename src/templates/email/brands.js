// src/templates/email/brands.js
/**
 * Perfiles de identidad visual y remitente por marca (Oferty, Influenty, ScraperLabs).
 * Pueden sobreescribirse por variables de entorno o por configuración del cliente en DynamoDB (emailConfig).
 */

const DEFAULT_BRANDS = {
  oferty: {
    brandId: 'oferty',
    name: 'Oferty',
    tagline: 'Alertas inteligentes de precios en tiempo real',
    fromName: process.env.OFERTY_EMAIL_FROM_NAME || 'Oferty Alertas',
    fromEmail: process.env.OFERTY_EMAIL_FROM || 'alertas@mail.oferty.com.co',
    replyTo: process.env.OFERTY_EMAIL_REPLY_TO || 'hola@oferty.com.co',
    websiteUrl: process.env.OFERTY_WEB_URL || 'https://oferty.com.co',
    logoUrl: process.env.OFERTY_LOGO_URL || '',
    primaryColor: '#4f46e5',
    accentColor: '#f97316',
    configurationSet: process.env.SES_CONFIG_SET_OFERTY || '',
    footerText: 'Recibiste este correo porque sigues productos o alertas de precio en Oferty.'
  },
  influenty: {
    brandId: 'influenty',
    name: 'Influenty',
    tagline: 'Conectamos marcas y creadores de alto impacto',
    fromName: process.env.INFLUENTY_EMAIL_FROM_NAME || 'Influenty',
    fromEmail: process.env.INFLUENTY_EMAIL_FROM || 'hola@mail.influenty.com',
    replyTo: process.env.INFLUENTY_EMAIL_REPLY_TO || 'soporte@influenty.com',
    websiteUrl: process.env.INFLUENTY_WEB_URL || 'https://influenty.com',
    logoUrl: process.env.INFLUENTY_LOGO_URL || '',
    primaryColor: '#7c3aed',
    accentColor: '#ec4899',
    configurationSet: process.env.SES_CONFIG_SET_INFLUENTY || '',
    footerText: 'Recibiste esta notificación por tu actividad y campañas en Influenty.'
  },
  scraperlabs: {
    brandId: 'scraperlabs',
    name: 'ScraperLabs',
    tagline: 'Inteligencia de datos, automatización y agentes IA',
    fromName: process.env.SCRAPERLABS_EMAIL_FROM_NAME || 'ScraperLabs',
    fromEmail: process.env.SCRAPERLABS_EMAIL_FROM || 'notificaciones@mail.scraperlabs.com.co',
    replyTo: process.env.SCRAPERLABS_EMAIL_REPLY_TO || 'hola@scraperlabs.com.co',
    websiteUrl: process.env.SCRAPERLABS_WEB_URL || 'https://scraperlabs.com.co',
    logoUrl: process.env.SCRAPERLABS_LOGO_URL || '',
    primaryColor: '#4f46e5',
    accentColor: '#f97316',
    configurationSet: process.env.SES_CONFIG_SET_SCRAPERLABS || '',
    footerText: 'Notificación automática enviada por la plataforma ScraperLabs.'
  }
};

function getBrandProfile(brandId = 'scraperlabs', overrides = {}) {
  const key = String(brandId || 'scraperlabs').trim().toLowerCase();
  const base = DEFAULT_BRANDS[key] || DEFAULT_BRANDS.scraperlabs;
  const merged = {
    ...base,
    ...(overrides || {})
  };
  merged.formattedFrom = merged.fromName
    ? `${merged.fromName} <${merged.fromEmail}>`
    : merged.fromEmail;
  return merged;
}

function listBrandProfiles() {
  return Object.keys(DEFAULT_BRANDS).map(key => getBrandProfile(key));
}

module.exports = {
  DEFAULT_BRANDS,
  getBrandProfile,
  listBrandProfiles
};
