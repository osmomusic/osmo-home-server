'use strict';
// Osmo Home Server – שרת הווב הראשי
// הרצה: node server.js   (ואז לפתוח http://localhost:8420)
const http = require('http');
const fs = require('fs');
const path = require('path');

const config = require('./lib/config');
const cfg = config.load();
const auth = require('./lib/auth');
const events = require('./lib/events');
const system = require('./lib/system');
const processes = require('./lib/processes');
const adguard = require('./lib/adguard');
const tailscale = require('./lib/tailscale');
const nextcloud = require('./lib/nextcloud');
const upnp = require('./lib/upnp');
const computers = require('./lib/computers');
const network = require('./lib/network');
const remoteAccess = require('./lib/remote');
const smarthome = require('./lib/smarthome');
smarthome.init();

const VERSION = '0.1.0';
const PUBLIC_DIR = path.join(__dirname, 'public');
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json'
};

// ---------- עזרים ----------
function send(res, status, data, headers = {}) {
  const body = typeof data === 'string' ? data : JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': typeof data === 'string' ? 'text/plain; charset=utf-8' : 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...headers
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const ct = String(req.headers['content-type'] || '');
    if (!ct.startsWith('application/json')) return reject(Object.assign(new Error('צריך לשלוח JSON'), { status: 415 }));
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > 64 * 1024) { reject(Object.assign(new Error('בקשה גדולה מדי'), { status: 413 })); req.destroy(); } else chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch { reject(Object.assign(new Error('JSON לא תקין'), { status: 400 })); }
    });
    req.on('error', reject);
  });
}

function socketIp(req) {
  return String(req.socket.remoteAddress || '').replace(/^::ffff:/, '');
}

// בקשה שעוברת דרך Tailscale Serve/Funnel מגיעה מ-127.0.0.1 אבל היא בעצם מרחוק
function isProxied(req) {
  return !!(req.headers['x-forwarded-for'] || req.headers['tailscale-user-login'] || req.headers['tailscale-funnel-request'] || req.headers.forwarded);
}

function clientIp(req) {
  const ip = socketIp(req);
  if ((ip === '127.0.0.1' || ip === '::1') && req.headers['x-forwarded-for']) {
    return String(req.headers['x-forwarded-for']).split(',')[0].trim();
  }
  return ip;
}

function isLocalRequest(req) {
  const ip = socketIp(req);
  return (ip === '127.0.0.1' || ip === '::1') && !isProxied(req);
}

function settled(p) {
  return p.then((data) => ({ ok: true, data }), (e) => ({ ok: false, error: e.message, notConfigured: !!e.notConfigured, notInstalled: !!e.notInstalled }));
}

function sessionCookie(token, maxAgeSec) {
  return 'osmo_session=' + token + '; HttpOnly; SameSite=Strict; Path=/; Max-Age=' + maxAgeSec;
}

// ---------- נתיבים ----------
// access: public | user (מחובר עם סיסמה) | agent (קוד סוכן ממחשב ראשי)
const routes = [];
function route(method, pattern, access, handler) {
  const keys = [];
  const re = new RegExp('^' + pattern.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; }) + '$');
  routes.push({ method, re, keys, access, handler });
}

// כניסה והגדרה ראשונית
route('GET', '/api/session', 'public', (req) => ({
  loggedIn: auth.checkSession(req),
  needsSetup: !cfg.passwordHash,
  canSetup: !cfg.passwordHash && isLocalRequest(req),
  name: cfg.name,
  version: VERSION
}));

route('POST', '/api/setup', 'public', async (req, res, p, body) => {
  if (cfg.passwordHash) throw Object.assign(new Error('כבר הוגדרה סיסמה'), { status: 409 });
  if (!isLocalRequest(req)) throw Object.assign(new Error('את הסיסמה הראשונה יוצרים רק מהמחשב עצמו (localhost)'), { status: 403 });
  if (typeof body.password !== 'string' || body.password.length < 8) throw Object.assign(new Error('סיסמה של לפחות 8 תווים'), { status: 400 });
  cfg.passwordHash = auth.hashPassword(body.password);
  if (body.name) cfg.name = String(body.name).slice(0, 40);
  config.save();
  events.add('security', 'נוצרה סיסמת כניסה');
  const token = auth.createSession();
  return { status: 200, data: { ok: true }, headers: { 'Set-Cookie': sessionCookie(token, auth.SESSION_TTL / 1000) } };
});

