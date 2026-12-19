// src/templates/email/baseLayout.js
/**
 * Layout HTML responsivo y compatible con Gmail, Outlook y Apple Mail.
 * Todos los estilos están en línea (inlined) para máxima entregabilidad.
 */

function escapeHtml(value = '') {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function renderBaseLayout({
  brand,
  preheader = '',
  title = '',
  bodyHtml = '',
  unsubscribeUrl = ''
}) {
  const safePreheader = escapeHtml(preheader || title);
  const safeBrandName = escapeHtml(brand.name);
  const safeTagline = escapeHtml(brand.tagline || '');
  const safeFooter = escapeHtml(brand.footerText || '');
  const primaryColor = brand.primaryColor || '#4f46e5';

  const headerBrandHtml = brand.logoUrl
    ? `<img src="${escapeHtml(brand.logoUrl)}" alt="${safeBrandName}" height="32" style="display:block;height:32px;border:0;outline:none;text-decoration:none;" />`
    : `<span style="font-size:20px;font-weight:800;letter-spacing:-0.02em;color:#ffffff;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">${safeBrandName}</span>`;

  const unsubscribeHtml = unsubscribeUrl
    ? `<p style="margin:10px 0 0 0;font-size:12px;color:#94a3b8;">
         <a href="${escapeHtml(unsubscribeUrl)}" style="color:#64748b;text-decoration:underline;">Cancelar suscripción o gestionar alertas</a>
       </p>`
    : '';

  return `<!DOCTYPE html>
<html lang="es">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta http-equiv="X-UA-Compatible" content="IE=edge" />
  <title>${escapeHtml(title || brand.name)}</title>
</head>
<body style="margin:0;padding:0;background-color:#f1f5f9;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#0f172a;-webkit-font-smoothing:antialiased;">
  <!-- Preheader oculto para vista previa en bandeja de entrada -->
  <div style="display:none;max-height:0;overflow:hidden;opacity:0;mso-hide:all;">
    ${safePreheader}
  </div>

  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#f1f5f9;padding:24px 12px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:600px;background-color:#ffffff;border-radius:12px;overflow:hidden;border:1px solid #e2e8f0;">
          <!-- Header -->
          <tr>
            <td style="background-color:${primaryColor};padding:22px 28px;">
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
                <tr>
                  <td align="left">
                    <a href="${escapeHtml(brand.websiteUrl || '#')}" style="text-decoration:none;color:#ffffff;">
                      ${headerBrandHtml}
                    </a>
                  </td>
                  <td align="right" style="font-size:12px;color:rgba(255,255,255,0.85);">
                    ${safeTagline}
                  </td>
                </tr>
              </table>
            </td>
          </tr>

          <!-- Content -->
          <tr>
            <td style="padding:28px 28px 24px 28px;">
              ${bodyHtml}
            </td>
          </tr>

          <!-- Footer -->
          <tr>
            <td style="background-color:#f8fafc;padding:20px 28px;border-top:1px solid #e2e8f0;text-align:center;">
              <p style="margin:0;font-size:12px;line-height:1.5;color:#64748b;">
                ${safeFooter}
              </p>
              ${unsubscribeHtml}
              <p style="margin:10px 0 0 0;font-size:11px;color:#94a3b8;">
                &copy; ${new Date().getFullYear()} ${safeBrandName}. Todos los derechos reservados.
              </p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

module.exports = {
  escapeHtml,
  renderBaseLayout
};
