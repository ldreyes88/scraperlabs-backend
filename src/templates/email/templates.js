// src/templates/email/templates.js
const { escapeHtml, renderBaseLayout } = require('./baseLayout');

function formatCurrency(amount, currency = 'COP') {
  const num = Number(amount);
  if (!Number.isFinite(num)) return String(amount || '');
  try {
    return new Intl.NumberFormat('es-CO', {
      style: 'currency',
      currency,
      maximumFractionDigits: 0
    }).format(num);
  } catch (_) {
    return `$${num.toLocaleString('es-CO')}`;
  }
}

/**
 * Plantilla 1: Oferty - Alerta de bajada de precio
 */
function renderOfertyPriceDrop(data = {}, brand) {
  const productName = data.productName || data.title || 'Producto en seguimiento';
  const marketplace = data.marketplace || 'Tienda verificada';
  const oldPrice = Number(data.oldPrice || 0);
  const newPrice = Number(data.newPrice || 0);
  const currency = data.currency || 'COP';
  const discountPercent =
    data.discountPercent !== undefined
      ? Number(data.discountPercent)
      : oldPrice > 0 && newPrice > 0
      ? Math.round(((oldPrice - newPrice) / oldPrice) * 100)
      : 0;
  const productUrl = data.productUrl || brand.websiteUrl;
  const imageUrl = data.imageUrl || '';
  const recipientName = data.recipientName ? `Hola ${escapeHtml(data.recipientName)},` : '¡Hola!';

  const formattedOld = oldPrice > 0 ? formatCurrency(oldPrice, currency) : '';
  const formattedNew = newPrice > 0 ? formatCurrency(newPrice, currency) : '';

  const subject =
    data.subject ||
    (discountPercent > 0
      ? `🔥 ¡Bajó ${discountPercent}%! ${productName} ahora en ${formattedNew}`
      : `🔥 ¡Bajó de precio! ${productName}`);

  const imageHtml = imageUrl
    ? `<div style="text-align:center;margin:18px 0;">
         <img src="${escapeHtml(imageUrl)}" alt="${escapeHtml(productName)}" width="220" style="max-width:220px;height:auto;border-radius:10px;border:1px solid #e2e8f0;" />
       </div>`
    : '';

  const discountBadge =
    discountPercent > 0
      ? `<span style="display:inline-block;background-color:#dcfce7;color:#15803d;font-size:13px;font-weight:700;padding:4px 10px;border-radius:999px;margin-left:8px;">-${discountPercent}% OFF</span>`
      : '';

  const bodyHtml = `
    <p style="margin:0 0 8px 0;font-size:14px;color:#475569;">${recipientName}</p>
    <h1 style="margin:0 0 12px 0;font-size:22px;line-height:1.3;color:#0f172a;">
      ¡El producto que sigues acaba de bajar de precio!
    </h1>
    <p style="margin:0 0 16px 0;font-size:15px;line-height:1.5;color:#334155;">
      Detectamos una nueva oferta en <strong>${escapeHtml(marketplace)}</strong>:
    </p>
    ${imageHtml}
    <div style="background-color:#f8fafc;border:1px solid #e2e8f0;border-radius:10px;padding:18px;text-align:center;margin:16px 0 22px 0;">
      <p style="margin:0 0 10px 0;font-size:16px;font-weight:700;color:#0f172a;">
        ${escapeHtml(productName)}
      </p>
      ${
        formattedOld
          ? `<p style="margin:0 0 4px 0;font-size:14px;color:#64748b;text-decoration:line-through;">Antes: ${escapeHtml(formattedOld)}</p>`
          : ''
      }
      <p style="margin:0;font-size:26px;font-weight:800;color:#16a34a;">
        ${escapeHtml(formattedNew)}${discountBadge}
      </p>
    </div>
    <div style="text-align:center;">
      <a href="${escapeHtml(productUrl)}" style="display:inline-block;background-color:${brand.primaryColor};color:#ffffff;font-size:15px;font-weight:700;text-decoration:none;padding:13px 28px;border-radius:8px;">
        Ver Oferta Ahora
      </a>
    </div>
  `;

  const html = renderBaseLayout({
    brand,
    preheader: `${productName} bajó a ${formattedNew} en ${marketplace}`,
    title: subject,
    bodyHtml,
    unsubscribeUrl: data.unsubscribeUrl || ''
  });

  const text = [
    `${data.recipientName ? `Hola ${data.recipientName},` : '¡Hola!'}`,
    '',
    `¡El producto que sigues bajó de precio en ${marketplace}!`,
    `Producto: ${productName}`,
    formattedOld ? `Precio anterior: ${formattedOld}` : '',
    `Nuevo precio: ${formattedNew}${discountPercent > 0 ? ` (-${discountPercent}% OFF)` : ''}`,
    '',
    `Ver oferta: ${productUrl}`,
    data.unsubscribeUrl ? `\nCancelar alertas: ${data.unsubscribeUrl}` : ''
  ]
    .filter(Boolean)
    .join('\n');

  return { subject, html, text };
}