route('POST', '/api/login', 'public', async (req, res, p, body) => {
  const ip = clientIp(req);
  if (!auth.allowAttempt(ip)) throw Object.assign(new Error('יותר מדי ניסיונות. נסה שוב בעוד 15 דקות'), { status: 429 });
  if (!auth.verifyPassword(body.password, cfg.passwordHash)) {
    events.add('security', 'ניסיון כניסה עם סיסמה שגויה מ-' + ip);
    throw Object.assign(new Error('סיסמה שגויה'), { status: 401 });
  }
  auth.clearAttempts(ip);
  events.add('security', 'כניסה למערכת מ-' + ip);
  const token = auth.createSession();
  return { status: 200, data: { ok: true }, headers: { 'Set-Cookie': sessionCookie(token, auth.SESSION_TTL / 1000) } };
});

route('POST', '/api/logout', 'public', (req) => {
  auth.destroySession(req);
  return { status: 200, data: { ok: true }, headers: { 'Set-Cookie': sessionCookie('', 0) } };
});

// לוח בקרה
route('GET', '/api/overview', 'user', async () => {
  const [sys, ag, ts, nc, sh] = await Promise.all([
    settled(system.info()), settled(adguard.summary()), settled(tailscale.status()), settled(nextcloud.summary()), settled(smarthome.summary())
  ]);
  const net = network.peek();
  const netSummary = net ? { ok: true, data: { scannedAt: net.scannedAt, total: net.devices.length, counts: net.counts, router: net.router } } : { ok: false, scanning: true };
  return { system: sys, adguard: ag, tailscale: ts, nextcloud: nc, network: netSummary, smarthome: sh, alerts: smarthome.openAlerts(), events: events.recent(12) };
});

// AdGuard
route('GET', '/api/adguard', 'user', () => adguard.summary());
route('POST', '/api/adguard/protection', 'user', async (req, res, p, body) => {
  await adguard.setProtection(!!body.enabled);
  events.add('adguard', body.enabled ? 'חסימת הפרסומות הופעלה' : 'חסימת הפרסומות הושבתה');
  return { ok: true };
});

// Tailscale
route('GET', '/api/tailscale', 'user', () => tailscale.status());

// פורטים בנתב
route('GET', '/api/ports', 'user', (req, res, p, body, q) => upnp.status(q.get('refresh') === '1'));
route('POST', '/api/ports', 'user', async (req, res, p, body) => {
  await upnp.add(body);
  events.add('ports', 'נפתח פורט ' + body.externalPort + ' (' + body.protocol + ') אל ' + body.internalClient + ' – ' + (body.name || ''));
  return { ok: true };
});
route('POST', '/api/ports/toggle', 'user', async (req, res, p, body) => {
  await upnp.setEnabled(body);
  events.add('ports', (body.enabled ? 'הופעל' : 'הושבת') + ' פורט ' + body.externalPort + ' (' + body.protocol + ')');
  return { ok: true };
});
route('POST', '/api/ports/delete', 'user', async (req, res, p, body) => {
  await upnp.remove(body);
  events.add('ports', 'נסגר ונמחק פורט ' + body.externalPort + ' (' + body.protocol + ')');
  return { ok: true };
});

