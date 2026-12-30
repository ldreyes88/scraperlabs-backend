// src/services/EmailCampaignService.js
const { dynamoDB, TABLES } = require('../config/database');
const { ScanCommand } = require('@aws-sdk/lib-dynamodb');
const EmailCampaignRepository = require('../repositories/EmailCampaignRepository');
const EmailSuppressionRepository = require('../repositories/EmailSuppressionRepository');
const ClientRepository = require('../repositories/ClientRepository');
const UserRepository = require('../repositories/UserRepository');
const EmailService = require('./EmailService');
const { DEFAULT_BRANDS, getBrandProfile } = require('../templates/email/brands');
const { renderEmailTemplate } = require('../templates/email/templates');
const { nowColombiaISO } = require('../utils/time');

const EMAIL_REGEX = /^[a-z0-9._%+-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i;

function stripHtmlToText(html = '') {
  return String(html || '')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<\/(p|div|h1|h2|h3|h4|tr|li|br)>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function interpolateTemplate(str = '', vars = {}) {
  return String(str || '').replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_, key) => {
    const value = vars[key];
    return value !== undefined && value !== null ? String(value) : '';
  });
}

function parseManualRecipients(raw) {
  if (!raw) return [];
  if (Array.isArray(raw)) {
    return raw
      .map((item) => {
        if (typeof item === 'string') return { email: item.trim().toLowerCase(), name: '' };
        return {
          email: String(item?.email || item?.to || '').trim().toLowerCase(),
          name: String(item?.name || item?.recipientName || '').trim()
        };
      })
      .filter((r) => EMAIL_REGEX.test(r.email));
  }

  const lines = String(raw)
    .split(/[\n;]+/)
    .map((l) => l.trim())
    .filter(Boolean);

  const parsed = [];
  for (const line of lines) {
    // Formato "Nombre <correo@dominio.com>"
    const angleMatch = line.match(/^(.*)<([^>]+)>$/);
    if (angleMatch) {
      const name = angleMatch[1].replace(/["']/g, '').trim();
      const email = angleMatch[2].trim().toLowerCase();
      if (EMAIL_REGEX.test(email)) {
        parsed.push({ email, name });
        continue;
      }
    }

    // Formato "correo@dominio.com, Nombre" o "Nombre, correo@dominio.com"
    if (line.includes(',')) {
      const parts = line.split(',').map((p) => p.trim());
      const emailPart = parts.find((p) => EMAIL_REGEX.test(p.toLowerCase()));
      const namePart = parts.find((p) => p !== emailPart) || '';
      if (emailPart) {
        parsed.push({ email: emailPart.toLowerCase(), name: namePart });
        continue;
      }
    }

    // Formato simple "correo@dominio.com"
    const lower = line.toLowerCase();
    if (EMAIL_REGEX.test(lower)) {
      parsed.push({ email: lower, name: '' });
    }
  }

  return parsed;
}

class EmailCampaignService {
  constructor() {
    this.userRepository = new UserRepository();
  }

  /**
   * Lista todas las empresas gestionadas (perfiles base + clientes en DynamoDB ScraperLab-Clients)
   */
  async listManagedCompanies() {
    const map = new Map();

    // 1. Marcas base (Oferty, Influenty, ScraperLabs)
    for (const key of Object.keys(DEFAULT_BRANDS)) {
      const profile = getBrandProfile(key);
      map.set(key, {
        ...profile,
        source: 'default',
        defaultAudienceSource: key === 'oferty' ? 'oferty_users' : 'client_users'
      });
    }

    // 2. Clientes gestionados en DynamoDB
    try {
      const clients = await ClientRepository.getAllClients();
      for (const client of clients || []) {
        const id = EmailCampaignRepository.normalizeBrandId(client.clientId);
        if (!id) continue;
        const existing = map.get(id);
        const mergedProfile = getBrandProfile(id, {
          name: client.name || existing?.name || client.clientId,
          ...(client.emailConfig || {})
        });
        map.set(id, {
          ...mergedProfile,
          brandId: id,
          clientId: client.clientId,
          isActive: client.isActive !== false,
          allowedUsersCount: Array.isArray(client.allowedUsers) ? client.allowedUsers.length : 0,
          source: existing ? 'default+client' : 'client',
          defaultAudienceSource: id === 'oferty' ? 'oferty_users' : 'client_users'
        });
      }
    } catch (err) {
      console.warn('[EmailCampaignService] No se pudieron cargar clientes de DynamoDB:', err.message);
    }

    return Array.from(map.values());
  }

  async listCampaigns(brandId = null) {
    return EmailCampaignRepository.listCampaigns(brandId);
  }

  async getCampaign(brandId, campaignId) {
    const campaign = await EmailCampaignRepository.getCampaign(brandId, campaignId);
    if (!campaign) return null;
    const deliveries = await EmailCampaignRepository.listDeliveries(campaignId, 50);
    return { ...campaign, recentDeliveries: deliveries };
  }

  async createCampaign(payload = {}) {
    if (!payload.brandId) {
      throw new Error('El campo "brandId" (empresa) es requerido');
    }
    if (!payload.name || !String(payload.name).trim()) {
      throw new Error('El campo "name" (nombre de la campaña) es requerido');
    }

    const brandId = EmailCampaignRepository.normalizeBrandId(payload.brandId);
    let campaignId = payload.campaignId
      ? EmailCampaignRepository.slugifyCampaignId(payload.campaignId)
      : EmailCampaignRepository.slugifyCampaignId(`${brandId}-${payload.name}`);

    if (!campaignId) {
      campaignId = `${brandId}-camp-${Date.now()}`;
    }

    // Evitar colisiones accidentales si ya existe una campaña con el mismo slug
    const existing = await EmailCampaignRepository.getCampaign(brandId, campaignId);
    if (existing && !payload.overwrite) {
      campaignId = `${campaignId}-${Date.now().toString().slice(-4)}`;
    }

    return EmailCampaignRepository.saveCampaign({
      ...payload,
      brandId,
      campaignId
    });
  }

  async updateCampaign(brandId, campaignId, updates = {}) {
    const existing = await EmailCampaignRepository.getCampaign(brandId, campaignId);
    if (!existing) {
      throw new Error(`Campaña "${campaignId}" no encontrada para la empresa "${brandId}"`);
    }

    return EmailCampaignRepository.saveCampaign({
      ...existing,
      ...updates,
      brandId: existing.brandId,
      campaignId: existing.campaignId,
      stats: existing.stats,
      createdAt: existing.createdAt
    });
  }

  async deleteCampaign(brandId, campaignId) {
    return EmailCampaignRepository.deleteCampaign(brandId, campaignId);
  }

  /**
   * Crea (idempotente) la campaña oficial "Campaña de bienvenida a Oferty"
   */
  async seedOfertyWelcomeCampaign() {
    const brandId = 'oferty';
    const campaignId = 'oferty-bienvenida';
    const existing = await EmailCampaignRepository.getCampaign(brandId, campaignId);
    if (existing) {
      return { created: false, campaign: existing };
    }

    const campaign = await EmailCampaignRepository.saveCampaign({
      brandId,
      campaignId,
      name: 'Campaña de bienvenida a Oferty',
      description:
        'Correo oficial de bienvenida a Oferty Colombia para usuarios nuevos y antiguos a los que aún no se les ha enviado.',
      subject: 'Bienvenido a Oferty Colombia — compara precios en tiempo real',
      preheader:
        'Compara precios en tiempo real en Éxito, Alkosto, Falabella, Ktronix y Mercado Libre. Activa alertas y ahorra de verdad.',
      templateType: 'built_in',
      builtInTemplate: 'oferty-welcome',
      templateData: {
        ctaUrl: 'https://oferty.com.co/ofertas',
        ctaText: 'Explorar Ofertas Hoy →',
        secondaryCtaText: 'Buscar mi primera oferta'
      },
      audienceSource: 'oferty_users',
      audienceMode: 'all_pending',
      autoSendToNewUsers: false,
      status: 'draft',
      unsubscribeUrl: 'https://oferty.com.co/alertas/unsubscribe'
    });

    return { created: true, campaign };
  }

  /**
   * Crea (idempotente) la campaña oficial "Campaña de bienvenida a AgentyLabs"
   */
  async seedAgentyLabsWelcomeCampaign() {
    const brandId = 'agentylabs';
    const campaignId = 'agentylabs-bienvenida';
    const existing = await EmailCampaignRepository.getCampaign(brandId, campaignId);
    if (existing) {
      return { created: false, campaign: existing };
    }

    const campaign = await EmailCampaignRepository.saveCampaign({
      brandId,
      campaignId,
      name: 'Campaña de bienvenida a AgentyLabs',
      description:
        'Correo oficial de bienvenida de AgentyLabs (ScraperLabs S.A.S.) para usuarios nuevos y clientes que activan su consola.',
      subject: 'Bienvenido a AgentyLabs — activa tu primer agente IA',
      preheader:
        'Automatiza atención en WhatsApp y Web, agenda citas sin fricción y obtén datos estructurados en Excel, CSV o JSON.',
      templateType: 'built_in',
      builtInTemplate: 'agentylabs-welcome',
      templateData: {
        ctaUrl: 'https://agentylabs.com.co/admin/bots',
        ctaText: 'Ir a mi Panel de Agentes →',
        secondaryCtaUrl: 'https://agentylabs.com.co/agentes-ia',
        secondaryCtaText: 'Ver demos interactivas'
      },
      audienceSource: 'client_users',
      audienceMode: 'all_pending',
      autoSendToNewUsers: false,
      status: 'draft',
      unsubscribeUrl: 'https://agentylabs.com.co/contacto'
    });

    return { created: true, campaign };
  }

  /**
   * Renderiza una campaña (borrador o guardada) para vista previa o envío real
   */
  async renderCampaign(campaign, recipient = {}) {
    const brand = await EmailService.resolveBrand(campaign.brandId || 'scraperlabs');
    const recipientName = String(recipient.name || recipient.recipientName || '').trim();
    const firstName = recipientName ? recipientName.split(/\s+/)[0] : '';
    const recipientEmail = String(recipient.email || recipient.to || '').trim().toLowerCase();
    const unsubscribeUrl = recipient.unsubscribeUrl || campaign.unsubscribeUrl || '';

    const vars = {
      name: firstName || 'amigo',
      fullName: recipientName || 'amigo',
      recipientName: firstName,
      email: recipientEmail,
      brandName: brand.name,
      websiteUrl: brand.websiteUrl,
      unsubscribeUrl,
      year: String(new Date().getFullYear())
    };

    if (campaign.templateType === 'custom_html' && campaign.htmlContent) {
      const subject = interpolateTemplate(campaign.subject || campaign.name || `Mensaje de ${brand.name}`, vars);
      const html = interpolateTemplate(campaign.htmlContent, vars);
      const text = campaign.textContent
        ? interpolateTemplate(campaign.textContent, vars)
        : stripHtmlToText(html);
      return { subject, html, text, brand };
    }

    const templateId = campaign.builtInTemplate || 'generic';
    const mergedData = {
      ...(campaign.templateData || {}),
      ...(campaign.subject ? { subject: interpolateTemplate(campaign.subject, vars) } : {}),
      ...(campaign.preheader ? { preheader: interpolateTemplate(campaign.preheader, vars) } : {}),
      ...(recipientName ? { recipientName } : {}),
      ...(recipientEmail ? { email: recipientEmail } : {}),
      ...(unsubscribeUrl ? { unsubscribeUrl } : {})
    };

    const rendered = renderEmailTemplate(templateId, mergedData, brand);
    return { ...rendered, brand };
  }

  /**
   * Obtiene los usuarios reales de Oferty desde DynamoDB (Oferty-Users)
   */
  async fetchOfertyUsers() {
    const users = [];
    try {
      let lastKey;
      do {
        const res = await dynamoDB.send(
          new ScanCommand({
            TableName: TABLES.OFERTY_USERS,
            ExclusiveStartKey: lastKey
          })
        );
        for (const item of res.Items || []) {
          const rawEmail = String(item.email || '').trim().toLowerCase();
          if (
            !rawEmail ||
            rawEmail.includes('#') ||
            !EMAIL_REGEX.test(rawEmail)
          ) {
            continue;
          }
          const name = String(
            item.name || item.displayName || item.fullName || item.firstName || item.given_name || ''
          ).trim();
          users.push({
            email: rawEmail,
            name,
            createdAt: item.createdAt || item.created_at || null
          });
        }
        lastKey = res.LastEvaluatedKey;
      } while (lastKey);
    } catch (error) {
      if (error.name === 'ResourceNotFoundException' || error.name === 'AccessDeniedException') {
        console.warn(`[EmailCampaignService] No se pudo leer ${TABLES.OFERTY_USERS}:`, error.message);
        return [];
      }
      throw error;
    }
    return users;
  }

  /**
   * Obtiene los usuarios asociados a un cliente/empresa en ScraperLabs
   */
  async fetchClientUsers(brandId) {
    const normalizedBrand = EmailCampaignRepository.normalizeBrandId(brandId);
    const byEmail = new Map();

    // 1. allowedUsers del cliente en ScraperLab-Clients
    try {
      const client = await ClientRepository.getClientById(normalizedBrand);
      if (client && Array.isArray(client.allowedUsers)) {
        for (const rawEmail of client.allowedUsers) {
          const email = String(rawEmail || '').trim().toLowerCase();
          if (EMAIL_REGEX.test(email)) {
            byEmail.set(email, { email, name: '', createdAt: null });
          }
        }
      }
    } catch (_) {
      // Ignorar si no existe el cliente
    }

    // 2. Usuarios de ScraperLab-Users que pertenezcan a la empresa (o todos los activos si es scraperlabs)
    try {
      const { users } = await this.userRepository.listUsers({ limit: 5000, filterByStatus: true });
      for (const user of users || []) {
        const email = String(user.email || '').trim().toLowerCase();
        if (!EMAIL_REGEX.test(email)) continue;
        const clientIds = Array.isArray(user.clientIds)
          ? user.clientIds.map((c) => EmailCampaignRepository.normalizeBrandId(c))
          : [];
        if (normalizedBrand === 'scraperlabs' || clientIds.includes(normalizedBrand)) {
          byEmail.set(email, {
            email,
            name: String(user.metadata?.name || user.name || '').trim(),
            createdAt: user.createdAt || null
          });
        }
      }
    } catch (err) {
      console.warn('[EmailCampaignService] Error listando usuarios de ScraperLabs:', err.message);
    }

    return Array.from(byEmail.values());
  }

  /**
   * Resuelve la audiencia pendiente de una campaña (excluyendo ya enviados y suprimidos)
   */
  async resolveAudience(campaign, manualRecipientsOverride = null) {
    let rawRecipients = [];

    if (manualRecipientsOverride) {
      rawRecipients = parseManualRecipients(manualRecipientsOverride);
    } else if (campaign.audienceSource === 'oferty_users') {
      rawRecipients = await this.fetchOfertyUsers();
    } else if (campaign.audienceSource === 'manual') {
      rawRecipients = parseManualRecipients(campaign.manualRecipients);
    } else {
      rawRecipients = await this.fetchClientUsers(campaign.brandId);
    }

    // Deduplicar por correo normalizado
    const uniqueMap = new Map();
    for (const r of rawRecipients) {
      const email = EmailCampaignRepository.normalizeEmail(r.email);
      if (!EMAIL_REGEX.test(email)) continue;
      if (!uniqueMap.has(email) || (!uniqueMap.get(email).name && r.name)) {
        uniqueMap.set(email, {
          email,
          name: r.name || '',
          createdAt: r.createdAt || null
        });
      }
    }

    const uniqueRecipients = Array.from(uniqueMap.values());
    const sentSet = await EmailCampaignRepository.getSentEmailsSet(campaign.campaignId);

    const pendingRecipients = [];
    let alreadySentCount = 0;
    let suppressedCount = 0;

    for (const recipient of uniqueRecipients) {
      if (sentSet.has(recipient.email)) {
        alreadySentCount++;
        continue;
      }

      const supCheck = await EmailSuppressionRepository.isSuppressed(recipient.email, campaign.brandId);
      if (supCheck.suppressed) {
        suppressedCount++;
        continue;
      }

      pendingRecipients.push(recipient);
    }

    return {
      audienceSource: manualRecipientsOverride ? 'manual_override' : campaign.audienceSource,
      totalAudience: uniqueRecipients.length,
      alreadySentCount,
      suppressedCount,
      pendingCount: pendingRecipients.length,
      pendingSample: pendingRecipients.slice(0, 25),
      pendingRecipients
    };
  }

  /**
   * Envía un correo de prueba de la campaña (NO marca al destinatario como enviado en el historial)
   */
  async sendTest(brandId, campaignId, { to, recipientName = 'Luis', provider } = {}) {
    const campaign = await EmailCampaignRepository.getCampaign(brandId, campaignId);
    if (!campaign) {
      throw new Error(`Campaña "${campaignId}" no encontrada para "${brandId}"`);
    }

    const rendered = await this.renderCampaign(campaign, {
      email: to,
      name: recipientName
    });

    return EmailService.sendEmail({
      brandId: campaign.brandId,
      to,
      subject: `[PRUEBA] ${rendered.subject}`,
      html: rendered.html,
      text: rendered.text,
      unsubscribeUrl: campaign.unsubscribeUrl || undefined,
      provider: provider || campaign.provider || undefined,
      tags: {
        campaign: campaign.campaignId,
        mode: 'test'
      }
    });
  }

  /**
   * Ejecuta el envío de la campaña únicamente a destinatarios pendientes (nuevos o antiguos sin envío previo)
   */
  async dispatchCampaign(
    brandId,
    campaignId,
    { limit = 100, dryRun = false, provider, manualRecipientsOverride = null } = {}
  ) {
    const campaign = await EmailCampaignRepository.getCampaign(brandId, campaignId);
    if (!campaign) {
      throw new Error(`Campaña "${campaignId}" no encontrada para "${brandId}"`);
    }

    const audience = await this.resolveAudience(campaign, manualRecipientsOverride);

    if (dryRun) {
      return {
        dryRun: true,
        campaignId: campaign.campaignId,
        brandId: campaign.brandId,
        totalAudience: audience.totalAudience,
        alreadySentCount: audience.alreadySentCount,
        suppressedCount: audience.suppressedCount,
        pendingCount: audience.pendingCount,
        pendingSample: audience.pendingSample
      };
    }

    const maxToSend = Math.max(1, Math.min(Number(limit) || 100, 500));
    const batch = audience.pendingRecipients.slice(0, maxToSend);

    let sent = 0;
    let failed = 0;
    let suppressed = 0;
    const results = [];
    const chunkSize = 8;

    for (let i = 0; i < batch.length; i += chunkSize) {
      const chunk = batch.slice(i, i + chunkSize);

      const chunkResults = await Promise.all(
        chunk.map(async (recipient) => {
          try {
            const rendered = await this.renderCampaign(campaign, recipient);
            const res = await EmailService.sendEmail({
              brandId: campaign.brandId,
              to: recipient.email,
              subject: rendered.subject,
              html: rendered.html,
              text: rendered.text,
              unsubscribeUrl: campaign.unsubscribeUrl || undefined,
              provider: provider || campaign.provider || undefined,
              tags: {
                campaign: campaign.campaignId,
                brand: campaign.brandId
              }
            });

            if (res.skipped) {
              suppressed++;
              await EmailCampaignRepository.recordDelivery({
                campaignId: campaign.campaignId,
                brandId: campaign.brandId,
                email: recipient.email,
                recipientName: recipient.name,
                status: 'suppressed',
                error: res.reason || 'SUPPRESSED'
              });
              return { email: recipient.email, status: 'suppressed', reason: res.reason };
            }

            sent++;
            await EmailCampaignRepository.recordDelivery({
              campaignId: campaign.campaignId,
              brandId: campaign.brandId,
              email: recipient.email,
              recipientName: recipient.name,
              status: 'sent',
              messageId: res.messageId,
              provider: res.provider
            });
            return { email: recipient.email, status: 'sent', messageId: res.messageId, provider: res.provider };
          } catch (error) {
            failed++;
            await EmailCampaignRepository.recordDelivery({
              campaignId: campaign.campaignId,
              brandId: campaign.brandId,
              email: recipient.email,
              recipientName: recipient.name,
              status: 'failed',
              error: error.message
            });
            return { email: recipient.email, status: 'failed', error: error.message };
          }
        })
      );

      results.push(...chunkResults);
    }

    const prevStats = campaign.stats || {};
    const nextStats = {
      totalSent: Number(prevStats.totalSent || 0) + sent,
      totalFailed: Number(prevStats.totalFailed || 0) + failed,
      totalSuppressed: Number(prevStats.totalSuppressed || 0) + suppressed,
      totalSkippedAlreadySent: audience.alreadySentCount,
      lastRunAt: nowColombiaISO()
    };

    await EmailCampaignRepository.updateStats(campaign.brandId, campaign.campaignId, nextStats);

    return {
      dryRun: false,
      campaignId: campaign.campaignId,
      brandId: campaign.brandId,
      totalAudience: audience.totalAudience,
      alreadySentCount: audience.alreadySentCount,
      suppressedInAudience: audience.suppressedCount,
      remainingPending: Math.max(0, audience.pendingCount - batch.length),
      attempted: batch.length,
      sent,
      failed,
      suppressed,
      stats: nextStats,
      results: results.slice(0, 50)
    };
  }

  /**
   * Procesa automáticamente campañas activas con autoSendToNewUsers=true
   * o con fecha programada (scheduledAt <= ahora) — invocado desde scheduler.js.
   * Siempre envía exactamente la plantilla guardada en la campaña y omite usuarios ya enviados.
   */
  async processAutoCampaigns(limitPerCampaign = 50) {
    const campaigns = await EmailCampaignRepository.listCampaigns();
    const nowMs = Date.now();
    const dueCampaigns = campaigns.filter((c) => {
      if (c.status !== 'active') return false;
      if (c.autoSendToNewUsers === true) return true;
      if (c.scheduledAt) {
        const scheduledMs = Date.parse(c.scheduledAt);
        if (Number.isFinite(scheduledMs) && scheduledMs <= nowMs) {
          return true;
        }
      }
      return false;
    });

    const summary = {
      checkedCampaigns: dueCampaigns.length,
      totalSent: 0,
      details: []
    };

    for (const campaign of dueCampaigns) {
      try {
        const res = await this.dispatchCampaign(campaign.brandId, campaign.campaignId, {
          limit: limitPerCampaign,
          dryRun: false
        });
        summary.totalSent += res.sent;
        summary.details.push({
          brandId: campaign.brandId,
          campaignId: campaign.campaignId,
          sent: res.sent,
          failed: res.failed,
          remainingPending: res.remainingPending
        });

        // Si era una campaña programada puntual (sin autoSendToNewUsers) y ya no quedan pendientes, marcar como completada
        if (campaign.scheduledAt && !campaign.autoSendToNewUsers && res.remainingPending === 0) {
          await EmailCampaignRepository.saveCampaign({
            ...campaign,
            status: 'completed',
            stats: res.stats || campaign.stats
          });
        }
      } catch (err) {
        console.error(
          `[EmailCampaignService] Error en auto-campaña ${campaign.brandId}/${campaign.campaignId}:`,
          err.message
        );
        summary.details.push({
          brandId: campaign.brandId,
          campaignId: campaign.campaignId,
          error: err.message
        });
      }
    }

    return summary;
  }
}

module.exports = new EmailCampaignService();
