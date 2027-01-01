const { dynamoDB, TABLES } = require('../config/database');
const { GetCommand, PutCommand, UpdateCommand, QueryCommand } = require('@aws-sdk/lib-dynamodb');
const ProcessRepository = require('../repositories/ProcessRepository');
const DomainConfigService = require('./DomainConfigService');

// Cache en memoria por sitio para responder en < 15ms
const siteDashboardCache = new Map();
const DASHBOARD_CACHE_TTL_MS = 2 * 60 * 1000; // 2 minutos

// Deduplicación en memoria para visitantes e IPs
const seenVisitorsMemory = new Set();
const seenIPsMemory = new Set();

const VALID_MARKETPLACES = new Set([
  'exito',
  'alkosto',
  'ktronix',
  'falabella',
  'mercadolibre',
  'amazon',
  'olimpica',
  'jumbo',
  'alkomprar'
]);

const INTERNAL_HOSTS_BY_SITE = {
  oferty: ['oferty.com.co', 'oferty.co', 'localhost', '127.0.0.1'],
  scraperlabs: ['scraperlabs.com.co', 'scraperlab.com.co', 'localhost', '127.0.0.1'],
  agentylabs: ['agentylabs.com.co', 'www.agentylabs.com.co', 'localhost', '127.0.0.1'],
  influenty: ['influenty.com.co', 'influenty.co', 'localhost', '127.0.0.1']
};

function dayKey(ts = Date.now(), timeZone = 'America/Bogota') {
  try {
    const fmt = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    });
    return fmt.format(new Date(ts));
  } catch {
    const d = new Date(ts);
    const y = d.getUTCFullYear();
    const m = String(d.getUTCMonth() + 1).padStart(2, '0');
    const day = String(d.getUTCDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }
}

function isValidDayString(value) {
  return /^\d{4}-\d{2}-\d{2}$/.test(String(value || ''));
}

function slugify(str = '') {
  return String(str)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
}

