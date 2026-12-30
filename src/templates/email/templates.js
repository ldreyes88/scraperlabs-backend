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

/**
 * Plantilla 1B: Oferty - Campaña de Bienvenida (diseño oficial ofertas.com.co)
 * Basada en la identidad visual real de https://oferty.com.co/:
 * Morado principal #6e2ff7, violeta #8155f8, acento naranja #ff7722, footer #2c2b2b y logo oficial.
 */
function renderOfertyWelcome(data = {}, brand) {
  const rawName = String(data.recipientName || data.name || '').trim();
  const firstName = rawName ? rawName.split(/\s+/)[0] : '';
  const greetingName = firstName ? escapeHtml(firstName) : '';

  const primary = brand.primaryColor || '#6e2ff7';
  const secondary = brand.secondaryColor || '#8155f8';
  const accent = brand.accentColor || '#ff7722';
  const darkFooter = brand.darkColor || '#2c2b2b';
  const websiteUrl = data.websiteUrl || brand.websiteUrl || 'https://oferty.com.co';
  const ofertasUrl = data.ctaUrl || `${websiteUrl.replace(/\/$/, '')}/ofertas`;
  const logoUrl = brand.logoUrl || 'https://oferty.com.co/images/logo-oferty.png';
  const instagramUrl = brand.instagramUrl || 'https://www.instagram.com/oferty_co';
  const facebookUrl = brand.facebookUrl || 'https://www.facebook.com/ofertyco';
  const tiktokUrl = brand.tiktokUrl || 'https://www.tiktok.com/@oferty_co';
  const twitterUrl = brand.twitterUrl || 'https://x.com/oferty_co';
  const unsubscribeUrl = data.unsubscribeUrl || '';

  const subject =
    data.subject ||
    (firstName
      ? `Bienvenido a Oferty, ${firstName} — compara precios en tiempo real`
      : 'Bienvenido a Oferty Colombia — compara precios en tiempo real');

  const preheader =
    data.preheader ||
    'Compara precios en tiempo real en Éxito, Alkosto, Falabella, Ktronix y Mercado Libre. Activa alertas y ahorra de verdad.';

  const heroHeadline =
    data.headline ||
    (greetingName
      ? `¡Hola ${greetingName}, bienvenido a Oferty!`
      : '¡Bienvenido a Oferty Colombia!');

  const heroSubheadline =
    data.subheadline ||
    'Comparamos precios en tiempo real en las principales tiendas de Colombia para que nunca vuelvas a pagar de más.';

  const primaryCtaText = data.ctaText || 'Explorar Ofertas Hoy →';
  const secondaryCtaText = data.secondaryCtaText || 'Buscar mi primera oferta';
  const year = new Date().getFullYear();

  const stores = [
    'Éxito',
    'Alkosto',
    'Falabella',
    'Ktronix',
    'Mercado Libre',
    'Homecenter',
    'Jumbo',
    'Alkomprar',
    'Amazon CO'
  ];

  const storePillsHtml = stores
    .map(
      (store) =>
        `<span style="display:inline-block;background-color:#ffffff;border:1px solid #ddd6fe;color:#4c1d95;font-size:12px;font-weight:600;padding:5px 11px;border-radius:999px;margin:3px 3px;">${escapeHtml(store)}</span>`
    )
    .join('');

  const unsubscribeHtml = unsubscribeUrl
    ? `<p style="margin:14px 0 0 0;font-size:11px;color:#94a3b8;">
         <a href="${escapeHtml(unsubscribeUrl)}" style="color:#cbd5e1;text-decoration:underline;">Cancelar suscripción o gestionar mis alertas</a>
       </p>`
    : '';

  const html = `<!DOCTYPE html>
<html lang="es">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta http-equiv="X-UA-Compatible" content="IE=edge" />
  <title>${escapeHtml(subject)}</title>
</head>
<body style="margin:0;padding:0;background-color:#f4f3fa;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#0f172a;-webkit-font-smoothing:antialiased;">
  <!-- Preheader oculto -->
  <div style="display:none;max-height:0;overflow:hidden;opacity:0;mso-hide:all;">
    ${escapeHtml(preheader)}
  </div>

  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#f4f3fa;padding:28px 12px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:620px;background-color:#ffffff;border-radius:18px;overflow:hidden;border:1px solid #e6e1fa;box-shadow:0 12px 32px rgba(110,47,247,0.08);">

          <!-- TOP BRAND BAR -->
          <tr>
            <td style="background-color:#ffffff;padding:14px 28px;border-bottom:1px solid #f1effa;">
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
                <tr>
                  <td align="left" valign="middle">
                    <a href="${escapeHtml(websiteUrl)}" style="text-decoration:none;display:inline-block;">
                      <img src="${escapeHtml(logoUrl)}" alt="Oferty" width="64" height="64" style="display:block;width:64px;height:64px;border-radius:10px;border:0;outline:none;text-decoration:none;" />
                    </a>
                  </td>
                  <td align="right" valign="middle">
                    <span style="display:inline-block;background-color:#f5f3ff;border:1px solid #ddd6fe;color:${primary};font-size:11px;font-weight:700;padding:5px 12px;border-radius:999px;">
                      🇨🇴 Comparador #1 en Colombia
                    </span>
                  </td>
                </tr>
              </table>
            </td>
          </tr>

          <!-- HERO GRADIENT BANNER -->
          <tr>
            <td style="background-color:${primary};background-image:linear-gradient(135deg, ${primary} 0%, ${secondary} 68%, ${accent} 100%);padding:38px 32px 36px 32px;text-align:center;">
              <div style="display:inline-block;background-color:rgba(255,255,255,0.18);border:1px solid rgba(255,255,255,0.32);color:#ffffff;font-size:11px;font-weight:700;letter-spacing:0.08em;text-transform:uppercase;padding:6px 14px;border-radius:999px;margin-bottom:16px;">
                ✨ Bienvenido a la comunidad Oferty
              </div>
              <h1 style="margin:0 0 12px 0;font-size:28px;line-height:1.22;font-weight:800;color:#ffffff;letter-spacing:-0.02em;">
                ${heroHeadline}
              </h1>
              <p style="margin:0 auto 24px auto;max-width:480px;font-size:15px;line-height:1.6;color:rgba(255,255,255,0.94);">
                ${escapeHtml(heroSubheadline)}
              </p>
              <table role="presentation" cellpadding="0" cellspacing="0" border="0" align="center">
                <tr>
                  <td align="center" style="border-radius:12px;background-color:#ffffff;">
                    <a href="${escapeHtml(ofertasUrl)}" style="display:inline-block;padding:14px 30px;font-size:15px;font-weight:800;color:${primary};text-decoration:none;border-radius:12px;">
                      ${escapeHtml(primaryCtaText)}
                    </a>
                  </td>
                </tr>
              </table>
              <p style="margin:14px 0 0 0;font-size:12px;color:rgba(255,255,255,0.82);">
                Sin costo · Precios verificados en vivo · Histórico real de descuentos
              </p>
            </td>
          </tr>

          <!-- VALUE PROPOSITIONS (2x2 GRID) -->
          <tr>
            <td style="padding:32px 28px 14px 28px;">
              <p style="margin:0 0 6px 0;font-size:11px;font-weight:800;letter-spacing:0.08em;text-transform:uppercase;color:${accent};text-align:center;">
                ¿QUÉ PUEDES HACER EN OFERTY?
              </p>
              <h2 style="margin:0 0 22px 0;font-size:20px;line-height:1.3;font-weight:800;color:#0f172a;text-align:center;">
                Todo lo que necesitas para comprar inteligente
              </h2>

              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
                <tr>
                  <td width="50%" valign="top" style="padding:0 6px 12px 0;">
                    <div style="background-color:#faf7ff;border:1px solid #ede9fe;border-radius:14px;padding:18px 16px;">
                      <div style="display:inline-block;background-color:#ede9fe;color:${primary};font-size:16px;width:34px;height:34px;line-height:34px;text-align:center;border-radius:10px;margin-bottom:10px;">⚡</div>
                      <h3 style="margin:0 0 6px 0;font-size:14px;font-weight:800;color:#1e293b;">Mejores precios en vivo</h3>
                      <p style="margin:0;font-size:13px;line-height:1.5;color:#475569;">
                        Comparamos al instante el precio más bajo entre las tiendas más confiables de Colombia.
                      </p>
                    </div>
                  </td>
                  <td width="50%" valign="top" style="padding:0 0 12px 6px;">
                    <div style="background-color:#fff7f2;border:1px solid #ffedd5;border-radius:14px;padding:18px 16px;">
                      <div style="display:inline-block;background-color:#ffedd5;color:${accent};font-size:16px;width:34px;height:34px;line-height:34px;text-align:center;border-radius:10px;margin-bottom:10px;">📉</div>
                      <h3 style="margin:0 0 6px 0;font-size:14px;font-weight:800;color:#1e293b;">Ofertas y rebajas reales</h3>
                      <p style="margin:0;font-size:13px;line-height:1.5;color:#475569;">
                        Analizamos el histórico de precios para filtrar descuentos falsos y mostrarte ahorro verídico.
                      </p>
                    </div>
                  </td>
                </tr>
                <tr>
                  <td width="50%" valign="top" style="padding:0 6px 0 0;">
                    <div style="background-color:#f0fdf4;border:1px solid #dcfce7;border-radius:14px;padding:18px 16px;">
                      <div style="display:inline-block;background-color:#dcfce7;color:#15803d;font-size:16px;width:34px;height:34px;line-height:34px;text-align:center;border-radius:10px;margin-bottom:10px;">🔔</div>
                      <h3 style="margin:0 0 6px 0;font-size:14px;font-weight:800;color:#1e293b;">Alertas de bajada</h3>
                      <p style="margin:0;font-size:13px;line-height:1.5;color:#475569;">
                        Sigue celulares, TVs, portátiles o electrohogar y te avisamos apenas bajen de precio.
                      </p>
                    </div>
                  </td>
                  <td width="50%" valign="top" style="padding:0 0 0 6px;">
                    <div style="background-color:#faf7ff;border:1px solid #ede9fe;border-radius:14px;padding:18px 16px;">
                      <div style="display:inline-block;background-color:#ede9fe;color:${primary};font-size:16px;width:34px;height:34px;line-height:34px;text-align:center;border-radius:10px;margin-bottom:10px;">🤖</div>
                      <h3 style="margin:0 0 6px 0;font-size:14px;font-weight:800;color:#1e293b;">Búsqueda con IA y Regalos</h3>
                      <p style="margin:0;font-size:13px;line-height:1.5;color:#475569;">
                        Describe lo que necesitas o tu presupuesto y recibe recomendaciones ideales al instante.
                      </p>
                    </div>
                  </td>
                </tr>
              </table>
            </td>
          </tr>

          <!-- MONITORED STORES STRIP -->
          <tr>
            <td style="padding:14px 28px 20px 28px;">
              <div style="background-color:#f5f3ff;border:1px solid #e9e3ff;border-radius:14px;padding:18px 16px;text-align:center;">
                <p style="margin:0 0 10px 0;font-size:12px;font-weight:700;color:#5b21b6;text-transform:uppercase;letter-spacing:0.05em;">
                  Tiendas monitoreadas en tiempo real
                </p>
                <div>
                  ${storePillsHtml}
                </div>
              </div>
            </td>
          </tr>

          <!-- 3 QUICK STEPS -->
          <tr>
            <td style="padding:8px 28px 24px 28px;">
              <h3 style="margin:0 0 16px 0;font-size:16px;font-weight:800;color:#0f172a;text-align:center;">
                Empieza a ahorrar en 3 pasos simples
              </h3>
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
                <tr>
                  <td style="padding:8px 0;border-bottom:1px solid #f1f5f9;">
                    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
                      <tr>
                        <td width="36" valign="top">
                          <span style="display:inline-block;width:26px;height:26px;line-height:26px;text-align:center;border-radius:999px;background-color:${primary};color:#ffffff;font-size:12px;font-weight:800;">1</span>
                        </td>
                        <td valign="middle" style="font-size:14px;color:#334155;line-height:1.5;">
                          <strong style="color:#0f172a;">Busca tu producto favorito</strong> en <a href="${escapeHtml(websiteUrl)}" style="color:${primary};font-weight:700;text-decoration:none;">oferty.com.co</a> o pregúntale a nuestro asistente IA.
                        </td>
                      </tr>
                    </table>
                  </td>
                </tr>
                <tr>
                  <td style="padding:10px 0;border-bottom:1px solid #f1f5f9;">
                    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
                      <tr>
                        <td width="36" valign="top">
                          <span style="display:inline-block;width:26px;height:26px;line-height:26px;text-align:center;border-radius:999px;background-color:${secondary};color:#ffffff;font-size:12px;font-weight:800;">2</span>
                        </td>
                        <td valign="middle" style="font-size:14px;color:#334155;line-height:1.5;">
                          <strong style="color:#0f172a;">Compara precios e histórico real</strong> entre tiendas oficiales en segundos.
                        </td>
                      </tr>
                    </table>
                  </td>
                </tr>
                <tr>
                  <td style="padding:10px 0 0 0;">
                    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
                      <tr>
                        <td width="36" valign="top">
                          <span style="display:inline-block;width:26px;height:26px;line-height:26px;text-align:center;border-radius:999px;background-color:${accent};color:#ffffff;font-size:12px;font-weight:800;">3</span>
                        </td>
                        <td valign="middle" style="font-size:14px;color:#334155;line-height:1.5;">
                          <strong style="color:#0f172a;">Haz clic en &ldquo;Seguir&rdquo;</strong> y recibe una alerta directa a tu correo cuando el precio baje.
                        </td>
                      </tr>
                    </table>
                  </td>
                </tr>
              </table>
            </td>
          </tr>

          <!-- BOTTOM CTA CARD -->
          <tr>
            <td style="padding:0 28px 30px 28px;">
              <div style="background-color:#faf7ff;border:1px solid #ddd6fe;border-radius:14px;padding:22px 20px;text-align:center;">
                <p style="margin:0 0 6px 0;font-size:16px;font-weight:800;color:#0f172a;">
                  ¿Listo para cazar tu próxima gran oferta?
                </p>
                <p style="margin:0 0 18px 0;font-size:13px;color:#475569;line-height:1.5;">
                  Miles de productos actualizados todos los días en tecnología, hogar, gaming y mucho más.
                </p>
                <a href="${escapeHtml(websiteUrl)}" style="display:inline-block;background-color:${primary};background-image:linear-gradient(135deg, ${primary} 0%, ${secondary} 100%);color:#ffffff;font-size:14px;font-weight:800;text-decoration:none;padding:13px 28px;border-radius:10px;">
                  ${escapeHtml(secondaryCtaText)}
                </a>
              </div>
            </td>
          </tr>

          <!-- DARK BRANDED FOOTER (igual que oferty.com.co) -->
          <tr>
            <td style="background-color:${darkFooter};padding:26px 28px;text-align:center;color:#e2e8f0;">
              <a href="${escapeHtml(websiteUrl)}" style="text-decoration:none;display:inline-block;background-color:#ffffff;padding:6px;border-radius:12px;margin-bottom:12px;">
                <img src="${escapeHtml(logoUrl)}" alt="Oferty" width="52" height="52" style="display:block;width:52px;height:52px;border-radius:8px;border:0;outline:none;text-decoration:none;" />
              </a>
              <p style="margin:0 0 14px 0;font-size:12px;line-height:1.5;color:#cbd5e1;">
                El comparador de precios líder en Colombia · Impulsado por <a href="https://scraperlabs.com.co" style="color:#a78bfa;text-decoration:none;font-weight:600;">ScraperLabs</a>
              </p>
              <p style="margin:0 0 14px 0;font-size:12px;">
                <a href="${escapeHtml(ofertasUrl)}" style="color:#ffffff;text-decoration:none;margin:0 8px;">Ofertas</a>
                <span style="color:#64748b;">·</span>
                <a href="${escapeHtml(websiteUrl.replace(/\/$/, ''))}/blog" style="color:#ffffff;text-decoration:none;margin:0 8px;">Blog</a>
                <span style="color:#64748b;">·</span>
                <a href="${escapeHtml(websiteUrl.replace(/\/$/, ''))}/about" style="color:#ffffff;text-decoration:none;margin:0 8px;">Nosotros</a>
                <span style="color:#64748b;">·</span>
                <a href="${escapeHtml(websiteUrl.replace(/\/$/, ''))}/contact" style="color:#ffffff;text-decoration:none;margin:0 8px;">Contacto</a>
              </p>
              <p style="margin:0 0 12px 0;font-size:12px;">
                <a href="${escapeHtml(instagramUrl)}" style="display:inline-block;background-color:${primary};color:#ffffff;text-decoration:none;font-weight:700;padding:6px 14px;border-radius:999px;margin:3px 4px;">Instagram @oferty_co</a>
                <a href="${escapeHtml(facebookUrl)}" style="display:inline-block;background-color:#1877f2;color:#ffffff;text-decoration:none;font-weight:700;padding:6px 14px;border-radius:999px;margin:3px 4px;">Facebook /ofertyco</a>
                <a href="${escapeHtml(tiktokUrl)}" style="display:inline-block;background-color:#0f172a;border:1px solid #475569;color:#ffffff;text-decoration:none;font-weight:700;padding:6px 14px;border-radius:999px;margin:3px 4px;">TikTok @oferty_co</a>
                <a href="${escapeHtml(twitterUrl)}" style="display:inline-block;background-color:#3f3e3e;color:#ffffff;text-decoration:none;font-weight:700;padding:6px 14px;border-radius:999px;margin:3px 4px;">X @oferty_co</a>
              </p>
              ${unsubscribeHtml}
              <p style="margin:14px 0 0 0;font-size:11px;color:#94a3b8;">
                &copy; ${year} Oferty Colombia. Todos los derechos reservados.
              </p>
            </td>
          </tr>

        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;

  const text = [
    firstName ? `¡Hola ${firstName}, bienvenido a Oferty Colombia!` : '¡Bienvenido a Oferty Colombia!',
    '',
    heroSubheadline,
    '',
    '¿Qué puedes hacer en Oferty?',
    '- Mejores precios en vivo: comparamos Éxito, Alkosto, Falabella, Ktronix, Mercado Libre, Homecenter, Jumbo y más.',
    '- Ofertas y rebajas reales: histórico de precios para filtrar descuentos inflados.',
    '- Alertas de bajada: sigue tus productos favoritos y te avisamos apenas bajen de precio.',
    '- Búsqueda con IA y Asesor de Regalos: describe lo que necesitas o tu presupuesto.',
    '',
    `${primaryCtaText}: ${ofertasUrl}`,
    `Visita Oferty: ${websiteUrl}`,
    unsubscribeUrl ? `\nCancelar suscripción: ${unsubscribeUrl}` : '',
    `\n© ${year} Oferty Colombia — Impulsado por ScraperLabs`
  ]
    .filter(Boolean)
    .join('\n');

  return { subject, html, text };
}

/**
 * Plantilla 5: AgentyLabs — Correo Oficial de Bienvenida (diseño editorial agentylabs.com.co)
 * Paleta oficial: tinta profunda #090d16, índigo #4f46e5, señal naranja #f97316, estado en vivo #10b981.
 * Respaldo legal: ScraperLabs S.A.S.
 */
function renderAgentyLabsWelcome(data = {}, brand) {
  const rawName = String(data.recipientName || data.name || '').trim();
  const firstName = rawName ? rawName.split(/\s+/)[0] : '';
  const greetingName = firstName ? escapeHtml(firstName) : '';

  const primary = brand.primaryColor || '#4f46e5';
  const accent = brand.accentColor || '#f97316';
  const liveGreen = '#10b981';
  const darkInk = '#090d16';
  const websiteUrl = (data.websiteUrl || brand.websiteUrl || 'https://agentylabs.com.co').replace(/\/$/, '');
  const panelUrl = data.ctaUrl || `${websiteUrl}/admin/bots`;
  const demosUrl = data.secondaryCtaUrl || `${websiteUrl}/agentes-ia`;
  const whatsappUrl =
    data.whatsappUrl ||
    'https://wa.me/573219662703?text=Hola%20AgentyLabs%2C%20acabo%20de%20crear%20mi%20cuenta%20y%20quiero%20activar%20mi%20primer%20agente%20IA.';
  const logoUrl =
    brand.logoUrl || 'https://agentylabs.com.co/images/logo-agentylabs-squircle-1024.png';
  const unsubscribeUrl = data.unsubscribeUrl || '';

  const subject =
    data.subject ||
    (firstName
      ? `Bienvenido a AgentyLabs, ${firstName} — activa tu primer agente IA`
      : 'Bienvenido a AgentyLabs — agentes IA y datos estructurados 24/7');

  const preheader =
    data.preheader ||
    'Automatiza atención en WhatsApp y Web, agenda citas sin fricción y obtén datos estructurados en Excel, CSV o JSON.';

  const heroHeadline =
    data.headline ||
    (greetingName
      ? `¡Hola ${greetingName}, bienvenido a AgentyLabs!`
      : '¡Bienvenido a AgentyLabs!');

  const heroSubheadline =
    data.subheadline ||
    'Tu consola ya está lista para desplegar agentes de IA en WhatsApp y Web 24/7, automatizar agendas/pedidos y capturar datos estructurados sin trabajo manual.';

  const primaryCtaText = data.ctaText || 'Ir a mi Panel de Agentes →';
  const secondaryCtaText = data.secondaryCtaText || 'Ver demos interactivas';
  const year = new Date().getFullYear();

  const capabilities = [
    'WhatsApp Cloud API',
    'Chat Web 24/7',
    'Agenda y Citas',
    'Catálogo y Pedidos',
    'RAG Inteligente',
    'Excel · CSV · JSON'
  ];

  const capabilityPillsHtml = capabilities
    .map(
      (cap) =>
        `<span style="display:inline-block;background-color:#ffffff;border:1px solid #e2e8f0;color:#1e293b;font-size:12px;font-weight:700;padding:5px 11px;border-radius:999px;margin:3px;">${escapeHtml(cap)}</span>`
    )
    .join('');

  const unsubscribeHtml = unsubscribeUrl
    ? `<p style="margin:12px 0 0 0;font-size:11px;color:#94a3b8;">
         <a href="${escapeHtml(unsubscribeUrl)}" style="color:#cbd5e1;text-decoration:underline;">Gestionar preferencias o cancelar suscripción</a>
       </p>`
    : '';

  const html = `<!DOCTYPE html>
<html lang="es">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta http-equiv="X-UA-Compatible" content="IE=edge" />
  <title>${escapeHtml(subject)}</title>
</head>
<body style="margin:0;padding:0;background-color:#f1f5f9;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#0f172a;-webkit-font-smoothing:antialiased;">
  <div style="display:none;max-height:0;overflow:hidden;opacity:0;mso-hide:all;">
    ${escapeHtml(preheader)}
  </div>

  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#f1f5f9;padding:28px 12px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:620px;background-color:#ffffff;border-radius:18px;overflow:hidden;border:1px solid #e2e8f0;box-shadow:0 12px 32px rgba(9,13,22,0.08);">

          <!-- TOP BRAND BAR -->
          <tr>
            <td style="background-color:#ffffff;padding:16px 28px;border-bottom:1px solid #f1f5f9;">
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
                <tr>
                  <td align="left" valign="middle">
                    <a href="${escapeHtml(websiteUrl)}" style="text-decoration:none;display:inline-block;">
                      <table role="presentation" cellpadding="0" cellspacing="0" border="0">
                        <tr>
                          <td valign="middle" style="padding-right:10px;">
                            <img src="${escapeHtml(logoUrl)}" alt="AgentyLabs" width="38" height="38" style="display:block;width:38px;height:38px;border-radius:10px;border:0;outline:none;text-decoration:none;" />
                          </td>
                          <td valign="middle">
                            <span style="font-size:18px;font-weight:900;letter-spacing:0.04em;color:${primary};">AGENTY</span><span style="font-size:18px;font-weight:900;letter-spacing:0.04em;color:${accent};">LABS</span>
                          </td>
                        </tr>
                      </table>
                    </a>
                  </td>
                  <td align="right" valign="middle">
                    <span style="display:inline-block;background-color:#ecfdf5;border:1px solid #a7f3d0;color:#047857;font-size:11px;font-weight:700;padding:5px 12px;border-radius:999px;">
                      <span style="color:${liveGreen};">&#9679;</span> Consola Activa
                    </span>
                  </td>
                </tr>
              </table>
            </td>
          </tr>

          <!-- EDITORIAL DARK HERO -->
          <tr>
            <td style="background-color:${darkInk};background-image:linear-gradient(135deg, ${darkInk} 0%, #161b33 60%, #241f56 100%);padding:40px 32px 36px 32px;text-align:center;">
              <div style="display:inline-block;background-color:rgba(79,70,229,0.22);border:1px solid rgba(129,140,248,0.4);color:#c7d2fe;font-size:11px;font-weight:700;letter-spacing:0.08em;text-transform:uppercase;padding:6px 14px;border-radius:999px;margin-bottom:16px;">
                ✨ Bienvenido a AgentyLabs
              </div>
              <h1 style="margin:0 0 12px 0;font-size:28px;line-height:1.22;font-weight:800;color:#ffffff;letter-spacing:-0.02em;">
                ${heroHeadline}
              </h1>
              <p style="margin:0 auto 26px auto;max-width:490px;font-size:15px;line-height:1.62;color:#cbd5e1;">
                ${escapeHtml(heroSubheadline)}
              </p>
              <table role="presentation" cellpadding="0" cellspacing="0" border="0" align="center">
                <tr>
                  <td align="center" style="border-radius:12px;background-color:${primary};">
                    <a href="${escapeHtml(panelUrl)}" style="display:inline-block;padding:14px 28px;font-size:15px;font-weight:800;color:#ffffff;text-decoration:none;border-radius:12px;">
                      ${escapeHtml(primaryCtaText)}
                    </a>
                  </td>
                </tr>
              </table>
              <p style="margin:14px 0 0 0;font-size:12px;color:#94a3b8;">
                <a href="${escapeHtml(demosUrl)}" style="color:#a5b4fc;text-decoration:underline;font-weight:600;">${escapeHtml(secondaryCtaText)}</a>
                &nbsp;&middot;&nbsp; Respaldo legal ScraperLabs S.A.S.
              </p>
            </td>
          </tr>

          <!-- 2x2 CAPABILITIES GRID -->
          <tr>
            <td style="padding:32px 28px 14px 28px;">
              <p style="margin:0 0 6px 0;font-size:11px;font-weight:800;letter-spacing:0.08em;text-transform:uppercase;color:${accent};text-align:center;">
                ¿QUÉ PUEDES AUTOMATIZAR DESDE HOY?
              </p>
              <h2 style="margin:0 0 22px 0;font-size:20px;line-height:1.3;font-weight:800;color:#0f172a;text-align:center;">
                Tu operación con IA, sin fricción ni tareas manuales
              </h2>

              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
                <tr>
                  <td width="50%" valign="top" style="padding:0 6px 12px 0;">
                    <div style="background-color:#eef2ff;border:1px solid #e0e7ff;border-radius:14px;padding:18px 16px;">
                      <div style="display:inline-block;background-color:#e0e7ff;color:${primary};font-size:16px;width:34px;height:34px;line-height:34px;text-align:center;border-radius:10px;margin-bottom:10px;">🤖</div>
                      <h3 style="margin:0 0 6px 0;font-size:14px;font-weight:800;color:#0f172a;">Agentes IA 24/7</h3>
                      <p style="margin:0;font-size:13px;line-height:1.5;color:#475569;">
                        Atiende clientes en WhatsApp y Web con flujos híbridos deterministas (0 tokens) + IA generativa.
                      </p>
                    </div>
                  </td>
                  <td width="50%" valign="top" style="padding:0 0 12px 6px;">
                    <div style="background-color:#fff7ed;border:1px solid #ffedd5;border-radius:14px;padding:18px 16px;">
                      <div style="display:inline-block;background-color:#ffedd5;color:${accent};font-size:16px;width:34px;height:34px;line-height:34px;text-align:center;border-radius:10px;margin-bottom:10px;">📅</div>
                      <h3 style="margin:0 0 6px 0;font-size:14px;font-weight:800;color:#0f172a;">Agenda y Pedidos</h3>
                      <p style="margin:0;font-size:13px;line-height:1.5;color:#475569;">
                        Confirma citas sin dobles reservas, toma pedidos desde tu catálogo y envía seguimiento automático.
                      </p>
                    </div>
                  </td>
                </tr>
                <tr>
                  <td width="50%" valign="top" style="padding:0 6px 0 0;">
                    <div style="background-color:#ecfdf5;border:1px solid #d1fae5;border-radius:14px;padding:18px 16px;">
                      <div style="display:inline-block;background-color:#d1fae5;color:#047857;font-size:16px;width:34px;height:34px;line-height:34px;text-align:center;border-radius:10px;margin-bottom:10px;">📊</div>
                      <h3 style="margin:0 0 6px 0;font-size:14px;font-weight:800;color:#0f172a;">Datos Estructurados</h3>
                      <p style="margin:0;font-size:13px;line-height:1.5;color:#475569;">
                        Monitoreo competitivo y entrega limpia en Excel, CSV, JSON o Webhook listos para tu equipo.
                      </p>
                    </div>
                  </td>
                  <td width="50%" valign="top" style="padding:0 0 0 6px;">
                    <div style="background-color:#f8fafc;border:1px solid #e2e8f0;border-radius:14px;padding:18px 16px;">
                      <div style="display:inline-block;background-color:#e2e8f0;color:#0f172a;font-size:16px;width:34px;height:34px;line-height:34px;text-align:center;border-radius:10px;margin-bottom:10px;">🛡️</div>
                      <h3 style="margin:0 0 6px 0;font-size:14px;font-weight:800;color:#0f172a;">Control Human-in-the-Loop</h3>
                      <p style="margin:0;font-size:13px;line-height:1.5;color:#475569;">
                        Supervisa conversaciones en vivo e interviene cuando quieras desde computador o celular.
                      </p>
                    </div>
                  </td>
                </tr>
              </table>
            </td>
          </tr>

          <!-- 3-STEP QUICKSTART -->
          <tr>
            <td style="padding:14px 28px 20px 28px;">
              <div style="background-color:#f8fafc;border:1px solid #e2e8f0;border-radius:14px;padding:20px 20px;">
                <p style="margin:0 0 12px 0;font-size:12px;font-weight:800;letter-spacing:0.06em;text-transform:uppercase;color:${primary};">
                  Arranca en 3 pasos
                </p>
                <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="font-size:13px;line-height:1.55;color:#334155;">
                  <tr>
                    <td width="28" valign="top" style="font-weight:800;color:${primary};padding-bottom:8px;">01.</td>
                    <td valign="top" style="padding-bottom:8px;"><strong>Crea tu agente:</strong> elige plantilla de servicios, citas o catálogo desde tu panel.</td>
                  </tr>
                  <tr>
                    <td width="28" valign="top" style="font-weight:800;color:${primary};padding-bottom:8px;">02.</td>
                    <td valign="top" style="padding-bottom:8px;"><strong>Entrena con tus datos:</strong> carga preguntas frecuentes, horarios, productos o tu sitio web.</td>
                  </tr>
                  <tr>
                    <td width="28" valign="top" style="font-weight:800;color:${primary};">03.</td>
                    <td valign="top"><strong>Conecta tus canales:</strong> activa el widget Web o WhatsApp Cloud API y mide cada lead.</td>
                  </tr>
                </table>
              </div>
            </td>
          </tr>

          <!-- CAPABILITIES PILLS -->
          <tr>
            <td style="padding:0 28px 24px 28px;text-align:center;">
              <div style="padding:12px 14px;background-color:#f8fafc;border-radius:12px;border:1px dashed #cbd5e1;">
                ${capabilityPillsHtml}
              </div>
            </td>
          </tr>

          <!-- SUPPORT CTA -->
          <tr>
            <td style="padding:0 28px 28px 28px;text-align:center;">
              <p style="margin:0 0 12px 0;font-size:13px;color:#475569;">
                ¿Quieres acompañamiento personalizado para configurar tu primer agente?
              </p>
              <a href="${escapeHtml(whatsappUrl)}" style="display:inline-block;background-color:${liveGreen};color:#ffffff;font-size:13px;font-weight:800;text-decoration:none;padding:11px 22px;border-radius:10px;">
                Hablar con soporte por WhatsApp
              </a>
            </td>
          </tr>

          <!-- FOOTER -->
          <tr>
            <td style="background-color:${darkInk};padding:22px 28px;text-align:center;">
              <p style="margin:0 0 8px 0;font-size:12px;color:#cbd5e1;">
                <a href="${escapeHtml(websiteUrl)}" style="color:#ffffff;text-decoration:none;font-weight:700;">agentylabs.com.co</a>
                &nbsp;&middot;&nbsp;
                <a href="${escapeHtml(`${websiteUrl}/precios`)}" style="color:#94a3b8;text-decoration:none;">Planes</a>
                &nbsp;&middot;&nbsp;
                <a href="${escapeHtml(`${websiteUrl}/privacidad`)}" style="color:#94a3b8;text-decoration:none;">Privacidad</a>
                &nbsp;&middot;&nbsp;
                <a href="${escapeHtml(`${websiteUrl}/terminos`)}" style="color:#94a3b8;text-decoration:none;">Términos</a>
              </p>
              <p style="margin:0;font-size:11px;line-height:1.5;color:#94a3b8;">
                ${escapeHtml(brand.footerText || 'Notificación automática enviada por AgentyLabs, operado legalmente por ScraperLabs S.A.S.')}
              </p>
              ${unsubscribeHtml}
              <p style="margin:10px 0 0 0;font-size:11px;color:#64748b;">
                &copy; ${year} AgentyLabs &mdash; ScraperLabs S.A.S. &middot; Colombia
              </p>
            </td>
          </tr>

        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;

  const text = [
    firstName ? `¡Hola ${firstName}, bienvenido a AgentyLabs!` : '¡Bienvenido a AgentyLabs!',
    '',
    heroSubheadline,
    '',
    '¿Qué puedes automatizar desde hoy?',
    '- Agentes IA 24/7 en WhatsApp y Web (flujos híbridos 0 tokens + IA).',
    '- Agenda de citas sin dobles reservas y catálogo con pedidos.',
    '- Datos estructurados en Excel, CSV, JSON o Webhook.',
    '- Control Human-in-the-Loop en vivo desde web o celular.',
    '',
    'Arranca en 3 pasos:',
    '01. Crea tu agente desde tu panel.',
    '02. Entrena con tu catálogo, servicios o sitio web.',
    '03. Conecta el widget Web o WhatsApp Cloud API.',
    '',
    `${primaryCtaText}: ${panelUrl}`,
    `${secondaryCtaText}: ${demosUrl}`,
    `Soporte WhatsApp: ${whatsappUrl}`,
    unsubscribeUrl ? `\nGestionar preferencias: ${unsubscribeUrl}` : '',
    `\n© ${year} AgentyLabs — Operado legalmente por ScraperLabs S.A.S.`
  ]
    .filter(Boolean)
    .join('\n');

  return { subject, html, text };
}

const TEMPLATE_REGISTRY = {
  'agentylabs-welcome': {
    name: 'AgentyLabs — Correo Oficial de Bienvenida (Diseño Editorial)',
    defaultBrand: 'agentylabs',
    render: renderAgentyLabsWelcome
  },
  'oferty-welcome': {
    name: 'Oferty — Campaña de Bienvenida (Diseño Oficial)',
    defaultBrand: 'oferty',
    render: renderOfertyWelcome
  },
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