/**
 * Plantilla 2: Influenty - Invitación o actualización de campaña
 */
function renderInfluentyCampaign(data = {}, brand) {
  const creatorName = data.creatorName || data.recipientName || '';
  const campaignName = data.campaignName || 'Nueva campaña disponible';
  const brandPartner = data.brandPartner || 'una marca aliada';
  const compensation = data.compensation || '';
  const summary = data.summary || 'Tienes una nueva oportunidad esperándote en Influenty.';
  const ctaUrl = data.ctaUrl || brand.websiteUrl;
  const ctaText = data.ctaText || 'Ver Detalles de la Campaña';

  const subject = data.subject || `✨ ${campaignName} — Invitación en Influenty`;

  const bodyHtml = `
    <p style="margin:0 0 8px 0;font-size:14px;color:#475569;">${creatorName ? `Hola ${escapeHtml(creatorName)},` : '¡Hola!'}</p>
    <h1 style="margin:0 0 12px 0;font-size:22px;line-height:1.3;color:#0f172a;">
      ${escapeHtml(campaignName)}
    </h1>
    <p style="margin:0 0 16px 0;font-size:15px;line-height:1.6;color:#334155;">
      <strong>${escapeHtml(brandPartner)}</strong> te invita a participar en una nueva colaboración.
    </p>
    <div style="background-color:#faf5ff;border:1px solid #e9d5ff;border-radius:10px;padding:16px 18px;margin:16px 0 22px 0;">
      <p style="margin:0;font-size:14px;line-height:1.6;color:#3b0764;">
        ${escapeHtml(summary)}
      </p>
      ${
        compensation
          ? `<p style="margin:12px 0 0 0;font-size:14px;font-weight:700;color:${brand.primaryColor};">Compensación: ${escapeHtml(compensation)}</p>`
          : ''
      }
    </div>
    <div style="text-align:center;">
      <a href="${escapeHtml(ctaUrl)}" style="display:inline-block;background-color:${brand.primaryColor};color:#ffffff;font-size:15px;font-weight:700;text-decoration:none;padding:13px 28px;border-radius:8px;">
        ${escapeHtml(ctaText)}
      </a>
    </div>
  `;

  const html = renderBaseLayout({
    brand,
    preheader: `${brandPartner}: ${campaignName}`,
    title: subject,
    bodyHtml,
    unsubscribeUrl: data.unsubscribeUrl || ''
  });

  const text = [
    creatorName ? `Hola ${creatorName},` : '¡Hola!',
    '',
    `${brandPartner} te invita a: ${campaignName}`,
    summary,
    compensation ? `Compensación: ${compensation}` : '',
    '',
    `${ctaText}: ${ctaUrl}`,
    data.unsubscribeUrl ? `\nGestionar preferencias: ${data.unsubscribeUrl}` : ''
  ]
    .filter(Boolean)
    .join('\n');

  return { subject, html, text };
}

/**
 * Plantilla 3: ScraperLabs - Alerta operativa / Lead / Pipeline
 */
