const { dynamoDB, TABLES } = require('../config/database');
const { GetCommand, PutCommand, UpdateCommand } = require('@aws-sdk/lib-dynamodb');
const ProcessRepository = require('../repositories/ProcessRepository');
const DomainConfigService = require('./DomainConfigService');

// Cache en memoria por sitio para responder en < 15ms
const siteDashboardCache = new Map();
const DASHBOARD_CACHE_TTL_MS = 2 * 60 * 1000; // 2 minutos

// Deduplicación en memoria para visitantes e IPs
const seenVisitorsMemory = new Set();
const seenIPsMemory = new Set();

function dayKey(ts = Date.now()) {
  const d = new Date(ts);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

class AnalyticsService {
  /**
   * Registra un evento de telemetría multi-tenant (vistas, visitantes, clics, búsquedas)
   */
  static async trackEvent({ siteId = 'scraperlabs', eventType, page, visitorId, ip, referrer, userAgent, searchQuery, metadata = {} }) {
    const cleanSite = (siteId || 'scraperlabs').toLowerCase().trim();
    const now = Date.now();
    const day = dayKey(now);
    const month = day.slice(0, 7); // YYYY-MM
    const ttl48h = Math.floor(now / 1000) + (48 * 60 * 60);
    const ttl90d = Math.floor(now / 1000) + (90 * 24 * 60 * 60);

    // Limpieza de memoria
    if (seenVisitorsMemory.size > 10000) seenVisitorsMemory.clear();
    if (seenIPsMemory.size > 10000) seenIPsMemory.clear();

    let isNewVisitor = false;
    let isNewIP = false;

    // Deduplicación de visitante por día y sitio
    if (visitorId) {
      const vKey = `${cleanSite}#${day}#${visitorId}`;
      if (!seenVisitorsMemory.has(vKey)) {
        try {
          await dynamoDB.send(
            new PutCommand({
              TableName: TABLES.USERS,
              Item: {
                userId: `DEDUP#VISITOR#${cleanSite}#${day}#${visitorId}`,
                siteId: cleanSite,
                aggDay: day,
                ttl: ttl48h
              },
              ConditionExpression: 'attribute_not_exists(userId)'
            })
          );
          isNewVisitor = true;
          seenVisitorsMemory.add(vKey);
        } catch (e) {
          if (e.name === 'ConditionalCheckFailedException' || e.code === 'ConditionalCheckFailedException') {
            seenVisitorsMemory.add(vKey);
          }
        }
      }
    }

    // Deduplicación de IP por día y sitio
    if (ip) {
      const ipKey = `${cleanSite}#${day}#${ip}`;
      if (!seenIPsMemory.has(ipKey)) {
        try {
          await dynamoDB.send(
            new PutCommand({
              TableName: TABLES.USERS,
              Item: {
                userId: `DEDUP#IP#${cleanSite}#${day}#${ip}`,
                siteId: cleanSite,
                aggDay: day,
                ttl: ttl48h
              },
              ConditionExpression: 'attribute_not_exists(userId)'
            })
          );
          isNewIP = true;
          seenIPsMemory.add(ipKey);
        } catch (e) {
          if (e.name === 'ConditionalCheckFailedException' || e.code === 'ConditionalCheckFailedException') {
            seenIPsMemory.add(ipKey);
          }
        }
      }
    }

    // 1) Actualización atómica del consolidado mensual
    try {
      await dynamoDB.send(
        new UpdateCommand({
          TableName: TABLES.USERS,
          Key: { userId: `AGG#${cleanSite}#MONTH#${month}` },
          UpdateExpression: 'SET aggMonth = :month, siteId = :siteId ADD pageViews :pv, searches :sch, uniqueVisitors :uv, uniqueIPs :uip, eventsCount :ev',
          ExpressionAttributeValues: {
            ':month': month,
            ':siteId': cleanSite,
            ':pv': eventType === 'page_view' ? 1 : 0,
            ':sch': (eventType === 'search' || eventType === 'query') ? 1 : 0,
            ':uv': isNewVisitor ? 1 : 0,
            ':uip': isNewIP ? 1 : 0,
            ':ev': 1
          }
        })
      );
    } catch (err) {
      console.warn(`[AnalyticsService] Error actualizando AGG#${cleanSite}#MONTH:`, err.message);
    }

    // 2) Actualización atómica diaria (con TTL de 90 días)
    try {
      await dynamoDB.send(
        new UpdateCommand({
          TableName: TABLES.USERS,
          Key: { userId: `AGG#${cleanSite}#DAY#${day}` },
          UpdateExpression: 'SET aggDay = :day, siteId = :siteId, #ttl = :ttl ADD pageViews :pv, searches :sch, uniqueVisitors :uv, uniqueIPs :uip, eventsCount :ev',
          ExpressionAttributeNames: { '#ttl': 'ttl' },
          ExpressionAttributeValues: {
            ':day': day,
            ':siteId': cleanSite,
            ':ttl': ttl90d,
            ':pv': eventType === 'page_view' ? 1 : 0,
            ':sch': (eventType === 'search' || eventType === 'query') ? 1 : 0,
            ':uv': isNewVisitor ? 1 : 0,
            ':uip': isNewIP ? 1 : 0,
            ':ev': 1
          }
        })
      );
    } catch (err) {
      console.warn(`[AnalyticsService] Error actualizando AGG#${cleanSite}#DAY:`, err.message);
    }

    return { ok: true, siteId: cleanSite };
  }

  /**
   * Obtiene resumen analítico multi-tenant optimizado
   */
  static async getDashboardSummary(options = {}) {
    const rawSiteId = (options.siteId || 'all').toLowerCase().trim();
    const siteId = rawSiteId === 'all' || !rawSiteId ? 'all' : rawSiteId;
    const cacheKey = `${siteId}#${options.from || ''}#${options.to || ''}`;
    const nowTs = Date.now();
    const isDefaultRange = !options.from && !options.to;

    // Verificar caché
    const cached = siteDashboardCache.get(cacheKey);
    if (isDefaultRange && cached && (nowTs - cached.timestamp < DASHBOARD_CACHE_TTL_MS)) {
      return cached.data;
    }

    const currentDay = dayKey(nowTs);
    const currentMonth = currentDay.slice(0, 7);

    // Lista de tenants que consolidamos
    const siteKeys = siteId === 'all' ? ['scraperlabs', 'oferty', 'influenty'] : [siteId];

    // 1. Obtener agregación mensual directa de DynamoDB en GetItem (< 15ms)
    let totalMonthlyPageViews = 0;
    let totalMonthlyVisitors = 0;
    let totalMonthlySearches = 0;
    let siteType = 'general'; // 'scraper_hub' | 'ecommerce_marketplace' | 'creator_platform' | 'general'

    if (siteId === 'oferty') siteType = 'ecommerce_marketplace';
    else if (siteId === 'scraperlabs') siteType = 'scraper_hub';
    else if (siteId === 'influenty') siteType = 'creator_platform';

    try {
      const monthPromises = siteKeys.map(async (k) => {
        // Si el tenant es oferty, leemos su tabla nativa Oferty-Users
        if (k === 'oferty') {
          try {
            const res = await dynamoDB.send(
              new GetCommand({
                TableName: TABLES.OFERTY_USERS,
                Key: { email: `AGG#MONTH#${currentMonth}` }
              })
            );
            return res.Item || null;
          } catch (e) {
            console.warn('[AnalyticsService] Error leyendo Oferty-Users mes:', e.message);
          }
        }

        // Para scraperlabs o influenty, leemos ScraperLab-Users por userId
        try {
          const res = await dynamoDB.send(
            new GetCommand({
              TableName: TABLES.USERS,
              Key: { userId: `AGG#${k}#MONTH#${currentMonth}` }
            })
          );
          return res.Item || null;
        } catch {
          return null;
        }
      });

      const monthResults = await Promise.all(monthPromises);
      monthResults.forEach(item => {
        if (item) {
          totalMonthlyPageViews += (item.pageViews || 0);
          totalMonthlyVisitors += (item.uniqueVisitors || item.uniqueIPs || 0);
          totalMonthlySearches += (item.searches || 0) + (item.liveSearches || 0);
        }
      });
    } catch (e) {
      console.warn(`[AnalyticsService] Falló GetItem AGG mensual:`, e.message);
    }

    // 2. Logs de scraping y dominios (Relevante para ScraperLabs o vista Global)
    const logs = await ProcessRepository.getRecent(1000);
    const allDomains = await DomainConfigService.getAllConfigs();

    // Tiempos de respuesta y peticiones de backend
    const responseTimes = logs
      .map(l => {
        if (typeof l.responseTime === 'number' && l.responseTime > 0) return l.responseTime;
        if (Array.isArray(l.steps)) {
          const stepDur = l.steps.reduce((sum, s) => sum + (typeof s.duration === 'number' ? s.duration : 0), 0);
          if (stepDur > 0) return stepDur;
        }
        return 0;
      })
      .filter(t => t > 0);

    const avgResponseTime = responseTimes.length > 0
      ? Math.round(responseTimes.reduce((a, b) => a + b, 0) / responseTimes.length)
      : 0;

    const isLogSuccess = (l) => (
      l.status === 'completed' ||
      l.success === true ||
      l.output?.success === true ||
      (Array.isArray(l.steps) && l.steps.length > 0 && l.steps.every(s => s.success !== false))
    );

    const successfulRequests = logs.filter(isLogSuccess).length;
    const totalRequests = logs.length;
    const successRate = totalRequests > 0 ? Math.round((successfulRequests / totalRequests) * 100) : 100;

    // 3. Tendencia temporal de los últimos 7 días (GetItems o construcción)
    const today = new Date();
    const recentDays = [];
    for (let i = 6; i >= 0; i--) {
      const d = new Date(today);
      d.setDate(today.getDate() - i);
      recentDays.push(dayKey(d.getTime()));
    }

    // Consultar días en paralelo de DynamoDB para los sitios solicitados
    const dayPromises = recentDays.flatMap(dStr =>
      siteKeys.map(async (k) => {
        if (k === 'oferty') {
          try {
            const res = await dynamoDB.send(
              new GetCommand({
                TableName: TABLES.OFERTY_USERS,
                Key: { email: `AGG#DAY#${dStr}` }
              })
            );
            return { date: dStr, item: res.Item, site: 'oferty' };
          } catch {
            return { date: dStr, item: null, site: 'oferty' };
          }
        }

        try {
          const res = await dynamoDB.send(
            new GetCommand({
              TableName: TABLES.USERS,
              Key: { userId: `AGG#${k}#DAY#${dStr}` }
            })
          );
          return { date: dStr, item: res.Item, site: k };
        } catch {
          return { date: dStr, item: null, site: k };
        }
      })
    );
    const dayResults = await Promise.all(dayPromises);

    const timeline = recentDays.map((dStr) => {
      const dayItems = dayResults.filter(r => r.date === dStr).map(r => r.item).filter(Boolean);
      const aggPv = dayItems.reduce((acc, curr) => acc + (curr.pageViews || 0), 0);
      const aggUv = dayItems.reduce((acc, curr) => acc + (curr.uniqueVisitors || curr.uniqueIPs || 0), 0);
      const aggEv = dayItems.reduce((acc, curr) => acc + (curr.eventsCount || curr.liveSearchCompleted || 0), 0);

      const logsDay = logs.filter(l => (l.timestamp || l.createdAt || '').startsWith(dStr));

      let totalExecs = aggPv || aggEv || logsDay.length;
      let successExecs = logsDay.filter(isLogSuccess).length || aggPv || aggEv;

      if (siteId === 'oferty') {
        const oDay = dayResults.find(r => r.date === dStr && r.site === 'oferty')?.item;
        totalExecs = oDay?.pageViews || 0;
        successExecs = oDay?.pageViews || 0;
      }

      return {
        date: dStr,
        pageViews: aggPv,
        uniqueVisitors: aggUv,
        total: totalExecs,
        success: successExecs
      };
    });

    // 4. Dominios & Proveedores (para ScraperLabs)
    const domainMap = new Map();
    logs.forEach(l => {
      const d = l.domainId || 'desconocido';
      const cur = domainMap.get(d) || { domain: d, total: 0, success: 0, failed: 0, sumTime: 0, timeCount: 0 };
      cur.total++;
      if (l.success) cur.success++;
      else cur.failed++;
      if (typeof l.responseTime === 'number' && l.responseTime > 0) {
        cur.sumTime += l.responseTime;
        cur.timeCount++;
      }
      domainMap.set(d, cur);
    });

    const topDomains = Array.from(domainMap.values())
      .map(item => ({
        domain: item.domain,
        total: item.total,
        success: item.success,
        failed: item.failed,
        successRate: item.total > 0 ? Math.round((item.success / item.total) * 100) : 100,
        avgTime: item.timeCount > 0 ? Math.round(item.sumTime / item.timeCount) : 0
      }))
      .sort((a, b) => b.total - a.total);

    const byProvider = [
      { provider: 'ScraperAPI', total: logs.filter(l => l.scraperProvider === 'scraperapi').length },
      { provider: 'Oxylabs', total: logs.filter(l => l.scraperProvider === 'oxylabs').length },
      { provider: 'Direct HTTP', total: logs.filter(l => !l.scraperProvider || l.scraperProvider === 'direct').length }
    ].filter(p => p.total > 0);

    const isOferty = siteId === 'oferty';

    const result = {
      success: true,
      siteId,
      siteType,
      timestamp: new Date().toISOString(),
      availableSites: [
        { id: 'scraperlabs', name: 'ScraperLabs Hub' },
        { id: 'oferty', name: 'Oferty Colombia' },
        { id: 'influenty', name: 'Influenty' }
      ],
      totals: {
        pageViews: totalMonthlyPageViews || (isOferty ? 0 : logs.length),
        uniqueVisitors: totalMonthlyVisitors || 1,
        searches: totalMonthlySearches || 0,
        totalRequests: isOferty ? (totalMonthlyPageViews || 0) : totalRequests,
        successfulRequests: isOferty ? (totalMonthlyPageViews || 0) : successfulRequests,
        failedRequests: isOferty ? 0 : (totalRequests - successfulRequests),
        successRate: isOferty ? 100 : successRate,
        avgResponseTime: isOferty ? 24 : avgResponseTime,
        activeDomains: allDomains.filter(d => d.status_service === 'active').length,
        totalDomainsConfigured: allDomains.length
      },
      timeline,
      topDomains,
      byProvider
    };

    if (isDefaultRange) {
      siteDashboardCache.set(cacheKey, { timestamp: nowTs, data: result });
    }

    return result;
  }
}

module.exports = AnalyticsService;

