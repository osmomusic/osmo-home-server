'use strict';
// חיבור ל-AdGuard Home דרך ה-API שלו
const http = require('./http');
const config = require('./config');

function base() {
  const a = config.get().adguard;
  if (!a.url) {
    const e = new Error('AdGuard Home לא מוגדר – הגדר כתובת בעמוד ההגדרות');
    e.notConfigured = true;
    throw e;
  }
  return a;
}

function call(path, method = 'GET', body) {
  const a = base();
  return http.json(a.url.replace(/\/$/, '') + path, {
    method, body, auth: a.user ? a.user + ':' + a.pass : null, timeout: 6000
  });
}

function top(list, n = 8) {
  return (list || []).slice(0, n).map((o) => {
    const [name, count] = Object.entries(o)[0] || ['', 0];
    return { name, count };
  });
}

async function summary() {
  const [status, stats] = await Promise.all([call('/control/status'), call('/control/stats')]);
  const queries = stats.num_dns_queries || 0;
  const blocked = (stats.num_blocked_filtering || 0) + (stats.num_replaced_safebrowsing || 0) + (stats.num_replaced_parental || 0);
  return {
    url: config.get().adguard.url,
    running: !!status.running,
    protection: !!status.protection_enabled,
    version: status.version || '',
    periodHours: ((stats.dns_queries || []).length * (stats.time_units === 'days' ? 24 : 1)) || 24,
    queries,
    blocked,
    blockedPct: queries ? Math.round((blocked / queries) * 1000) / 10 : 0,
    avgMs: Math.round((stats.avg_processing_time || 0) * 1000 * 10) / 10,
    topClients: top(stats.top_clients),
    topBlocked: top(stats.top_blocked_domains),
    topQueried: top(stats.top_queried_domains)
  };
}

async function setProtection(enabled) {
  try {
    await call('/control/protection', 'POST', { enabled: !!enabled });
  } catch (e) {
    if (e.status === 404 || e.status === 405) await call('/control/dns_config', 'POST', { protection_enabled: !!enabled });
    else throw e;
  }
}

module.exports = { summary, setProtection };