function renderScraperLabsAlert(data = {}, brand) {
  const heading = data.heading || 'Notificación de ScraperLabs';
  const message = data.message || 'Se ha registrado un nuevo evento en tu cuenta.';
  const details = data.details && typeof data.details === 'object' ? data.details : {};
  const ctaUrl = data.ctaUrl || brand.websiteUrl;
  const ctaText = data.ctaText || 'Abrir Panel';

  const subject = data.subject || `[ScraperLabs] ${heading}`;

  const detailRows = Object.entries(details)
    .map(
      ([k, v]) => `
      <tr>
        <td style="padding:8px 12px;border-bottom:1px solid #e2e8f0;font-size:13px;font-weight:600;color:#475569;width:38%;">${escapeHtml(k)}</td>
        <td style="padding:8px 12px;border-bottom:1px solid #e2e8f0;font-size:13px;color:#0f172a;">${escapeHtml(typeof v === 'object' ? JSON.stringify(v) : v)}</td>
      </tr>`
    )
    .join('');

  const detailsTable = detailRows
    ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:18px 0 22px 0;border:1px solid #e2e8f0;border-radius:8px;overflow:hidden;">
         ${detailRows}
       </table>`
    : '';

  const bodyHtml = `
    <h1 style="margin:0 0 12px 0;font-size:21px;line-height:1.3;color:#0f172a;">${escapeHtml(heading)}</h1>
    <p style="margin:0 0 14px 0;font-size:15px;line-height:1.6;color:#334155;">${escapeHtml(message)}</p>
    ${detailsTable}
    ${
      ctaUrl
        ? `<div style="text-align:center;margin-top:20px;">
             <a href="${escapeHtml(ctaUrl)}" style="display:inline-block;background-color:${brand.primaryColor};color:#ffffff;font-size:14px;font-weight:700;text-decoration:none;padding:12px 24px;border-radius:8px;">
               ${escapeHtml(ctaText)}
             </a>
           </div>`
        : ''
    }
  `;

  const html = renderBaseLayout({
    brand,
    preheader: message,
    title: subject,
    bodyHtml,
    unsubscribeUrl: data.unsubscribeUrl || ''
  });

  const detailLines = Object.entries(details).map(
    ([k, v]) => `- ${k}: ${typeof v === 'object' ? JSON.stringify(v) : v}`
  );
  const text = [heading, '', message, '', ...detailLines, '', ctaUrl ? `${ctaText}: ${ctaUrl}` : '']
    .filter(Boolean)
    .join('\n');

  return { subject, html, text };
}

/**
 * Plantilla 4: Genérica multi-marca (OTP, bienvenida, recordatorios, resets)
 */
function renderGeneric(data = {}, brand) {
  const heading = data.heading || `Mensaje de ${brand.name}`;
  const paragraphs = Array.isArray(data.paragraphs)
    ? data.paragraphs
    : [data.body || data.message || ''];
  const highlightCode = data.code || '';
  const ctaUrl = data.ctaUrl || '';
  const ctaText = data.ctaText || 'Continuar';
  const subject = data.subject || heading;

  const paragraphsHtml = paragraphs
    .filter(Boolean)
    .map(p => `<p style="margin:0 0 14px 0;font-size:15px;line-height:1.6;color:#334155;">${escapeHtml(p)}</p>`)
    .join('');

  const codeHtml = highlightCode
    ? `<div style="background-color:#f8fafc;border:1px dashed #cbd5e1;border-radius:8px;padding:16px;text-align:center;margin:18px 0;">
         <span style="font-size:28px;font-weight:800;letter-spacing:6px;color:${brand.primaryColor};">${escapeHtml(highlightCode)}</span>
       </div>`
    : '';

  const ctaHtml = ctaUrl
    ? `<div style="text-align:center;margin-top:22px;">
         <a href="${escapeHtml(ctaUrl)}" style="display:inline-block;background-color:${brand.primaryColor};color:#ffffff;font-size:15px;font-weight:700;text-decoration:none;padding:12px 26px;border-radius:8px;">
           ${escapeHtml(ctaText)}
         </a>
       </div>`
    : '';

  const bodyHtml = `
    <h1 style="margin:0 0 14px 0;font-size:22px;line-height:1.3;color:#0f172a;">${escapeHtml(heading)}</h1>
    ${paragraphsHtml}
    ${codeHtml}
    ${ctaHtml}
  `;

  const html = renderBaseLayout({
    brand,
    preheader: paragraphs[0] || heading,
    title: subject,
    bodyHtml,
    unsubscribeUrl: data.unsubscribeUrl || ''
  });

  const text = [
    heading,
    '',
    ...paragraphs,
    highlightCode ? `\nCódigo: ${highlightCode}` : '',
    ctaUrl ? `\n${ctaText}: ${ctaUrl}` : '',
    data.unsubscribeUrl ? `\nCancelar suscripción: ${data.unsubscribeUrl}` : ''
  ]
    .filter(Boolean)
    .join('\n');

  return { subject, html, text };
}

const TEMPLATE_REGISTRY = {
  'oferty-price-drop': {
    name: 'Oferty — Alerta de Bajada de Precio',
    defaultBrand: 'oferty',
    render: renderOfertyPriceDrop
  },
  'influenty-campaign': {
    name: 'Influenty — Invitación / Actualización de Campaña',
    defaultBrand: 'influenty',
    render: renderInfluentyCampaign
  },
  'scraperlabs-alert': {
    name: 'ScraperLabs — Alerta Operativa / Lead / Pipeline',
    defaultBrand: 'scraperlabs',
    render: renderScraperLabsAlert
  },
  generic: {
    name: 'Genérica Multi-Marca (Transaccional / OTP / Bienvenida)',
    defaultBrand: 'scraperlabs',
    render: renderGeneric
  }
};

function renderEmailTemplate(templateId, data = {}, brand) {
  const entry = TEMPLATE_REGISTRY[templateId];
  if (!entry) {
    throw new Error(
      `Plantilla de correo no soportada: "${templateId}". Disponibles: ${Object.keys(TEMPLATE_REGISTRY).join(', ')}`
    );
  }
  return entry.render(data, brand);
}

function listEmailTemplates() {
  return Object.entries(TEMPLATE_REGISTRY).map(([id, meta]) => ({
    templateId: id,
    name: meta.name,
    defaultBrand: meta.defaultBrand
  }));
}

module.exports = {
  renderEmailTemplate,
  listEmailTemplates,
  TEMPLATE_REGISTRY
};