// מחשבים ברשת
route('GET', '/api/computers', 'user', () => computers.list());
route('POST', '/api/computers', 'user', async (req, res, p, body) => {
  const c = await computers.add(body);
  events.add('computers', 'נוסף מחשב: ' + c.name);
  return c;
});
route('DELETE', '/api/computers/:id', 'user', (req, res, p) => {
  computers.remove(p.id);
  events.add('computers', 'הוסר מחשב מהרשימה');
  return { ok: true };
});
route('GET', '/api/computers/:id/system', 'user', (req, res, p) => computers.getSystem(p.id));
route('GET', '/api/computers/:id/processes', 'user', (req, res, p) => computers.getProcesses(p.id));
route('POST', '/api/computers/:id/kill', 'user', async (req, res, p, body) => {
  const name = await computers.kill(p.id, body.pid);
  events.add('computers', 'נסגר תהליך ' + (name || body.pid) + ' ב-' + computerName(p.id));
  return { ok: true, name };
});
route('POST', '/api/computers/:id/power', 'user', async (req, res, p, body) => {
  await computers.power(p.id, body.action);
  const label = { restart: 'הפעלה מחדש', shutdown: 'כיבוי', cancel: 'ביטול כיבוי/הפעלה מחדש' }[body.action];
  events.add('computers', label + ' – ' + computerName(p.id));
  return { ok: true };
});
route('POST', '/api/computers/:id/wake', 'user', async (req, res, p) => {
  await computers.wake(p.id);
  events.add('computers', 'נשלחה פקודת הדלקה (Wake-on-LAN) ל-' + computerName(p.id));
  return { ok: true };
});
route('GET', '/api/computers/:id/rdp', 'user', (req, res, p) => {
  const f = computers.rdpFile(p.id);
  return {
    status: 200, raw: f.content,
    headers: {
      'Content-Type': 'application/x-rdp',
      'Content-Disposition': "attachment; filename=\"osmo.rdp\"; filename*=UTF-8''" + encodeURIComponent(f.name) + '.rdp'
    }
  };
});

function computerName(id) {
  const c = computers.list().find((x) => x.id === id);
  return c ? c.name : id;
}

// מערכות חשמל (בית חכם)
route('GET', '/api/smarthome', 'user', () => smarthome.list());
route('POST', '/api/smarthome/:id', 'user', async (req, res, p, body) => {
  const result = await smarthome.act(p.id, body.op, body.value, body.name);
  const what = { on: 'הופעל', off: 'כובה', on_for: 'הופעל ל-' + body.value + ' דקות', stop: 'נעצר', position: 'הוזז ל-' + body.value + '%', temp: 'טמפרטורה ' + body.value + '°', mode: 'מצב ' + body.value, brightness: 'עוצמה ' + body.value + '%' }[body.op] || body.op;
  events.add('smarthome', (body.name || p.id) + ': ' + what + (result && result.deviceTimer ? ' (טיימר מובנה במכשיר)' : ''));
  return { ok: true, ...result };
});
route('POST', '/api/smarthome-alerts/:id/dismiss', 'user', (req, res, p) => {
  smarthome.dismissAlert(p.id);
  events.add('alert', 'התראה סומנה כטופלה');
  return { ok: true };
});

// ארון התקשורת
route('GET', '/api/network', 'user', (req, res, p, body, q) => network.get(q.get('refresh') === '1'));
route('POST', '/api/network/label', 'user', (req, res, p, body) => {
  network.setLabel(body);
  return { ok: true };
});
route('GET', '/api/network/:ip/connect', 'user', (req, res, p) => network.connectOptions(p.ip));
route('GET', '/api/network/:ip/rdp', 'user', (req, res, p) => {
  const f = network.rdpFor(p.ip);
  return { status: 200, raw: f.content, headers: { 'Content-Type': 'application/x-rdp', 'Content-Disposition': "attachment; filename=\"device.rdp\"; filename*=UTF-8''" + encodeURIComponent(f.name) + '.rdp' } };
});
route('GET', '/api/rooms', 'user', () => network.rooms());
route('POST', '/api/rooms', 'user', (req, res, p, body) => network.roomAdd(body.name));
route('DELETE', '/api/rooms/:name', 'user', (req, res, p) => network.roomRemove(p.name));
route('GET', '/api/cabinet', 'user', () => ({ items: network.rackList(), types: network.RACK_TYPES }));
route('POST', '/api/cabinet', 'user', (req, res, p, body) => {
  const item = network.rackAdd(body);
  events.add('cabinet', 'נוסף לארון התקשורת: ' + item.name);
  return item;
});
route('DELETE', '/api/cabinet/:id', 'user', (req, res, p) => {
  network.rackRemove(p.id);
  return { ok: true };
});
route('POST', '/api/cabinet/:id/move', 'user', (req, res, p, body) => {
  network.rackMove(p.id, body.dir);
  return { ok: true };
});