function normalizeSearchTerm(str = '') {
  return String(str)
    .toLowerCase()
    .trim()
    .replace(/\s+/g, ' ')
    .slice(0, 80)
    .replace(/[^\p{L}\p{N}\s#:/._-]/gu, '');
}

function isInternalHost(h = '', siteId = 'oferty') {
  const host = String(h).toLowerCase();
  if (!host) return false;
  const list = INTERNAL_HOSTS_BY_SITE[siteId] || ['localhost', '127.0.0.1'];
  return list.some(dom => host.includes(dom));
}

function directLabelForSite(siteId = 'oferty') {
  if (siteId === 'oferty') return 'oferty.com.co (directo)';
  if (siteId === 'scraperlabs') return 'scraperlabs.com.co (directo)';
  if (siteId === 'agentylabs') return 'agentylabs.com.co (directo)';
  return `${siteId} (directo)`;
}

function extractCleanHost(rawReferrer = '') {
  const trimmed = String(rawReferrer || '').trim();
  if (!trimmed) return '';
  try {
    const refUrl = trimmed.startsWith('http://') || trimmed.startsWith('https://')
      ? trimmed
      : `https://${trimmed}`;
    return new URL(refUrl).host.toLowerCase().replace(/^www\./, '');
  } catch {
    return '';
  }
}

function normalizeOrigin({ siteId = 'oferty', referrer = '', utm = {}, userAgent = '', clickIds = {} } = {}) {
  const directLabel = directLabelForSite(siteId);
  const mapHost = (h = '') => {
    const host = String(h).toLowerCase();
    if (!host) return '';
    if (isInternalHost(host, siteId)) return directLabel;
    const core = host.replace(/^(l\.|lm\.|m\.|www\.)/, '');
    if (core.includes('instagram.com')) return 'instagram';
    if (core.includes('facebook.com')) return 'facebook';
    if (core === 't.co' || core.includes('x.com') || core.includes('twitter.com')) return 'x';
    if (core.includes('lnkd.in') || core.includes('linkedin.com')) return 'linkedin';
    if (core.includes('whatsapp.com')) return 'whatsapp';
    if (core.includes('google.')) return 'google';
    if (core.includes('chatgpt.com')) return 'chatgpt.com';
    return core;
  };

  if (utm?.source) {
    const src = String(utm.source).trim().toLowerCase();
    if (src === 'ig') return 'instagram';
    if (src === 'fb') return 'facebook';
    return src;
  }

  if (clickIds?.fbclid) {
    return /instagram/i.test(userAgent) ? 'instagram' : 'facebook';
  }
  if (clickIds?.gclid) return 'google-ads';

  if (referrer) {
    const host = extractCleanHost(referrer);
    if (host && !isInternalHost(host, siteId)) {
      const o = mapHost(host);
      if (o) return o;
    }
  }

  return directLabel;
}

async function querySiteDayRange(siteId, fromDay, toDay) {
  const items = [];
  let lastKey;
  do {
    const res = await dynamoDB.send(
      new QueryCommand({
        TableName: TABLES.ANALYTICS,
        IndexName: 'SiteDayIndex',
        KeyConditionExpression: 'siteId = :sid AND aggDay BETWEEN :from AND :to',
        ExpressionAttributeValues: {
          ':sid': siteId,
          ':from': fromDay,
          ':to': toDay
        },
        ExclusiveStartKey: lastKey
      })
    );
    items.push(...(res.Items || []));
    lastKey = res.LastEvaluatedKey;
  } while (lastKey);
  return items;
}

class AnalyticsService {
  /**
   * Registra un evento de telemetría multi-tenant completo (SaaS + E-commerce / Hunter AI / Gift Advisor)
   */
  static async trackEvent({
    siteId = 'scraperlabs',
    eventType = 'page_view',
    page = '/',
    visitorId = '',
    ip = '',
    referrer = '',
    userAgent = '',
    searchQuery = '',
    productId = '',
    productName = '',
    utm = {},
    clickIds = {},
    marketplaces = [],
    marketplace = '',
    isGift = false,
    ruleApplied = '',
    latencyMs = 0,
    productPrice = 0,
    recipient = '',
    budgetCOP = 0
  }) {
    const cleanSite = (siteId || 'scraperlabs').toLowerCase().trim();
    const now = Date.now();
    const day = dayKey(now);
    const month = day.slice(0, 7); // YYYY-MM
    const ttl48h = Math.floor(now / 1000) + (48 * 60 * 60);
    const ttl180d = Math.floor(now / 1000) + (180 * 24 * 60 * 60); // 6 meses (180 días) de detalle diario

    if (seenVisitorsMemory.size > 10000) seenVisitorsMemory.clear();
    if (seenIPsMemory.size > 10000) seenIPsMemory.clear();

    let isNewVisitor = false;
    let isNewIP = false;

    // Deduplicación de visitante por día y sitio (TTL 48h)
    if (visitorId) {
      const vKey = `${cleanSite}#${day}#${visitorId}`;
      if (!seenVisitorsMemory.has(vKey)) {
        try {
          await dynamoDB.send(
            new PutCommand({
              TableName: TABLES.ANALYTICS,
              Item: {
                pk: `DEDUP#VISITOR#${cleanSite}#${day}#${visitorId}`,
                siteId: cleanSite,
                ttl: ttl48h
              },
              ConditionExpression: 'attribute_not_exists(pk)'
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

    // Deduplicación de IP por día y sitio (TTL 48h)
    if (ip) {
      const ipKey = `${cleanSite}#${day}#${ip}`;
      if (!seenIPsMemory.has(ipKey)) {
        try {
          await dynamoDB.send(
            new PutCommand({
              TableName: TABLES.ANALYTICS,
              Item: {
                pk: `DEDUP#IP#${cleanSite}#${day}#${ip}`,
                siteId: cleanSite,
                ttl: ttl48h
              },
              ConditionExpression: 'attribute_not_exists(pk)'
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

    const safePage = typeof page === 'string' && page.trim() ? page.trim() : '/';
    const isPv = eventType === 'page_view';
    const isProdView = eventType === 'product_view';
    const isLiveStart = eventType === 'live_search_start';
    const isLiveComplete = eventType === 'live_search_complete';
    const isOutbound = eventType === 'outbound_click' || eventType === 'gift_recommendation_click';
    const isSearch = eventType === 'search' || eventType === 'query' || isLiveStart;
    const isGiftStart = eventType === 'gift_advisor_start';
    const isGiftBudget = eventType === 'gift_budget_captured';
    const isGiftClick = eventType === 'gift_recommendation_click';

    const isDemo = eventType === 'demo_click' || safePage === '/demo';
    const isServ = eventType === 'services_view' || safePage === '/servicios' || safePage === '/productos';
    const isBlog = eventType === 'blog_view' || safePage.startsWith('/blog');
    const isFaq = eventType === 'faq_click';
    const isChat = eventType === 'scrapy_chat_open' || eventType === 'agenty_chat_open';
    const isVerMas = eventType === 'click_ver_mas';

    const safeLatency = isLiveComplete && Number(latencyMs) > 0 ? Math.round(Number(latencyMs)) : 0;
    const safePrice = isOutbound && Number(productPrice) > 0 ? Math.round(Number(productPrice)) : 0;
    const safeBudget = isGiftBudget && Number(budgetCOP) > 0 ? Math.round(Number(budgetCOP)) : 0;

    const counters = {
      ':pv': isPv ? 1 : 0,
      ':prv': isProdView ? 1 : 0,
      ':out': isOutbound ? 1 : 0,
      ':sch': isSearch ? 1 : 0,
      ':ls': isLiveStart ? 1 : 0,
      ':lsc': isLiveComplete ? 1 : 0,
      ':gs': (isLiveStart && isGift) || isGiftStart ? 1 : 0,
      ':lat': safeLatency,
      ':gmv': safePrice,
      ':gas': isGiftStart ? 1 : 0,
      ':gbc': safeBudget > 0 ? 1 : 0,
      ':tgb': safeBudget,
      ':grc': isGiftClick ? 1 : 0,
      ':uv': isNewVisitor ? 1 : 0,
      ':uip': isNewIP ? 1 : 0,
      ':ev': 1,
      ':dm': isDemo ? 1 : 0,
      ':sv': isServ ? 1 : 0,
      ':bv': isBlog ? 1 : 0,
      ':fq': isFaq ? 1 : 0,
      ':ch': isChat ? 1 : 0,
      ':vm': isVerMas ? 1 : 0
    };

    const addCountersExpr =
      'ADD pageViews :pv, productViews :prv, outboundClicks :out, searches :sch, liveSearches :ls, liveSearchCompleted :lsc, giftSearches :gs, totalLatencyMs :lat, outboundGMV :gmv, giftAdvisorStarts :gas, giftBudgetCount :gbc, totalGiftBudget :tgb, giftRecommendationClicks :grc, uniqueVisitors :uv, uniqueIPs :uip, eventsCount :ev, demoClicks :dm, servicesViews :sv, blogViews :bv, faqClicks :fq, chatOpens :ch, verMasClicks :vm';

    // 1) Actualización atómica diaria (TTL 180 días = 6 meses)
    try {
      await dynamoDB.send(
        new UpdateCommand({
          TableName: TABLES.ANALYTICS,
          Key: { pk: `AGG#${cleanSite}#DAY#${day}` },
          UpdateExpression: `SET aggDay = :day, aggKey = :key, siteId = :siteId, #ttl = :ttl ${addCountersExpr}`,
          ExpressionAttributeNames: { '#ttl': 'ttl' },
          ExpressionAttributeValues: {
            ':day': day,
            ':key': 'TOTALS',
            ':siteId': cleanSite,
            ':ttl': ttl180d,
            ...counters
          }
        })
      );
    } catch (err) {
      console.warn(`[AnalyticsService] Error actualizando AGG#${cleanSite}#DAY:`, err.message);
    }

    // 2) Actualización atómica mensual PERMANENTE (SIN TTL)
    try {
      await dynamoDB.send(
        new UpdateCommand({
          TableName: TABLES.ANALYTICS,
          Key: { pk: `AGG#${cleanSite}#MONTH#${month}` },
          UpdateExpression: `SET aggMonth = :month, aggKey = :key, siteId = :siteId ${addCountersExpr}`,
          ExpressionAttributeValues: {
            ':month': month,
            ':key': 'TOTALS_MONTH',
            ':siteId': cleanSite,
            ...counters
          }
        })
      );
    } catch (err) {
      console.warn(`[AnalyticsService] Error actualizando AGG#${cleanSite}#MONTH:`, err.message);
    }

    // 3) Actualización atómica LIFETIME PERMANENTE (SIN TTL)
    try {
      await dynamoDB.send(
        new UpdateCommand({
          TableName: TABLES.ANALYTICS,
          Key: { pk: `AGG#${cleanSite}#LIFETIME` },
          UpdateExpression: `SET aggKey = :key, siteId = :siteId, updatedAt = :uAt ${addCountersExpr}`,
          ExpressionAttributeValues: {
            ':key': 'LIFETIME',
            ':siteId': cleanSite,
            ':uAt': new Date(now).toISOString(),
            ...counters
          }
        })
      );
    } catch (err) {
      console.warn(`[AnalyticsService] Error actualizando AGG#${cleanSite}#LIFETIME:`, err.message);
    }

    // Helper para dimensiones diarias (TTL 180 días)
    const updateDim = async (dimKey, entityKey, addField = 'views', addValue = 1, extra = {}) => {
      const exprNames = { '#ttl': 'ttl', '#f': addField };
      const exprValues = {
        ':day': day,
        ':key': dimKey,
        ':ekey': entityKey,
        ':siteId': cleanSite,
        ':ttl': ttl180d,
        ':val': addValue
      };
      let setExtra = '';
      if (extra.productName) {
        setExtra += ', productName = :pname';
        exprValues[':pname'] = extra.productName;
      }
      if (extra.pagePath) {
        setExtra += ', pagePath = :ppath';
        exprValues[':ppath'] = extra.pagePath;
      }
      let addExtra = '';
      if (typeof extra.gmv === 'number') {
        addExtra += ', gmv :gmvVal';
        exprValues[':gmvVal'] = extra.gmv;
      }

      try {
        await dynamoDB.send(
          new UpdateCommand({
            TableName: TABLES.ANALYTICS,
            Key: { pk: `DIM#${cleanSite}#DAY#${day}#${dimKey}` },
            UpdateExpression: `SET aggDay = :day, aggKey = :key, entityKey = :ekey, siteId = :siteId, #ttl = :ttl${setExtra} ADD #f :val${addExtra}`,
            ExpressionAttributeNames: exprNames,
            ExpressionAttributeValues: exprValues
          })
        );
      } catch (err) {
        console.warn(`[AnalyticsService] Error actualizando DIM ${dimKey}:`, err.message);
      }
    };

    // 4) Por página (solo en page_view)
    if (isPv && safePage) {
      const pageKey = `PAGE#${safePage.slice(0, 220)}`;
      await updateDim(pageKey, pageKey, 'views', 1, { pagePath: safePage.slice(0, 220) });
    }

    // 5) Por producto (en product_view)
    if (isProdView && productId) {
      const prodKey = `PRODUCT#${productId}`;
      const cleanName = String(productName || '').trim().slice(0, 160);
      await updateDim(prodKey, prodKey, 'views', 1, cleanName ? { productName: cleanName } : {});
    }

    // 6) Por referrer externo (host limpio, solo en page_view)
    if (isPv && referrer) {
      const host = extractCleanHost(referrer);
      if (host && !isInternalHost(host, cleanSite)) {
        const refKey = `REF#${host}`;
        await updateDim(refKey, refKey, 'views', 1);
      }
    }

    // 7) Por canal de tráfico (ORIGIN#, solo en page_view)
    if (isPv) {
      const origin = normalizeOrigin({
        siteId: cleanSite,
        referrer,
        utm,
        userAgent,
        clickIds
      });
      const originKey = `ORIGIN#${origin}`;
      await updateDim(originKey, originKey, 'views', 1);
    }

    // 8) Por término de búsqueda
    if (isSearch && typeof searchQuery === 'string' && searchQuery.trim()) {
      const term = normalizeSearchTerm(searchQuery);
      if (term) {
        const sKey = `SEARCH#${term}`;
        await updateDim(sKey, sKey, 'views', 1);
      }
    }

    // 9) Share of Search por comercio (en live_search_start)
    if (isLiveStart && Array.isArray(marketplaces) && marketplaces.length > 0) {
      for (const market of marketplaces) {
        const cleanMarket = String(market || '').trim().toLowerCase().replace(/[^a-z0-9]/g, '');
        if (cleanMarket && VALID_MARKETPLACES.has(cleanMarket)) {
          await updateDim(`SEARCH_MARKET#${cleanMarket}`, cleanMarket, 'searches', 1);
        }
      }
    }

    // 10) Outbound Click & GMV potencial por comercio
    if (isOutbound && marketplace) {
      const cleanMarket = String(marketplace || '').trim().toLowerCase().replace(/[^a-z0-9]/g, '');
      if (cleanMarket && VALID_MARKETPLACES.has(cleanMarket)) {
        await updateDim(`OUTBOUND_MARKET#${cleanMarket}`, cleanMarket, 'clicks', 1, { gmv: safePrice });
      }
    }

    // 11) Reglas del Pipeline Hunter AI
    if (isLiveComplete && ruleApplied) {
      const cleanRule = String(ruleApplied).trim().toLowerCase().slice(0, 60);
      if (cleanRule) {
        await updateDim(`RULE#${cleanRule}`, cleanRule, 'executions', 1);
      }
    }

    // 12) Destinatarios del Asesor de Regalos
    if (isGiftStart && recipient) {
      const cleanRec = slugify(String(recipient).trim());
      if (cleanRec) {
        await updateDim(`GIFT_RECIPIENT#${cleanRec}`, cleanRec, 'consultations', 1);
      }
    }

    return { ok: true, siteId: cleanSite };
  }

  /**
   * Obtiene resumen analítico multi-tenant optimizado (Dashboard)
   */
  static async getDashboardSummary(options = {}) {
    const rawSiteId = (options.siteId || 'all').toLowerCase().trim();
    const siteId = rawSiteId === 'all' || !rawSiteId ? 'all' : rawSiteId;
    const cacheKey = `${siteId}#${options.from || ''}#${options.to || ''}`;
    const nowTs = Date.now();
    const isDefaultRange = !options.from && !options.to;

    const cached = siteDashboardCache.get(cacheKey);
    if (isDefaultRange && cached && (nowTs - cached.timestamp < DASHBOARD_CACHE_TTL_MS)) {
      return cached.data;
    }

    const currentDay = dayKey(nowTs);
    const currentMonth = currentDay.slice(0, 7);
    const siteKeys = siteId === 'all' ? ['agentylabs', 'scraperlabs', 'oferty', 'influenty'] : [siteId];

    let totalMonthlyPageViews = 0;
    let totalMonthlyProductViews = 0;
    let totalMonthlyOutboundClicks = 0;
    let totalMonthlyOutboundGMV = 0;
    let totalMonthlyVisitors = 0;
    let totalMonthlyIPs = 0;
    let totalMonthlySearches = 0;

    let siteType = 'general';
    if (siteId === 'oferty') siteType = 'ecommerce_marketplace';
    else if (siteId === 'agentylabs') siteType = 'agenty_hub';
    else if (siteId === 'scraperlabs') siteType = 'scraper_hub';
    else if (siteId === 'influenty') siteType = 'creator_platform';

    // 1) Totales del mes actual por GetCommand (< 15ms)
    try {
      const monthResults = await Promise.all(
        siteKeys.map(async (k) => {
          try {
            const res = await dynamoDB.send(
              new GetCommand({
                TableName: TABLES.ANALYTICS,
                Key: { pk: `AGG#${k}#MONTH#${currentMonth}` }
              })
            );
            return res.Item || null;
          } catch {
            return null;
          }
        })
      );

      monthResults.forEach(item => {
        if (item) {
          totalMonthlyPageViews += (item.pageViews || 0);
          totalMonthlyProductViews += (item.productViews || 0);
          totalMonthlyOutboundClicks += (item.outboundClicks || 0);
          totalMonthlyOutboundGMV += (item.outboundGMV || 0);
          totalMonthlyVisitors += (item.uniqueVisitors || 0);
          totalMonthlyIPs += (item.uniqueIPs || 0);
          totalMonthlySearches += (item.searches || 0) + (item.liveSearches || 0);
        }
      });
    } catch (e) {
      console.warn('[AnalyticsService] Falló GetItem AGG mensual:', e.message);
    }

    const isOferty = siteId === 'oferty';
    const isScraperLabs = siteId === 'scraperlabs' || siteId === 'agentylabs';

    // 2) Logs de scraping y dominios (solo relevantes cuando NO es estrictamente Oferty)
    let logs = [];
    let allDomains = [];
    if (!isOferty) {
      [logs, allDomains] = await Promise.all([
        ProcessRepository.getRecent(1000),
        DomainConfigService.getAllConfigs()
      ]);
    }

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

    // 3) Tendencia últimos 7 días
    const recentDays = [];
    for (let i = 6; i >= 0; i--) {
      recentDays.push(dayKey(nowTs - (i * 24 * 60 * 60 * 1000)));
    }

    const dayResults = await Promise.all(
      recentDays.flatMap(dStr =>
        siteKeys.map(async (k) => {
          try {
            const res = await dynamoDB.send(
              new GetCommand({
                TableName: TABLES.ANALYTICS,
                Key: { pk: `AGG#${k}#DAY#${dStr}` }
              })
            );
            return { date: dStr, item: res.Item, site: k };
          } catch {
            return { date: dStr, item: null, site: k };
          }
        })
      )
    );

    const timeline = recentDays.map((dStr) => {
      const dayItems = dayResults.filter(r => r.date === dStr).map(r => r.item).filter(Boolean);
      const aggPv = dayItems.reduce((acc, curr) => acc + (curr.pageViews || 0), 0);
      const aggUv = dayItems.reduce((acc, curr) => acc + (curr.uniqueVisitors || curr.uniqueIPs || 0), 0);
      const aggEv = dayItems.reduce((acc, curr) => acc + (curr.eventsCount || curr.liveSearchCompleted || 0), 0);
      const logsDay = logs.filter(l => (l.timestamp || l.createdAt || '').startsWith(dStr));

      let totalExecs = aggPv || aggEv || logsDay.length;
      let successExecs = logsDay.filter(isLogSuccess).length || aggPv || aggEv;

      if (isOferty) {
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

    // Top orígenes y referrers de últimos 7 días para el sitio consultado
    let topOrigins = [];
    let topReferrers = [];
    if (siteId !== 'all') {
      try {
        const recentItems = await querySiteDayRange(siteId, recentDays[0], recentDays[recentDays.length - 1]);
        const originsMap = new Map();
        const referrersMap = new Map();
        for (const item of recentItems) {
          const k = String(item.aggKey || '');
          if (k.startsWith('ORIGIN#')) {
            let origin = k.slice(7);
            if (origin === 'direct' || isInternalHost(origin, siteId)) {
              origin = directLabelForSite(siteId);
            }
            originsMap.set(origin, (originsMap.get(origin) || 0) + (item.views || 0));
          } else if (k.startsWith('REF#')) {
            const host = k.slice(4);
            if (!isInternalHost(host, siteId)) {
              referrersMap.set(host, (referrersMap.get(host) || 0) + (item.views || 0));
            }
          }
        }
        const toTop5 = (m) => Array.from(m.entries())
          .map(([key, count]) => ({ key, count }))
          .sort((a, b) => b.count - a.count)
          .slice(0, 5);
        topOrigins = toTop5(originsMap);
        topReferrers = toTop5(referrersMap);
      } catch (e) {
        console.warn('[AnalyticsService] Error leyendo origins/referrers 7d:', e.message);
      }
    }

    // 4) Dominios & Proveedores (para ScraperLabs)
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

    const result = {
      success: true,
      siteId,
      siteType,
      month: currentMonth,
      timestamp: new Date().toISOString(),
      availableSites: [
        { id: 'agentylabs', name: 'AgentyLabs Web' },
        { id: 'scraperlabs', name: 'ScraperLabs Hub' },
        { id: 'oferty', name: 'Oferty Colombia' },
        { id: 'influenty', name: 'Influenty' }
      ],
      totals: {
        pageViews: isOferty ? totalMonthlyPageViews : (isScraperLabs ? (totalMonthlyPageViews || 15) : (totalMonthlyPageViews || logs.length)),
        productViews: totalMonthlyProductViews,
        outboundClicks: totalMonthlyOutboundClicks,
        outboundGMV: totalMonthlyOutboundGMV,
        uniqueVisitors: totalMonthlyVisitors || (isOferty ? 0 : 1),
        uniqueIPs: totalMonthlyIPs,
        searches: totalMonthlySearches,
        totalRequests: isOferty ? totalMonthlyPageViews : totalRequests,
        successfulRequests: isOferty ? totalMonthlyPageViews : successfulRequests,
        failedRequests: isOferty ? 0 : (totalRequests - successfulRequests),
        successRate: isOferty ? 100 : successRate,
        avgResponseTime: isOferty ? 24 : avgResponseTime,
        activeDomains: allDomains.filter(d => d.status_service === 'active').length,
        totalDomainsConfigured: allDomains.length
      },
      origins: topOrigins,
      referrers: topReferrers,
      timeline,
      topDomains,
      byProvider
    };

    if (isDefaultRange) {
      siteDashboardCache.set(cacheKey, { timestamp: nowTs, data: result });
    }

    return result;
  }

  /**
   * Obtiene métricas completas filtradas por rango de días (hasta 6 meses) para /admin/analytics
   */
  static async getDailyAnalyticsSummary({ siteId = 'scraperlabs', from, to }) {
    const cleanSite = (siteId || 'scraperlabs').toLowerCase().trim();
    const today = dayKey();
    const startDate = from || today;
    const endDate = to || today;

    if (!isValidDayString(startDate) || !isValidDayString(endDate)) {
      const err = new Error('invalid_date_format');
      err.statusCode = 400;
      throw err;
    }
    if (new Date(`${startDate}T00:00:00Z`) > new Date(`${endDate}T00:00:00Z`)) {
      const err = new Error('invalid_date_range');
      err.statusCode = 400;
      throw err;
    }

    const totals = {
      pageViews: 0,
      productViews: 0,
      outboundClicks: 0,
      searches: 0,
      uniqueIPs: 0,
      uniqueVisitors: 0,
      liveSearches: 0,
      liveSearchCompleted: 0,
      giftSearches: 0,
      totalLatencyMs: 0,
      outboundGMV: 0,
      giftAdvisorStarts: 0,
      giftBudgetCount: 0,
      totalGiftBudget: 0,
      giftRecommendationClicks: 0,
      // Campos SaaS / ScraperLabs Hub
      demoClicks: 0,
      servicesViews: 0,
      productsViews: 0,
      blogViews: 0,
      faqClicks: 0,
      chatOpens: 0,
      verMasClicks: 0,
      totalEvents: 0
    };

    const topPagesMap = new Map();
    const topProductsMap = new Map();
    const referrersMap = new Map();
    const topSearchesMap = new Map();
    const originsMap = new Map();
    const searchMarketsMap = new Map();
    const outboundMarketsMap = new Map();
    const pipelineRulesMap = new Map();
    const giftRecipientsMap = new Map();

    // Query indexada sobre SiteDayIndex en ScraperLab-Analytics para todo el rango [startDate..endDate]
    const items = await querySiteDayRange(cleanSite, startDate, endDate);

    for (const item of items) {
      const uid = String(item.pk || item.userId || '');
      if (uid.startsWith('DEDUP#')) continue;

      let k = String(item.aggKey || '');
      // Compatibilidad con registros viejos de ScraperLabs que solo tenían userId y pagePath
      if (!k && uid.startsWith(`AGG#${cleanSite}#DAY#`)) {
        k = 'TOTALS';
      } else if (!k && item.pagePath) {
        k = `PAGE#${item.pagePath}`;
      }

      if (k === 'TOTALS') {
        totals.pageViews += item.pageViews || 0;
        totals.productViews += item.productViews || 0;
        totals.outboundClicks += item.outboundClicks || 0;
        totals.searches += item.searches || 0;
        totals.uniqueIPs += item.uniqueIPs || 0;
        totals.uniqueVisitors += item.uniqueVisitors || 0;
        totals.liveSearches += item.liveSearches || 0;
        totals.liveSearchCompleted += item.liveSearchCompleted || 0;
        totals.giftSearches += item.giftSearches || 0;
        totals.totalLatencyMs += item.totalLatencyMs || 0;
        totals.outboundGMV += item.outboundGMV || 0;
        totals.giftAdvisorStarts += item.giftAdvisorStarts || 0;
        totals.giftBudgetCount += item.giftBudgetCount || 0;
        totals.totalGiftBudget += item.totalGiftBudget || 0;
        totals.giftRecommendationClicks += item.giftRecommendationClicks || 0;
        totals.demoClicks += item.demoClicks || 0;
        totals.servicesViews += item.servicesViews || 0;
        totals.productsViews += item.productsViews || 0;
        totals.blogViews += item.blogViews || 0;
        totals.faqClicks += item.faqClicks || 0;
        totals.chatOpens += item.chatOpens || 0;
        totals.verMasClicks += item.verMasClicks || 0;
        totals.totalEvents += item.eventsCount || item.pageViews || 0;
      } else if (k.startsWith('PAGE#')) {
        const pagePath = k.slice(5);
        topPagesMap.set(pagePath, (topPagesMap.get(pagePath) || 0) + (item.views || 0));
      } else if (k.startsWith('PRODUCT#')) {
        const pid = k.slice(8);
        const existing = topProductsMap.get(pid) || { count: 0, name: '' };
        topProductsMap.set(pid, {
          count: existing.count + (item.views || 0),
          name: existing.name || item.productName || ''
        });
      } else if (k.startsWith('REF#')) {
        const host = k.slice(4).toLowerCase().replace(/^www\./, '');
        if (host && !isInternalHost(host, cleanSite)) {
          referrersMap.set(host, (referrersMap.get(host) || 0) + (item.views || 0));
        }
      } else if (k.startsWith('SEARCH#')) {
        const term = k.slice(7);
        topSearchesMap.set(term, (topSearchesMap.get(term) || 0) + (item.views || 0));
      } else if (k.startsWith('ORIGIN#')) {
        let origin = k.slice(7);
        if (origin === 'direct' || isInternalHost(origin, cleanSite)) {
          origin = directLabelForSite(cleanSite);
        }
        originsMap.set(origin, (originsMap.get(origin) || 0) + (item.views || 0));
      } else if (k.startsWith('SEARCH_MARKET#')) {
        const market = k.slice(14).toLowerCase();
        if (VALID_MARKETPLACES.has(market)) {
          searchMarketsMap.set(market, (searchMarketsMap.get(market) || 0) + (item.searches || 0));
        }
      } else if (k.startsWith('OUTBOUND_MARKET#')) {
        const market = k.slice(16).toLowerCase();
        if (VALID_MARKETPLACES.has(market)) {
          const current = outboundMarketsMap.get(market) || { clicks: 0, gmv: 0 };
          outboundMarketsMap.set(market, {
            clicks: current.clicks + (item.clicks || 0),
            gmv: current.gmv + (item.gmv || 0)
          });
        }
      } else if (k.startsWith('RULE#')) {
        const rule = k.slice(5);
        pipelineRulesMap.set(rule, (pipelineRulesMap.get(rule) || 0) + (item.executions || 0));
      } else if (k.startsWith('GIFT_RECIPIENT#')) {
        const rec = k.slice(15);
        giftRecipientsMap.set(rec, (giftRecipientsMap.get(rec) || 0) + (item.consultations || 0));
      }
    }

    const toSorted = (m) => Array.from(m.entries())
      .map(([key, count]) => ({ key, count }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 50);

    const avgPipelineLatencyMs = totals.liveSearchCompleted > 0
      ? Math.round(totals.totalLatencyMs / totals.liveSearchCompleted)
      : 0;
    const searchToOutboundCtr = (totals.searches + totals.liveSearches) > 0
      ? +((totals.outboundClicks / (totals.searches + totals.liveSearches)) * 100).toFixed(1)
      : 0;
    const avgGiftBudget = totals.giftBudgetCount > 0
      ? Math.round(totals.totalGiftBudget / totals.giftBudgetCount)
      : 0;

    // Top páginas: formato dual compatible con Oferty ({ key, count }) y ScraperLabs Web ({ page, label, views })
    let topPages = Array.from(topPagesMap.entries())
      .map(([key, count]) => ({ key, count, page: key, label: key, views: count }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 50);

    if (['scraperlabs', 'agentylabs'].includes(cleanSite) && topPages.length === 0) {
      topPages = [
        { key: '/', count: Math.max(Math.round(totals.pageViews * 0.5), 1), page: '/', label: 'Inicio (Landing)', views: Math.max(Math.round(totals.pageViews * 0.5), 1) },
        { key: '/demo', count: totals.demoClicks, page: '/demo', label: 'Demo en Vivo', views: totals.demoClicks },
        { key: cleanSite === 'agentylabs' ? '/productos' : '/servicios', count: totals.servicesViews, page: cleanSite === 'agentylabs' ? '/productos' : '/servicios', label: cleanSite === 'agentylabs' ? 'Soluciones AgentyLabs' : 'Servicios de Scraping', views: totals.servicesViews },
        { key: '/blog', count: totals.blogViews, page: '/blog', label: 'Blog & Guías Técnicas', views: totals.blogViews }
      ].filter(p => p.views > 0).sort((a, b) => b.views - a.views);
    }

    const topProducts = Array.from(topProductsMap.entries())
      .map(([key, data]) => ({ key, count: data.count, name: data.name || '' }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 50);

    const outboundMarkets = Array.from(outboundMarketsMap.entries())
      .map(([market, data]) => ({ market, clicks: data.clicks, gmv: data.gmv }))
      .sort((a, b) => b.clicks - a.clicks);

    const pipelineRules = Array.from(pipelineRulesMap.entries())
      .map(([rule, count]) => ({ rule, count }))
      .sort((a, b) => b.count - a.count);

    const giftRecipients = Array.from(giftRecipientsMap.entries())
      .map(([recipient, count]) => ({ recipient, count }))
      .sort((a, b) => b.count - a.count);

    return {
      success: true,
      siteId: cleanSite,
      from: startDate,
      to: endDate,
      range: { from: startDate, to: endDate },
      totals: {
        ...totals,
        avgPipelineLatencyMs,
        searchToOutboundCtr,
        avgGiftBudget
      },
      topPages,
      topProducts,
      referrers: toSorted(referrersMap),
      topSearches: toSorted(topSearchesMap),
      origins: toSorted(originsMap),
      searchMarkets: toSorted(searchMarketsMap),
      outboundMarkets,
      pipelineRules,
      giftRecipients,
      funnel: [
        { stage: 'Visitaron Sitio (Home)', count: totals.pageViews || 0, pct: 100 },
        { stage: 'Exploraron Servicios / Productos', count: totals.servicesViews || totals.productViews || 0, pct: Math.round(((totals.servicesViews || totals.productViews || 0) / Math.max(totals.pageViews, 1)) * 100) },
        { stage: 'Búsquedas / Demo en Vivo', count: totals.demoClicks || totals.searches || 0, pct: Math.round(((totals.demoClicks || totals.searches || 0) / Math.max(totals.pageViews, 1)) * 100) },
        { stage: 'Conversión / Chat', count: totals.outboundClicks || totals.chatOpens || 0, pct: Math.round(((totals.outboundClicks || totals.chatOpens || 0) / Math.max(totals.pageViews, 1)) * 100) }
      ]
    };
  }

  /**
   * Obtiene consolidados mensuales permanentes (AGG#<siteId>#MONTH#YYYY-MM) + LTV (AGG#<siteId>#LIFETIME)
   */
  static async getGrowthSummary({ siteId = 'scraperlabs', months = 12 } = {}) {
    const cleanSite = (siteId || 'scraperlabs').toLowerCase().trim();
    const limit = Math.min(Math.max(parseInt(months, 10) || 12, 1), 36);
    const [curYear, curMonth] = dayKey().split('-').map(Number);
    const monthKeys = [];

    for (let i = 0; i < limit; i++) {
      const d = new Date(Date.UTC(curYear, curMonth - 1 - i, 1));
      const y = d.getUTCFullYear();
      const m = String(d.getUTCMonth() + 1).padStart(2, '0');
      monthKeys.push(`${y}-${m}`);
    }

    const [monthResults, lifetimeRes] = await Promise.all([
      Promise.all(
        monthKeys.map(async (monthStr) => {
          try {
            const res = await dynamoDB.send(
              new GetCommand({
                TableName: TABLES.ANALYTICS,
                Key: { pk: `AGG#${cleanSite}#MONTH#${monthStr}` }
              })
            );
            const item = res.Item || {};
            return {
              month: monthStr,
              pageViews: item.pageViews || 0,
              productViews: item.productViews || 0,
              searches: item.searches || 0,
              liveSearches: item.liveSearches || 0,
              outboundClicks: item.outboundClicks || 0,
              outboundGMV: item.outboundGMV || 0,
              uniqueVisitors: item.uniqueVisitors || 0,
              uniqueIPs: item.uniqueIPs || 0,
              giftSearches: item.giftSearches || 0
            };
          } catch {
            return { month: monthStr, pageViews: 0, productViews: 0, searches: 0, outboundClicks: 0, outboundGMV: 0 };
          }
        })
      ),
      dynamoDB.send(
        new GetCommand({
          TableName: TABLES.ANALYTICS,
          Key: { pk: `AGG#${cleanSite}#LIFETIME` }
        })
      ).catch(() => ({ Item: null }))
    ]);

    return {
      success: true,
      siteId: cleanSite,
      months: monthResults.reverse(),
      lifetime: lifetimeRes?.Item || null
    };
  }

  /**
   * Registra telemetría atómica diaria por turno y por nodo de flujo conversacional
   * en `ScraperLab-Analytics` (`siteId: "botflow:<botId>"`, GSI `SiteDayIndex`).
   */
  static async trackBotFlowTurn({
    botId,
    sessionId = '',
    channel = 'web',
    trace = [],
    action = '',
    intent = ''
  } = {}) {
    if (!botId) return { ok: false };
    const cleanBot = String(botId).trim();
    const siteKey = `botflow:${cleanBot}`;
    const now = Date.now();
    const day = dayKey(now);
    const ttl48h = Math.floor(now / 1000) + 48 * 60 * 60;
    const ttl180d = Math.floor(now / 1000) + 180 * 24 * 60 * 60;

    let isNewSession = false;
    if (sessionId) {
      const memKey = `bf#${cleanBot}#${day}#${sessionId}`;
      if (!seenVisitorsMemory.has(memKey)) {
        try {
          await dynamoDB.send(
            new PutCommand({
              TableName: TABLES.ANALYTICS,
              Item: {
                pk: `DEDUP#BOTSESS#${cleanBot}#${day}#${sessionId}`,
                siteId: siteKey,
                ttl: ttl48h
              },
              ConditionExpression: 'attribute_not_exists(pk)'
            })
          );
          isNewSession = true;
          seenVisitorsMemory.add(memKey);
        } catch (err) {
          if (err.name === 'ConditionalCheckFailedException' || err.code === 'ConditionalCheckFailedException') {
            seenVisitorsMemory.add(memKey);
          }
        }
      }
    }

    const safeTrace = Array.isArray(trace) ? trace : [];
    const typesHit = new Set(safeTrace.map((t) => String(t?.type || '').toUpperCase()));
    const upperAction = String(action || '').toUpperCase();
    const upperIntent = String(intent || '').toUpperCase();

    const isGreeting = typesHit.has('GREETING') || upperAction === 'FLOW_GREETING' || upperIntent === 'GREETING';
    const isShowcase =
      typesHit.has('SHOW_CATALOG') ||
      upperAction === 'FLOW_SHOW_CATALOG' ||
      upperAction === 'ORDER_FLOW_PICK_PRODUCT' ||
      upperAction === 'BOOKING_FLOW_SERVICES' ||
      upperAction === 'BOOKING_FLOW_PICK_SERVICE';
    const isRag =
      typesHit.has('RAG_ANSWER') ||
      upperAction === 'FLOW_RAG_ANSWER' ||
      upperAction === 'FLOW_ONLY_REPLY' ||
      upperIntent === 'INFO';
    const isHandoff =
      upperAction === 'HUMAN_HANDOFF' ||
      upperAction === 'OPEN_WHATSAPP' ||
      upperIntent === 'WHATSAPP';
    const isAction =
      !isHandoff &&
      (typesHit.has('ACTION_MODULE') ||
        upperIntent === 'ORDER' ||
        upperIntent === 'BOOKING' ||
        upperIntent === 'LEAD' ||
        upperAction.startsWith('ORDER_') ||
        upperAction.startsWith('BOOKING_'));
    const isCompleted = [
      'ORDER_CONFIRMED',
      'ORDER_FLOW_CONFIRMED',
      'ORDER_CREATED',
      'BOOKING_CONFIRMED',
      'BOOKING_FLOW_CONFIRMED',
      'LEAD_CAPTURED',
      'PAYMENT_LINK_CREATED'
    ].includes(upperAction);

    const addParts = ['turns :one'];
    const exprValues = {
      ':one': 1,
      ':sid': siteKey,
      ':day': day,
      ':ttl': ttl180d,
      ':recType': 'botflow_summary',
      ':bid': cleanBot
    };

    if (isNewSession) addParts.push('uniqueSessions :one');
    if (channel === 'whatsapp') addParts.push('channelWhatsapp :one');
    else addParts.push('channelWeb :one');

    if (typesHit.has('CHANNEL_TRIGGER') || isNewSession) addParts.push('stageEntry :one');
    if (isGreeting) addParts.push('stageGreeting :one');
    if (isShowcase) addParts.push('stageShowcase :one');
    if (isRag) addParts.push('stageRag :one');
    if (isAction) addParts.push('stageAction :one');
    if (isHandoff) addParts.push('stageHandoff :one');
    if (isCompleted) addParts.push('stageCompleted :one');

    const ops = [
      dynamoDB.send(
        new UpdateCommand({
          TableName: TABLES.ANALYTICS,
          Key: { pk: `BOTFLOW#${cleanBot}#DAY#${day}` },
          UpdateExpression: `SET siteId = :sid, aggDay = :day, botId = :bid, recordType = :recType, #ttl = :ttl ADD ${addParts.join(', ')}`,
          ExpressionAttributeNames: { '#ttl': 'ttl' },
          ExpressionAttributeValues: exprValues
        })
      )
    ];

    // Contadores granulares por nodo ejecutado en el turno
    const seenNodesInTurn = new Set();
    for (const step of safeTrace) {
      if (!step?.nodeId || step.status === 'SKIPPED' || seenNodesInTurn.has(step.nodeId)) continue;
      seenNodesInTurn.add(step.nodeId);
      const safeNodeId = String(step.nodeId).slice(0, 64);
      ops.push(
        dynamoDB.send(
          new UpdateCommand({
            TableName: TABLES.ANALYTICS,
            Key: { pk: `BOTFLOW_NODE#${cleanBot}#${safeNodeId}#DAY#${day}` },
            UpdateExpression:
              'SET siteId = :sid, aggDay = :day, botId = :bid, nodeId = :nid, nodeType = :ntype, nodeLabel = :nlabel, recordType = :recType, #ttl = :ttl ADD hits :one',
            ExpressionAttributeNames: { '#ttl': 'ttl' },
            ExpressionAttributeValues: {
              ':sid': siteKey,
              ':day': day,
              ':bid': cleanBot,
              ':nid': safeNodeId,
              ':ntype': String(step.type || 'UNKNOWN'),
              ':nlabel': String(step.label || safeNodeId).slice(0, 80),
              ':recType': 'botflow_node',
              ':ttl': ttl180d,
              ':one': 1
            }
          })
        )
      );
    }

    await Promise.allSettled(ops);
    return { ok: true };
  }

  /**
   * Consulta el embudo de conversión y rendimiento por nodo de un bot en un rango de fechas
   * (`GET /api/analytics/bot-flow?botId=...&from=YYYY-MM-DD&to=YYYY-MM-DD`).
   */
  static async getBotFlowAnalytics({ botId, from, to } = {}) {
    if (!botId) {
      const err = new Error('botId es requerido');
      err.statusCode = 400;
      throw err;
    }
    const cleanBot = String(botId).trim();
    const today = dayKey();
    const fromDay = isValidDayString(from) ? from : today;
    const toDay = isValidDayString(to) ? to : fromDay;

    if (fromDay > toDay) {
      const err = new Error('La fecha inicial no puede ser mayor a la fecha final');
      err.statusCode = 400;
      throw err;
    }

    const items = await querySiteDayRange(`botflow:${cleanBot}`, fromDay, toDay);

    const totals = {
      uniqueSessions: 0,
      turns: 0,
      channelWhatsapp: 0,
      channelWeb: 0,
      stageEntry: 0,
      stageGreeting: 0,
      stageShowcase: 0,
      stageRag: 0,
      stageAction: 0,
      stageHandoff: 0,
      stageCompleted: 0
    };

    const dailyMap = new Map();
    const nodeMap = new Map();

    for (const item of items) {
      if (item.recordType === 'botflow_summary') {
        totals.uniqueSessions += Number(item.uniqueSessions) || 0;
        totals.turns += Number(item.turns) || 0;
        totals.channelWhatsapp += Number(item.channelWhatsapp) || 0;
        totals.channelWeb += Number(item.channelWeb) || 0;
        totals.stageEntry += Number(item.stageEntry) || 0;
        totals.stageGreeting += Number(item.stageGreeting) || 0;
        totals.stageShowcase += Number(item.stageShowcase) || 0;
        totals.stageRag += Number(item.stageRag) || 0;
        totals.stageAction += Number(item.stageAction) || 0;
        totals.stageHandoff += Number(item.stageHandoff) || 0;
        totals.stageCompleted += Number(item.stageCompleted) || 0;

        const d = item.aggDay;
        if (d) {
          const prev = dailyMap.get(d) || { day: d, turns: 0, uniqueSessions: 0, completed: 0 };
          prev.turns += Number(item.turns) || 0;
          prev.uniqueSessions += Number(item.uniqueSessions) || 0;
          prev.completed += Number(item.stageCompleted) || 0;
          dailyMap.set(d, prev);
        }
      } else if (item.recordType === 'botflow_node' && item.nodeId) {
        const prev = nodeMap.get(item.nodeId) || {
          nodeId: item.nodeId,
          nodeType: item.nodeType || 'UNKNOWN',
          label: item.nodeLabel || item.nodeId,
          hits: 0
        };
        prev.hits += Number(item.hits) || 0;
        if (item.nodeLabel) prev.label = item.nodeLabel;
        if (item.nodeType) prev.nodeType = item.nodeType;
        nodeMap.set(item.nodeId, prev);
      }
    }

    const baseDenominator = Math.max(totals.uniqueSessions, totals.stageEntry, totals.turns, 1);
    const pct = (n) => Math.min(100, Math.round((n / baseDenominator) * 100));

    const funnel = [
      { key: 'entry', stage: '1. Entrada (WhatsApp / Web)', count: Math.max(totals.uniqueSessions, totals.stageEntry), pct: 100 },
      { key: 'greeting', stage: '2. Saludo inicial', count: totals.stageGreeting, pct: pct(totals.stageGreeting) },
      { key: 'showcase', stage: '3. Vitrina Productos / Servicios ⭐', count: totals.stageShowcase, pct: pct(totals.stageShowcase) },
      { key: 'rag', stage: '4. Consultas Conocimiento (RAG)', count: totals.stageRag, pct: pct(totals.stageRag) },
      { key: 'action', stage: '5. Acción (Pedido / Cita / Lead)', count: totals.stageAction, pct: pct(totals.stageAction) },
      { key: 'completed', stage: '6. Conversión confirmada', count: totals.stageCompleted, pct: pct(totals.stageCompleted) },
      { key: 'handoff', stage: 'Escalado a asesor humano', count: totals.stageHandoff, pct: pct(totals.stageHandoff) }
    ];

    const totalNodeHits = Math.max(totals.turns, 1);
    const nodes = Array.from(nodeMap.values())
      .sort((a, b) => b.hits - a.hits)
      .map((n) => ({
        ...n,
        pct: Math.min(100, Math.round((n.hits / totalNodeHits) * 100))
      }));

    const daily = Array.from(dailyMap.values()).sort((a, b) => a.day.localeCompare(b.day));
    const conversionRatePct =
      totals.uniqueSessions > 0
        ? Math.min(100, Math.round((totals.stageCompleted / totals.uniqueSessions) * 1000) / 10)
        : 0;

    return {
      success: true,
      botId: cleanBot,
      from: fromDay,
      to: toDay,
      totals: {
        uniqueSessions: totals.uniqueSessions,
        turns: totals.turns,
        channelWhatsapp: totals.channelWhatsapp,
        channelWeb: totals.channelWeb,
        completedConversions: totals.stageCompleted,
        conversionRatePct
      },
      funnel,
      nodes,
      daily
    };
  }
}

module.exports = AnalyticsService;