// גישה מרחוק ללוח הבקרה בלבד
route('GET', '/api/remote-access', 'user', () => remoteAccess.status());
route('POST', '/api/remote-access', 'user', async (req, res, p, body) => {
  const st = await remoteAccess.set(body.mode);
  const label = { off: 'כובתה', tailnet: 'הופעלה (רק מהמכשירים שלי)', public: 'הופעלה (מכל דפדפן, עם סיסמה)' }[body.mode];
  events.add('security', 'גישה מרחוק ללוח הבקרה ' + label);
  return st;
});

// הגדרות
route('GET', '/api/settings', 'user', () => ({
  name: cfg.name,
  port: cfg.port,
  agentToken: cfg.agentToken,
  lanIp: system.lanIp(),
  addresses: system.addresses(),
  adguard: { url: cfg.adguard.url, user: cfg.adguard.user, passSet: !!cfg.adguard.pass },
  nextcloud: { url: cfg.nextcloud.url, user: cfg.nextcloud.user, appPasswordSet: !!cfg.nextcloud.appPassword, allowSelfSigned: !!cfg.nextcloud.allowSelfSigned },
  tailscale: { cli: cfg.tailscale.cli },
  homeassistant: { url: cfg.homeassistant.url, tokenSet: !!cfg.homeassistant.token, allowSelfSigned: !!cfg.homeassistant.allowSelfSigned }
}));

route('POST', '/api/settings', 'user', (req, res, p, body) => {
  const str = (v, max = 300) => String(v == null ? '' : v).trim().slice(0, max);
  const checkUrl = (u) => {
    if (!u) return '';
    const x = new URL(u);
    if (x.protocol !== 'http:' && x.protocol !== 'https:') throw new Error('כתובת צריכה להתחיל ב-http:// או https://');
    return x.origin + x.pathname.replace(/\/$/, '');
  };
  if (body.name !== undefined) cfg.name = str(body.name, 40) || cfg.name;
  if (body.adguard) {
    cfg.adguard.url = checkUrl(str(body.adguard.url));
    cfg.adguard.user = str(body.adguard.user, 100);
    if (body.adguard.pass) cfg.adguard.pass = String(body.adguard.pass);
  }
  if (body.nextcloud) {
    cfg.nextcloud.url = checkUrl(str(body.nextcloud.url));
    cfg.nextcloud.user = str(body.nextcloud.user, 100);
    if (body.nextcloud.appPassword) cfg.nextcloud.appPassword = String(body.nextcloud.appPassword);
    cfg.nextcloud.allowSelfSigned = !!body.nextcloud.allowSelfSigned;
  }
  if (body.tailscale) cfg.tailscale.cli = str(body.tailscale.cli);
  if (body.homeassistant) {
    cfg.homeassistant.url = checkUrl(str(body.homeassistant.url));
    if (body.homeassistant.token) cfg.homeassistant.token = String(body.homeassistant.token).trim();
    cfg.homeassistant.allowSelfSigned = !!body.homeassistant.allowSelfSigned;
  }
  config.save();
  events.add('settings', 'ההגדרות עודכנו');
  return { ok: true };
});

route('POST', '/api/password', 'user', (req, res, p, body) => {
  if (!auth.verifyPassword(body.current, cfg.passwordHash)) throw Object.assign(new Error('הסיסמה הנוכחית שגויה'), { status: 401 });
  if (typeof body.password !== 'string' || body.password.length < 8) throw Object.assign(new Error('סיסמה חדשה של לפחות 8 תווים'), { status: 400 });
  cfg.passwordHash = auth.hashPassword(body.password);
  config.save();
  auth.destroyAllSessions();
  events.add('security', 'הסיסמה הוחלפה');
  const token = auth.createSession();
  return { status: 200, data: { ok: true }, headers: { 'Set-Cookie': sessionCookie(token, auth.SESSION_TTL / 1000) } };
});

route('POST', '/api/agent-token/rotate', 'user', () => {
  cfg.agentToken = require('crypto').randomBytes(24).toString('hex');
  config.save();
  events.add('security', 'נוצר קוד סוכן חדש (הקוד הישן כבר לא עובד)');
  return { agentToken: cfg.agentToken };
});

// ממשק סוכן – המחשב הראשי מדבר עם המחשב הזה
route('GET', '/agent/ping', 'agent', () => ({ ok: true, name: cfg.name, version: VERSION }));
route('GET', '/agent/system', 'agent', () => system.info());
route('GET', '/agent/processes', 'agent', () => processes.list());
route('POST', '/agent/kill', 'agent', async (req, res, p, body) => {
  const name = await processes.kill(body.pid);
  events.add('computers', 'נסגר תהליך ' + name + ' (לפי בקשה מהמחשב הראשי)');
  return { ok: true, name };
});
route('POST', '/agent/power', 'agent', async (req, res, p, body) => {
  await system.power(body.action);
  events.add('computers', 'פקודת ' + body.action + ' התקבלה מהמחשב הראשי');
  return { ok: true };
});

// ---------- קבצים סטטיים ----------
function serveStatic(req, res, pathname) {
  const isPage = /^\/(dashboard|adguard|remote|ports|computers|cabinet|electric|settings)\/?$/.test(pathname);
  let rel = pathname === '/' || isPage ? '/index.html' : pathname;
  const file = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!file.startsWith(PUBLIC_DIR + path.sep)) return send(res, 403, 'Forbidden');
  fs.readFile(file, (err, data) => {
    if (err) return send(res, 404, 'Not found');
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(data);
  });
}

// ---------- השרת ----------
const SECURITY_HEADERS = {
  'X-Frame-Options': 'DENY',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy': "default-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'"
};

const server = http.createServer(async (req, res) => {
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) res.setHeader(k, v);
  const u = new URL(req.url, 'http://localhost');
  const pathname = decodeURIComponent(u.pathname);

  if (!pathname.startsWith('/api/') && !pathname.startsWith('/agent/')) {
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Method not allowed');
    return serveStatic(req, res, pathname);
  }

  const r = routes.find((x) => x.method === req.method && x.re.test(pathname));
  if (!r) return send(res, 404, { error: 'לא נמצא' });
  const m = r.re.exec(pathname);
  const params = {};
  r.keys.forEach((k, i) => { params[k] = m[i + 1]; });

  try {
    if (r.access === 'user' && !auth.checkSession(req)) return send(res, 401, { error: 'צריך להתחבר', needLogin: true });
    if (r.access === 'agent' && !auth.safeEqual(req.headers['x-osmo-token'], cfg.agentToken)) return send(res, 401, { error: 'קוד סוכן שגוי' });
    const body = req.method === 'POST' ? await readBody(req) : {};
    const out = await r.handler(req, res, params, body, u.searchParams);
    if (out && out.raw !== undefined) {
      res.writeHead(out.status || 200, { 'Cache-Control': 'no-store', ...out.headers });
      return res.end(out.raw);
    }
    if (out && out.status && out.data !== undefined) return send(res, out.status, out.data, out.headers);
    send(res, 200, out === undefined ? { ok: true } : out);
  } catch (e) {
    const status = e.status && e.status >= 400 && e.status < 600 ? (e.status === 401 && r.access === 'user' ? 400 : e.status) : 500;
    if (status === 500) console.error('[שגיאה]', req.method, pathname, e);
    send(res, status, { error: e.message || 'שגיאה', approveUrl: e.approveUrl });
  }
});

server.on('error', (e) => {
  if (e.code === 'EADDRINUSE') console.error('הפורט ' + cfg.port + ' כבר תפוס. אולי השרת כבר רץ? אפשר לשנות "port" ב-config.json');
  else console.error(e);
  process.exit(1);
});

server.listen(cfg.port, cfg.bind, () => {
  console.log('');
  console.log('  Osmo Home Server ' + VERSION + ' · Osmo Softwares');
  console.log('  פתח בדפדפן:  http://localhost:' + cfg.port);
  const lan = system.lanIp();
  if (lan) console.log('  מהרשת הביתית: http://' + lan + ':' + cfg.port);
  const ts = system.addresses().find((a) => a.tailscale);
  if (ts) console.log('  מרחוק (Tailscale): http://' + ts.ip + ':' + cfg.port);
  if (!cfg.passwordHash) console.log('  * כניסה ראשונה: פתח את localhost במחשב הזה כדי ליצור סיסמה');
  console.log('');
});
