'use strict';
/* Osmo Home Server – ממשק הווב (Osmo Softwares) */

// ---------- עזרים ----------
const $ = (sel, root = document) => root.querySelector(sel);
const app = $('#app');

function esc(v) {
  return String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function fmtBytes(n) {
  n = Number(n) || 0;
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
  return '\u2066' + (n >= 100 || i === 0 ? Math.round(n) : n.toFixed(1)) + ' ' + u[i] + '\u2069';
}
function fmtNum(n) { return (Number(n) || 0).toLocaleString('he-IL'); }
function fmtUptime(sec) {
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  return d ? d + ' ימים ו-' + h + ' שעות' : h + ' שעות ו-' + Math.floor((sec % 3600) / 60) + ' דק׳';
}
function timeAgo(t) {
  if (!t) return '';
  const s = Math.floor((Date.now() - new Date(t).getTime()) / 1000);
  if (s < 60) return 'עכשיו';
  if (s < 3600) return 'לפני ' + Math.floor(s / 60) + ' דק׳';
  if (s < 86400) return 'לפני ' + Math.floor(s / 3600) + ' שעות';
  const d = new Date(t);
  return d.toLocaleDateString('he-IL') + ' ' + d.toLocaleTimeString('he-IL', { hour: '2-digit', minute: '2-digit' });
}
function pct(used, total) { return total ? Math.round((used / total) * 100) : 0; }

async function api(method, path, body) {
  const opts = { method, headers: {}, credentials: 'same-origin' };
  if (body !== undefined) {
    opts.headers['Content-Type'] = 'application/json';
    opts.body = JSON.stringify(body);
  }
  const r = await fetch(path, opts);
  let data = null;
  try { data = await r.json(); } catch { /* empty */ }
  if (r.status === 401 && data && data.needLogin) {
    showAuth();
    throw new Error('צריך להתחבר מחדש');
  }
  if (!r.ok) { const e = new Error((data && data.error) || 'שגיאה ' + r.status); e.data = data; throw e; }
  return data;
}

function toast(text, bad) {
  const el = document.createElement('div');
  el.className = 'toast' + (bad ? ' bad' : '');
  el.textContent = text;
  $('#toasts').appendChild(el);
  setTimeout(() => el.remove(), bad ? 7000 : 3500);
}

function confirmBox(title, text, okLabel = 'אישור', danger = true) {
  return new Promise((resolve) => {
    const bg = document.createElement('div');
    bg.className = 'modal-bg';
    bg.innerHTML = '<div class="modal" role="dialog" aria-modal="true"><h3>' + esc(title) + '</h3><p>' + esc(text) + '</p>' +
      '<div class="row" style="justify-content:flex-start"><button class="btn ' + (danger ? 'danger' : 'primary') + '" data-r="1">' + esc(okLabel) + '</button>' +
      '<button class="btn" data-r="0">ביטול</button></div></div>';
    bg.addEventListener('click', (e) => {
      const b = e.target.closest('[data-r]');
      if (b || e.target === bg) { bg.remove(); resolve(!!(b && b.dataset.r === '1')); }
    });
    document.body.appendChild(bg);
    $('[data-r="1"]', bg).focus();
  });
}

function formData(form) {
  const out = {};
  for (const el of form.elements) {
    if (!el.name) continue;
    if (el.type === 'checkbox') out[el.name] = el.checked;
    else out[el.name] = el.value;
  }
  return out;
}

const icons = {
  cloud: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#53BDEB" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 18h10a4 4 0 0 0 .6-7.95A6 6 0 0 0 6.2 9.1 4.5 4.5 0 0 0 7 18z"/></svg>',
  shield: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#00A884" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3l8 3v6c0 4.5-3.4 8.3-8 9-4.6-.7-8-4.5-8-9V6z"/><path d="M9 12l2 2 4-4"/></svg>',
  lock: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#00A884" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/></svg>',
  warn: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#FFB168" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="flex:none;margin-top:2px"><path d="M12 3l10 18H2z"/><path d="M12 10v5"/><path d="M12 18h.01"/></svg>'
};

// ---------- מצב ----------
const S = {
  session: null,
  page: '',
  token: 0,          // מתחלף בכל מעבר עמוד – עוצר רענונים של העמוד הקודם
  timers: [],
  pc: 'local',
  procFilter: '',
  lastProcs: null,
  computers: []
};

function clearTimers() {
  S.timers.forEach(clearTimeout);
  S.timers = [];
}
function every(ms, fn) {
  const tok = S.token;
  const loop = async () => {
    if (tok !== S.token) return;
    try { await fn(); } catch { /* מוצג בעמוד */ }
    if (tok === S.token) S.timers.push(setTimeout(loop, ms));
  };
  loop();
}

// ---------- כניסה ----------
async function boot() {
  computeBase();
  try {
    S.session = await api('GET', '/api/session');
  } catch (e) {
    app.innerHTML = '<div class="boot">השרת לא עונה: ' + esc(e.message) + '</div>';
    return;
  }
  if (!S.session.loggedIn) return showAuth();
  shell();
  route();
}

function showAuth() {
  clearTimers();
  S.token++;
  const s = S.session || {};
  let inner;
  if (s.needsSetup && s.canSetup) {
    inner = '<h1>ברוך הבא ל-Osmo Home Server</h1><p class="sub">צור סיסמת כניסה. איתה תיכנס מכל מכשיר – בבית או מרחוק.</p>' +
      '<form data-form="setup" class="form-col">' +
      '<label class="f">שם השרת<input class="i" name="name" value="' + esc(s.name || '') + '" maxlength="40"></label>' +
      '<label class="f">סיסמה (לפחות 8 תווים)<input class="i ltr" type="password" name="password" minlength="8" required autocomplete="new-password"></label>' +
      '<label class="f">שוב את הסיסמה<input class="i ltr" type="password" name="password2" minlength="8" required autocomplete="new-password"></label>' +
      '<button class="btn primary">צור סיסמה והיכנס</button></form>';
  } else if (s.needsSetup) {
    inner = '<h1>עוד לא הוגדרה סיסמה</h1><p class="sub" style="line-height:1.7">מטעמי אבטחה, את הסיסמה הראשונה יוצרים רק מהמחשב שעליו רץ השרת.<br>פתח שם בדפדפן: <span class="mono">http://localhost:8420</span></p>';
  } else {
    inner = '<h1>כניסה</h1><p class="sub">' + esc(s.name || 'Osmo Home Server') + '</p>' +
      '<form data-form="login" class="form-col">' +
      '<label class="f">סיסמה<input class="i ltr" type="password" name="password" required autofocus autocomplete="current-password"></label>' +
      '<button class="btn primary">היכנס</button></form>';
  }
  app.innerHTML = '<div class="auth"><div class="card"><div class="logo" style="padding:0"><i>O</i>Osmo <span>Home</span></div>' + inner +
    '<div class="small">Osmo Softwares · גרסה ' + esc(s.version || '') + '</div></div></div>';
  const first = $('input[type=password]', app);
  if (first) first.focus();
}

// ---------- מבנה ----------
const PAGES = [
  ['dashboard', 'לוח בקרה'],
  ['adguard', 'חסימת פרסומות'],
  ['remote', 'גישה מרחוק'],
  ['ports', 'פורטים בנתב'],
  ['computers', 'מחשבים ברשת'],
  ['cabinet', 'ארון התקשורת'],
  ['electric', 'מערכות חשמל'],
  ['settings', 'הגדרות']
];

// ---------- כתובות: לכל עמוד קישור משלו ----------
const ROUTING = window.OSMO_ROUTING || (location.protocol === 'file:' ? 'hash' : 'path');
let BASE = '/';
function pageIds() { return PAGES.map((p) => p[0]); }
function computeBase() {
  let p = location.pathname.replace(/index\.html$/, '');
  const segs = p.replace(/\/+$/, '').split('/');
  if (pageIds().includes(segs[segs.length - 1])) segs.pop();
  BASE = (segs.join('/') + '/').replace(/\/{2,}/g, '/');
}
function pageFromLocation() {
  const h = location.hash.replace(/^#\/?/, '').split('?')[0];
  if (h && pageIds().includes(h)) return h;
  if (ROUTING === 'path') {
    const seg = location.pathname.replace(/index\.html$/, '').replace(/\/+$/, '').split('/').pop();
    if (pageIds().includes(seg)) return seg;
  }
  return 'dashboard';
}
function pageUrl(id) {
  if (ROUTING === 'hash') return id === 'dashboard' ? '#' : '#' + id;
  return BASE + (id === 'dashboard' ? '' : id);
}
function setUrl(id, replace) {
  if (ROUTING === 'hash') {
    const h = id === 'dashboard' ? '' : '#' + id;
    if (location.hash !== h) history[replace ? 'replaceState' : 'pushState'](null, '', h || location.pathname);
  } else if (location.pathname !== pageUrl(id) || location.hash) {
    history[replace ? 'replaceState' : 'pushState'](null, '', pageUrl(id));
  }
}
function navigate(id) {
  setUrl(id);
  route();
}
window.addEventListener('popstate', () => { if (S.session && S.session.loggedIn !== false) route(); });
document.addEventListener('click', (e) => {
  if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  const a = e.target.closest && e.target.closest('a');
  if (!a || a.target === '_blank' || a.hasAttribute('download')) return;
  const href = a.getAttribute('href') || '';
  let id = a.dataset.nav || a.dataset.tab || '';
  if (!id && href.startsWith('#/')) id = href.slice(2);
  if (!id && /^#[a-z]+$/.test(href)) id = href.slice(1);
  if (!id || !pageIds().includes(id)) return;
  e.preventDefault();
  navigate(id);
});

const TABS = [
  ['dashboard', 'בית', '<path d="M3 11l9-7 9 7v9a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z"/>'],
  ['cabinet', 'ארון', '<rect x="4" y="2" width="16" height="20" rx="2"/><path d="M8 7h8M8 12h8M8 17h8"/>'],
  ['electric', 'חשמל', '<path d="M13 2L4 14h7l-1 8 9-12h-7z"/>'],
  ['computers', 'מחשבים', '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/>']
];
const tabIcon = (d) => '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + d + '</svg>';

function shell() {
  app.innerHTML = '<div class="layout">' +
    '<header class="topbar"><div class="logo" style="padding:0"><i>O</i>Osmo <span>Home</span></div><span class="tb-name">' + esc(S.session.name) + '</span></header>' +
    '<nav class="side" aria-label="תפריט">' +
    '<div class="logo"><i>O</i>Osmo <span>Home</span></div><div class="nav">' +
    PAGES.map(([id, label]) => '<a href="' + pageUrl(id) + '" data-nav="' + id + '">' + label + '</a>').join('') +
    '</div><div class="spacer"></div><a class="ext cloud-link" href="#" target="_blank" rel="noopener" hidden>פתח את הענן ↗</a>' +
    '<button class="btn sm" data-act="logout" style="margin:8px 10px 0">התנתק</button>' +
    '<div class="foot">Osmo Softwares · גרסה ' + esc(S.session.version) + '</div></nav>' +
    '<main class="main" id="main"></main>' +
    '<nav class="tabbar" aria-label="תפריט ראשי">' +
    TABS.map(([id, label, icon]) => '<a href="' + pageUrl(id) + '" data-tab="' + id + '"><span class="ti">' + tabIcon(icon) + '</span>' + label + '</a>').join('') +
    '<button data-act="more" data-tab="more"><span class="ti">' + tabIcon('<circle cx="5" cy="12" r="1.5"/><circle cx="12" cy="12" r="1.5"/><circle cx="19" cy="12" r="1.5"/>') + '</span>עוד</button></nav>' +
    '<div class="sheet-bg" id="sheet" hidden><div class="sheet" role="dialog" aria-modal="true" aria-label="עוד"><div class="sheet-handle"></div>' +
    PAGES.filter(([id]) => !TABS.find((t) => t[0] === id)).map(([id, label]) => '<a href="' + pageUrl(id) + '" data-nav="' + id + '" class="sheet-item">' + label + '</a>').join('') +
    '<a class="sheet-item cloud-link" href="#" target="_blank" rel="noopener" hidden>פתח את הענן ↗</a>' +
    '<button class="sheet-item danger" data-act="logout">התנתק</button>' +
    '<div class="small" style="text-align:center;padding:10px">Osmo Softwares · גרסה ' + esc(S.session.version) + '</div></div></div>' +
    '</div>';
  $('#sheet').addEventListener('click', (e) => {
    if (e.target.id === 'sheet' || e.target.closest('.sheet-item')) $('#sheet').hidden = true;
  });
}

function route() {
  const page = pageFromLocation();
  if (ROUTING === 'path' && location.hash) setUrl(page, true);
  const label = (PAGES.find((p) => p[0] === page) || [])[1] || '';
  document.title = (page === 'dashboard' ? '' : label + ' · ') + 'Osmo Home Server';
  clearTimers();
  S.token++;
  S.page = page;
  document.querySelectorAll('[data-nav]').forEach((a) => a.classList.toggle('active', a.dataset.nav === page));
  const inTabs = TABS.some((t) => t[0] === page);
  document.querySelectorAll('[data-tab]').forEach((a) => a.classList.toggle('active', a.dataset.tab === page || (!inTabs && a.dataset.tab === 'more')));
  const sh = $('#sheet');
  if (sh) sh.hidden = true;
  window.scrollTo(0, 0);
  const main = $('#main');
  if (!main) return;
  main.innerHTML = '<div class="empty">טוען…</div>';
  ({ dashboard, adguard: adguardPage, remote, ports, computers: computersPage, cabinet: cabinetPage, electric: electricPage, settings })[page](main);
}
window.addEventListener('hashchange', () => { if (S.session && S.session.loggedIn !== false) route(); });

// ---------- לוח בקרה ----------
function dashboard(main) {
  main.innerHTML = '<div class="head"><div><h1>' + esc(S.session.name) + '</h1><div class="sub" id="d-status">בודק שירותים…</div></div>' +
    '<div class="row"><button class="btn" data-act="refresh">רענן</button></div></div>' +
    '<div id="d-alerts"></div>' +
    '<div class="grid3"><section class="card" id="d-nc"></section><section class="card" id="d-ag"></section><section class="card" id="d-ts"></section></div>' +
    '<section class="card" id="d-net"></section>' +
    '<section class="card" id="d-home"></section>' +
    '<section class="card" id="d-sys"></section>' +
    '<div class="grid2"><section class="card" id="d-dev"></section><section class="card" id="d-ev"></section></div>';
  every(15000, loadOverview);
}

async function loadOverview() {
  const tok = S.token;
  const o = await api('GET', '/api/overview');
  if (tok !== S.token) return;
  renderNc(o.nextcloud);
  renderAg(o.adguard);
  renderTs(o.tailscale);
  renderNet(o.network);
  renderHome(o.smarthome);
  renderAlerts(o.alerts);
  renderSys(o.system);
  renderDevices(o.tailscale);
  renderEvents(o.events);
  const okCount = [o.nextcloud.ok && o.nextcloud.data.configured && !o.nextcloud.data.maintenance, o.adguard.ok && o.adguard.data.running, o.tailscale.ok && o.tailscale.data.connected].filter(Boolean).length;
  $('#d-status').innerHTML = '<span class="pill" style="color:' + (okCount === 3 ? 'var(--ok)' : 'var(--warn)') + '"><span class="dot' + (okCount === 3 ? '' : ' bad') + '"></span>' +
    okCount + ' מתוך 3 שירותים פעילים</span>' + (o.alerts && o.alerts.length ? ' <span class="pill" style="color:var(--red)"><span class="dot bad"></span>' + o.alerts.length + ' התראות</span>' : '');
  if (o.nextcloud.ok && o.nextcloud.data.url) document.querySelectorAll('.cloud-link').forEach((cl) => { cl.href = o.nextcloud.data.url; cl.hidden = false; });
}

function cardHead(icon, title, badge) {
  return '<div class="card-top"><div class="card-title">' + icon + title + '</div>' + badge + '</div>';
}
function badge(kind, text) { return '<span class="badge ' + kind + '">' + esc(text) + '</span>'; }
function notReady(r, what) {
  if (r.notConfigured) return '<div class="lines">' + esc(what) + ' עוד לא מוגדר.</div><a href="#/settings">להגדרות ←</a>';
  if (r.notInstalled) return '<div class="lines">' + esc(r.error) + '.</div><a href="https://tailscale.com/download/windows" target="_blank" rel="noopener">הורדת Tailscale ↗</a>';
  return '<div class="err">' + esc(r.error) + '</div><a href="#/settings">בדוק את ההגדרות ←</a>';
}

function renderNc(r) {
  const el = $('#d-nc');
  if (!r.ok) { el.innerHTML = cardHead(icons.cloud, 'ענן קבצים', badge('bad', 'לא זמין')) + '<div class="small">Nextcloud</div>' + notReady(r, 'Nextcloud'); return; }
  const d = r.data;
  if (!d.configured) { el.innerHTML = cardHead(icons.cloud, 'ענן קבצים', badge('off', 'לא מוגדר')) + '<div class="small">Nextcloud</div><div class="lines">הזן את כתובת ה-Nextcloud שלך בהגדרות.</div><a href="#/settings">להגדרות ←</a>'; return; }
  let extra = '';
  if (d.info && !d.info.error) {
    extra = '<div class="stats"><div class="stat"><b>' + fmtNum(d.info.files) + '</b><span>קבצים</span></div>' +
      '<div class="stat"><b>' + fmtBytes(d.info.freeSpace) + '</b><span>מקום פנוי</span></div></div>';
  } else if (d.info && d.info.error) {
    extra = '<div class="small">' + esc(d.info.error) + '</div>';
  }
  el.innerHTML = cardHead(icons.cloud, 'ענן קבצים', d.maintenance ? badge('warn', 'מצב תחזוקה') : badge('ok', 'פועל')) +
    '<div class="small">Nextcloud ' + esc(d.version) + '</div>' + extra +
    '<a href="' + esc(d.url) + '" target="_blank" rel="noopener">פתח את הענן ↗</a>';
}

function renderAg(r) {
  const el = $('#d-ag');
  if (!r.ok) { el.innerHTML = cardHead(icons.shield, 'חסימת פרסומות', badge('bad', 'לא זמין')) + '<div class="small">AdGuard Home</div>' + notReady(r, 'AdGuard Home'); return; }
  const d = r.data;
  const topC = d.topClients[0];
  const topB = d.topBlocked[0];
  el.innerHTML = cardHead(icons.shield, 'חסימת פרסומות', !d.running ? badge('bad', 'לא זמין') : d.protection ? badge('ok', 'חסימה פעילה') : badge('warn', 'חסימה מושהית')) +
    '<div class="small">AdGuard Home <span dir="ltr">' + esc(d.version) + '</span> · ב-' + d.periodHours + ' השעות האחרונות</div>' +
    '<div class="stats"><div class="stat"><b>' + fmtNum(d.queries) + '</b><span>בקשות</span></div>' +
    '<div class="stat"><b style="color:var(--accent)">' + d.blockedPct + '%</b><span>נחסמו</span></div></div>' +
    '<div class="lines">' + (topC ? 'הכי פעיל: <span class="mono">' + esc(topC.name) + '</span><br>' : '') +
    (topB ? 'נחסם הכי הרבה: <span class="mono">' + esc(topB.name) + '</span>' : '') + '</div>' +
    '<a href="#/adguard">פרטים ושליטה ←</a>';
}

function renderTs(r) {
  const el = $('#d-ts');
  if (!r.ok) { el.innerHTML = cardHead(icons.lock, 'גישה מרחוק', badge('bad', 'לא זמין')) + '<div class="small">Tailscale</div>' + notReady(r, 'Tailscale'); return; }
  const d = r.data;
  const away = d.peers.filter((p) => p.online).length;
  el.innerHTML = cardHead(icons.lock, 'גישה מרחוק', d.connected ? badge('ok', 'מחובר') : badge('warn', d.state || 'מנותק')) +
    '<div class="small">Tailscale · מוצפן WireGuard · בלי פורטים פתוחים</div>' +
    '<div class="stats"><div class="stat"><b>' + (d.peers.length + 1) + '</b><span>מכשירים ברשת</span></div>' +
    '<div class="stat"><b style="color:var(--accent)">' + away + '</b><span>מחוברים עכשיו</span></div></div>' +
    '<div class="lines">כתובת השרת: <span class="mono">' + esc(d.self.ip || '—') + '</span></div>' +
    '<a href="#/remote">כל המכשירים ←</a>';
}

function renderSys(r) {
  const el = $('#d-sys');
  if (!r.ok) { el.innerHTML = '<h2>המחשב הזה</h2><div class="err">' + esc(r.error) + '</div>'; return; }
  const d = r.data;
  const memUsed = d.mem.total - d.mem.free;
  el.innerHTML = '<div class="card-top"><h2 style="margin:0">' + esc(d.hostname) + '</h2><span class="small">' + esc(d.os) + ' · פועל ' + fmtUptime(d.uptime) + ' · IP ברשת: <span class="mono">' + esc(d.lanIp || '—') + '</span></span></div>' +
    '<div class="tiles"><div class="tile"><span class="small">מעבד</span><b>' + d.cpu + '%</b></div>' +
    '<div class="tile"><span class="small">זיכרון</span><b>' + fmtBytes(memUsed) + '</b> <span class="small" style="display:inline">/ ' + fmtBytes(d.mem.total) + '</span></div>' +
    d.disks.map((k) => '<div class="tile"><span class="small">דיסק ' + esc(k.name) + ' · פנוי ' + fmtBytes(k.free) + '</span><b>' + pct(k.total - k.free, k.total) + '%</b>' +
      '<div class="bar" style="margin-top:6px"><i style="width:' + pct(k.total - k.free, k.total) + '%"></i></div></div>').join('') + '</div>';
}

function renderDevices(r) {
  const el = $('#d-dev');
  if (!r.ok) { el.innerHTML = '<h2>מכשירים</h2><div class="empty">Tailscale לא זמין – אין רשימת מכשירים.</div>'; return; }
  const peers = r.data.peers.slice(0, 6);
  el.innerHTML = '<h2>מכשירים</h2><div class="listrows">' + (peers.length ? peers.map((p) =>
    '<div><span>' + esc(p.name) + ' <span class="small">' + esc(p.os) + '</span></span><span style="color:' + (p.online ? 'var(--ok)' : 'var(--muted)') + '">' +
    (p.online ? 'מחובר' + (p.direct ? ' · ישיר' : ' · דרך ממסר') : 'נראה ' + timeAgo(p.lastSeen)) + '</span></div>').join('')
    : '<div class="empty">עוד אין מכשירים נוספים ברשת ה-Tailscale.</div>') + '</div>';
}

function renderEvents(list) {
  const el = $('#d-ev');
  el.innerHTML = '<h2>פעילות אחרונה</h2><div class="listrows">' + (list.length ? list.slice(0, 6).map((e) =>
    '<div><span>' + esc(e.text) + '</span><span class="small" style="white-space:nowrap">' + timeAgo(e.t) + '</span></div>').join('')
    : '<div class="empty">עוד אין פעילות.</div>') + '</div>';
}

// ---------- חסימת פרסומות ----------
function adguardPage(main) {
  main.innerHTML = '<div class="head"><div><h1>חסימת פרסומות</h1><div class="sub">AdGuard Home</div></div><div class="row" id="ag-actions"></div></div><div id="ag-body"><div class="empty">טוען…</div></div>';
  every(20000, async () => {
    const tok = S.token;
    let d;
    try { d = await api('GET', '/api/adguard'); } catch (e) {
      if (tok === S.token) $('#ag-body').innerHTML = '<section class="card"><div class="err">' + esc(e.message) + '</div><a href="#/settings">להגדרות ←</a></section>';
      return;
    }
    if (tok !== S.token) return;
    $('#ag-actions').innerHTML = '<button class="btn ' + (d.protection ? 'danger' : 'primary') + '" data-act="ag-toggle" data-on="' + (d.protection ? '0' : '1') + '">' +
      (d.protection ? 'השהה חסימה' : 'הפעל חסימה') + '</button><a class="btn" href="' + esc(d.url) + '" target="_blank" rel="noopener">פתח את AdGuard ↗</a>';
    const topList = (title, arr) => '<section class="card"><h2>' + title + '</h2><div class="listrows">' +
      (arr.length ? arr.map((x) => '<div><span class="mono" style="text-align:left">' + esc(x.name) + '</span><span>' + fmtNum(x.count) + '</span></div>').join('') : '<div class="empty">אין נתונים</div>') + '</div></section>';
    $('#ag-body').innerHTML = '<section class="card"><div class="tiles">' +
      '<div class="tile"><span class="small">מצב</span><b style="color:' + (d.protection ? 'var(--ok)' : 'var(--warn)') + '">' + (!d.running ? 'לא זמין' : d.protection ? 'חסימה פעילה' : 'חסימה מושהית') + '</b></div>' +
      '<div class="tile"><span class="small">בקשות DNS (' + d.periodHours + ' ש׳)</span><b>' + fmtNum(d.queries) + '</b></div>' +
      '<div class="tile"><span class="small">נחסמו</span><b>' + fmtNum(d.blocked) + ' (' + d.blockedPct + '%)</b></div>' +
      '<div class="tile"><span class="small">זמן תגובה ממוצע</span><b>' + d.avgMs + ' ms</b></div></div></section>' +
      '<div class="grid3" style="margin-top:18px">' + topList('נחסמו הכי הרבה', d.topBlocked) + topList('המכשירים הכי פעילים', d.topClients) + topList('האתרים הכי מבוקשים', d.topQueried) + '</div>';
  });
}

// ---------- גישה מרחוק ----------
function remote(main) {
  main.innerHTML = '<div class="head"><div><h1>גישה מרחוק</h1><div class="sub">Tailscale – רשת פרטית מוצפנת בין המכשירים שלך</div></div></div><section class="card" id="ra-card"><div class="empty">טוען…</div></section><div id="ts-body"><div class="empty">טוען…</div></div>';
  loadRemoteAccess();
  every(15000, async () => {
    const tok = S.token;
    let d;
    try { d = await api('GET', '/api/tailscale'); } catch (e) {
      if (tok === S.token) $('#ts-body').innerHTML = '<section class="card"><div class="err">' + esc(e.message) + '</div>' +
        '<div class="lines">התקן את Tailscale על המחשב הזה ועל הטלפון, והתחבר לאותו חשבון.</div><a href="https://tailscale.com/download" target="_blank" rel="noopener">הורדת Tailscale ↗</a></section>';
      return;
    }
    if (tok !== S.token) return;
    const port = location.port || '8420';
    $('#ts-body').innerHTML = '<div class="banner info">' + icons.lock + '<div>מכל מכשיר שמחובר ל-Tailscale (גם מחוץ לבית) אפשר לפתוח את הלוח הזה בכתובת: ' +
      '<span class="mono">http://' + esc(d.self.ip) + ':' + esc(port) + '</span>' + (d.self.dns ? ' או <span class="mono">http://' + esc(d.self.dns) + ':' + esc(port) + '</span>' : '') + '</div></div>' +
      '<section class="card" style="margin-top:18px"><h2>מכשירים ברשת' + (d.tailnet ? ' · <span class="small">' + esc(d.tailnet) + '</span>' : '') + '</h2><div class="table-wrap"><table class="list"><thead><tr>' +
      '<th>שם</th><th>מערכת</th><th class="num">כתובת</th><th>מצב</th><th>חיבור</th></tr></thead><tbody>' +
      '<tr><td><b>' + esc(d.self.name) + '</b> <span class="small">(השרת)</span></td><td></td><td class="num mono">' + esc(d.self.ip) + '</td><td>' + badge(d.connected ? 'ok' : 'warn', d.connected ? 'מחובר' : d.state) + '</td><td></td></tr>' +
      d.peers.map((p) => '<tr><td>' + esc(p.name) + '</td><td>' + esc(p.os) + '</td><td class="num mono">' + esc(p.ip) + '</td><td>' +
        (p.online ? badge('ok', 'מחובר') : badge('off', 'נראה ' + timeAgo(p.lastSeen))) + '</td><td class="small">' +
        (p.online ? (p.direct ? 'ישיר' : 'דרך ממסר ' + esc(p.relay)) : '') + '</td></tr>').join('') +
      '</tbody></table></div></section>';
  });
}

// ---------- פורטים בנתב ----------
async function ports(main, force) {
  main.innerHTML = '<div class="head"><div><h1>פורטים בנתב</h1><div class="sub" id="pt-sub">מחפש את הנתב ברשת (UPnP)…</div></div>' +
    '<button class="btn" data-act="ports-refresh">חפש שוב</button></div><div id="pt-body"></div>';
  const tok = S.token;
  let d;
  let pcs = [];
  try {
    [d, pcs] = await Promise.all([api('GET', '/api/ports' + (force ? '?refresh=1' : '')), api('GET', '/api/computers').catch(() => [])]);
  } catch (e) {
    if (tok === S.token) $('#pt-body').innerHTML = '<section class="card"><div class="err">' + esc(e.message) + '</div></section>';
    return;
  }
  if (tok !== S.token) return;
  const body = $('#pt-body');
  if (!d.available) {
    $('#pt-sub').textContent = 'לא נמצא נתב שמאפשר שליטה';
    body.innerHTML = '<section class="card"><h2>' + esc(d.reason) + '</h2><div class="lines">' +
      'כדי לפתוח פורטים מכאן צריך להפעיל UPnP בהגדרות הנתב (בדרך כלל בכתובת 192.168.1.1 או 10.0.0.138, תחת "UPnP" או "NAT").<br>' +
      'אפשר תמיד לפתוח פורט ידנית בממשק של הנתב – תחת "Port Forwarding" / "הפניית פורטים".<br>' +
      '<b>ולרוב בכלל לא צריך:</b> לגישה שלך מבחוץ Tailscale עובד בלי שום פורט פתוח.</div></section>';
    return;
  }
  $('#pt-sub').innerHTML = 'נתב: ' + esc(d.router.name) + ' · <span class="mono">' + esc(d.router.ip) + '</span>' +
    (d.externalIp ? ' · IP חיצוני: <span class="mono">' + esc(d.externalIp) + '</span>' : '');
  const lan = pcs.filter((c) => c.lanIp);
  const options = lan.map((c) => '<option value="' + esc(c.lanIp) + '">' + esc(c.name) + ' · ' + esc(c.lanIp) + '</option>').join('');
  body.innerHTML =
    (d.behindNat ? '<div class="banner warn" style="margin-bottom:18px">' + icons.warn + '<div><strong>הנתב מקבל כתובת פרטית (' + esc(d.externalIp) + ').</strong> כנראה יש נתב נוסף לפניו או שהספק משתמש ב-CGNAT – פורט שתפתח כאן לא יהיה נגיש מהאינטרנט. Tailscale עדיין יעבוד.</div></div>' : '') +
    '<div class="banner warn">' + icons.warn + '<div><strong>כל פורט פתוח חשוף לכל האינטרנט.</strong> לגישה שלך עדיף Tailscale (בלי פורטים פתוחים). פתח פורט רק לשירות שחייב להיות ציבורי, למשל שרת משחק לחברים. לעולם אל תפתח את 3389 (שולחן עבודה מרוחק).</div></div>' +
    '<section class="card" style="margin-top:18px"><h2>פתיחת פורט חדש</h2><form data-form="port-add" class="form">' +
    '<label class="f">שם<input class="i" name="name" required maxlength="40" placeholder="שרת Minecraft" style="width:170px"></label>' +
    '<label class="f">פורט חיצוני<input class="i ltr" name="externalPort" type="number" min="1" max="65535" required style="width:110px"></label>' +
    '<label class="f">מחשב ברשת<select class="i" name="internalClient" style="width:220px">' + options + '<option value="">כתובת אחרת…</option></select></label>' +
    '<label class="f">כתובת אחרת<input class="i ltr" name="customIp" placeholder="192.168.1.33" style="width:140px"></label>' +
    '<label class="f">פורט פנימי<input class="i ltr" name="internalPort" type="number" min="1" max="65535" placeholder="כמו החיצוני" style="width:110px"></label>' +
    '<label class="f">פרוטוקול<select class="i" name="protocol" style="width:110px"><option value="TCP">TCP</option><option value="UDP">UDP</option><option value="BOTH">שניהם</option></select></label>' +
    '<button class="btn primary">פתח פורט</button></form></section>' +
    '<section class="card" style="margin-top:18px"><h2>כללים פעילים בנתב</h2><div class="table-wrap"><table class="list"><thead><tr>' +
    '<th>שם</th><th class="num">פורט חיצוני</th><th>יעד ברשת</th><th>פרוטוקול</th><th>מצב</th><th></th></tr></thead><tbody>' +
    (d.mappings.length ? d.mappings.map((m) => '<tr><td>' + esc((m.ours ? m.description.replace(/^Osmo: /, '') : m.description) || '—') + (m.ours ? '' : ' <span class="small">(לא נוצר כאן)</span>') + '</td>' +
      '<td class="num mono">' + m.externalPort + '</td><td><span class="mono">' + esc(m.internalClient) + ':' + m.internalPort + '</span></td><td>' + esc(m.protocol) + '</td>' +
      '<td>' + (m.enabled ? badge('ok', 'פתוח') : badge('off', 'סגור')) + '</td><td><div class="row" style="flex-wrap:nowrap">' +
      '<button class="btn sm" data-act="port-toggle" data-port="' + m.externalPort + '" data-proto="' + esc(m.protocol) + '" data-on="' + (m.enabled ? '0' : '1') + '">' + (m.enabled ? 'סגור' : 'פתח') + '</button>' +
      '<button class="btn sm danger" data-act="port-del" data-port="' + m.externalPort + '" data-proto="' + esc(m.protocol) + '">מחק</button></div></td></tr>').join('')
      : '<tr><td colspan="6" class="empty">אין פורטים פתוחים בנתב. מצוין.</td></tr>') +
    '</tbody></table></div></section>';
}

// ---------- מחשבים ברשת ----------
async function computersPage(main) {
  main.innerHTML = '<div class="head"><div><h1>מחשבים ברשת</h1><div class="sub">מחשבים שמריצים את Osmo Home Server · זמינים גם מרחוק דרך Tailscale</div></div>' +
    '<button class="btn" data-act="pc-add">+ הוסף מחשב</button></div><div class="pcs"><div class="pc-list" id="pc-list"></div><div class="pc-detail">' +
    '<section class="card" id="pc-info"><div class="empty">טוען…</div></section>' +
    '<section class="card"><div class="card-top"><h2 style="margin:0">מנהל המשימות</h2><div class="row"><input class="i" id="proc-filter" placeholder="חיפוש תהליך…" style="height:36px;width:200px" value="' + esc(S.procFilter) + '"><span class="small" id="proc-meta"></span></div></div>' +
    '<div class="table-wrap proc-scroll"><table class="list"><thead><tr><th>תהליך</th><th class="num">PID</th><th class="num">מעבד</th><th class="num">זיכרון</th><th></th></tr></thead><tbody id="proc-body"><tr><td colspan="5" class="empty">טוען…</td></tr></tbody></table></div></section>' +
    '</div></div>';
  $('#proc-filter').addEventListener('input', (e) => { S.procFilter = e.target.value; renderProcs(); });
  try { S.computers = await api('GET', '/api/computers'); } catch (e) { toast(e.message, true); return; }
  if (!S.computers.find((c) => c.id === S.pc)) S.pc = 'local';
  renderPcList();
  startPc();
}

function renderPcList() {
  $('#pc-list').innerHTML = S.computers.map((c) => '<button class="pc' + (c.id === S.pc ? ' sel' : '') + '" data-act="pc-pick" data-id="' + esc(c.id) + '">' +
    '<div class="n"><span>' + esc(c.name) + '</span><span class="dot" id="dot-' + esc(c.id) + '"></span></div>' +
    '<div class="small" style="margin-top:4px">' + esc(c.lanIp || (c.url ? new URL(c.url).host : '')) + '</div></button>').join('');
}

function startPc() {
  clearTimers();
  S.token++;
  S.lastProcs = null;
  const id = S.pc;
  const tok = S.token;
  $('#pc-info').innerHTML = '<div class="empty">טוען…</div>';
  $('#proc-body').innerHTML = '<tr><td colspan="5" class="empty">טוען…</td></tr>';
  every(5000, async () => {
    try {
      const d = await api('GET', '/api/computers/' + id + '/system');
      if (tok === S.token) renderPcInfo(id, d, null);
    } catch (e) {
      if (tok === S.token) renderPcInfo(id, null, e.message);
    }
  });
  every(3000, async () => {
    try {
      const d = await api('GET', '/api/computers/' + id + '/processes');
      if (tok !== S.token) return;
      S.lastProcs = d;
      renderProcs();
    } catch (e) {
      if (tok === S.token) $('#proc-body').innerHTML = '<tr><td colspan="5" class="err">' + esc(e.message) + '</td></tr>';
    }
  });
}

function renderPcInfo(id, d, error) {
  const c = S.computers.find((x) => x.id === id) || {};
  const dot = $('#dot-' + CSS.escape(id));
  if (dot) dot.className = 'dot' + (error ? ' off' : '');
  const actions = '<div class="row">' +
    '<a class="btn primary" href="/api/computers/' + encodeURIComponent(id) + '/rdp" download>שולחן עבודה מרוחק</a>' +
    '<button class="btn" data-act="pc-power" data-action="restart"' + (error ? ' disabled' : '') + '>הפעל מחדש</button>' +
    '<button class="btn" data-act="pc-power" data-action="shutdown"' + (error ? ' disabled' : '') + '>כבה</button>' +
    '<button class="btn" data-act="pc-power" data-action="cancel"' + (error ? ' disabled' : '') + '>בטל כיבוי</button>' +
    (c.local ? '' : '<button class="btn" data-act="pc-wake"' + (c.mac ? '' : ' disabled title="צריך כתובת MAC"') + '>הדלק מרחוק (Wake-on-LAN)</button>' +
      '<button class="btn danger" data-act="pc-remove">הסר מהרשימה</button>') + '</div>';
  if (error) {
    $('#pc-info').innerHTML = '<div class="card-top"><div><div style="font-size:20px;font-weight:800">' + esc(c.name) + '</div></div>' + badge('off', 'לא זמין') + '</div>' +
      '<div class="err">' + esc(error) + '</div>' + actions;
    return;
  }
  const used = d.mem.total - d.mem.free;
  const sysDisk = d.disks.find((k) => /^C:?$|^\/$/.test(k.name)) || d.disks[0];
  $('#pc-info').innerHTML = '<div class="card-top"><div><div style="font-size:20px;font-weight:800">' + esc(c.name) + '</div>' +
    '<div class="small">' + esc(d.os) + ' · ' + esc(d.lanIp || '') + ' · פועל ' + fmtUptime(d.uptime) + '</div></div>' + badge('ok', 'פועל') + '</div>' +
    '<div class="tiles"><div class="tile"><span class="small">מעבד · ' + d.cores + ' ליבות</span><b>' + d.cpu + '%</b></div>' +
    '<div class="tile"><span class="small">זיכרון · מתוך ' + fmtBytes(d.mem.total) + '</span><b>' + fmtBytes(used) + '</b></div>' +
    (sysDisk ? '<div class="tile"><span class="small">דיסק ' + esc(sysDisk.name) + ' · פנוי ' + fmtBytes(sysDisk.free) + '</span><b>' + pct(sysDisk.total - sysDisk.free, sysDisk.total) + '%</b></div>' : '') +
    '</div>' + actions;
}

function renderProcs() {
  const d = S.lastProcs;
  const tb = $('#proc-body');
  if (!d || !tb) return;
  const f = S.procFilter.trim().toLowerCase();
  const rows = d.processes.filter((p) => !f || p.name.toLowerCase().includes(f) || String(p.title).toLowerCase().includes(f)).slice(0, 150);
  $('#proc-meta').textContent = d.count + ' תהליכים' + (d.warm ? '' : ' · מודד מעבד…');
  tb.innerHTML = rows.length ? rows.map((p) => '<tr><td><span>' + esc(p.name) + '</span>' + (p.title ? ' <span class="small">' + esc(p.title.slice(0, 60)) + '</span>' : '') + '</td>' +
    '<td class="num mono">' + p.pid + '</td><td class="num">' + p.cpu.toFixed(1) + '%</td><td class="num">' + fmtBytes(p.mem) + '</td>' +
    '<td>' + (p.protected ? '<span class="small">מערכת</span>' : '<button class="btn sm danger" data-act="kill" data-pid="' + p.pid + '" data-name="' + esc(p.name) + '">סיים משימה</button>') + '</td></tr>').join('')
    : '<tr><td colspan="5" class="empty">אין תהליכים תואמים</td></tr>';
}

function addPcModal() {
  const bg = document.createElement('div');
  bg.className = 'modal-bg';
  bg.innerHTML = '<div class="modal" role="dialog" aria-modal="true"><h3>הוספת מחשב</h3>' +
    '<p>על המחשב השני מתקינים את Osmo Home Server, נכנסים אצלו להגדרות ומעתיקים את "קוד הסוכן".</p>' +
    '<form data-form="pc-add" class="form-col">' +
    '<label class="f">שם<input class="i" name="name" required maxlength="60" placeholder="מחשב סטודיו"></label>' +
    '<label class="f">כתובת (עדיף כתובת Tailscale)<input class="i ltr" name="url" required placeholder="http://100.101.102.103:8420"></label>' +
    '<label class="f">קוד הסוכן<input class="i ltr" name="token" required></label>' +
    '<label class="f">IP ברשת הביתית (לשולחן עבודה מרוחק ולפורטים)<input class="i ltr" name="lanIp" placeholder="192.168.1.20"></label>' +
    '<label class="f">כתובת MAC (להדלקה מרחוק, לא חובה)<input class="i ltr" name="mac" placeholder="AA-BB-CC-DD-EE-FF"></label>' +
    '<div class="row"><button class="btn primary">הוסף</button><button type="button" class="btn" data-close>ביטול</button></div></form></div>';
  bg.addEventListener('click', (e) => { if (e.target === bg || e.target.closest('[data-close]')) bg.remove(); });
  document.body.appendChild(bg);
  $('input', bg).focus();
}

// ---------- הגדרות ----------
async function settings(main) {
  const tok = S.token;
  let s;
  try { s = await api('GET', '/api/settings'); } catch (e) { main.innerHTML = '<div class="err">' + esc(e.message) + '</div>'; return; }
  if (tok !== S.token) return;
  main.innerHTML = '<div class="head"><div><h1>הגדרות</h1><div class="sub">כל ההגדרות נשמרות בקובץ config.json ליד התוכנה</div></div></div>' +
    '<div class="grid2">' +
    '<section class="card"><h2>כללי</h2><form data-form="settings" data-section="general" class="form-col">' +
    '<label class="f">שם השרת<input class="i" name="name" value="' + esc(s.name) + '" maxlength="40"></label>' +
    '<button class="btn primary">שמור</button></form></section>' +

    '<section class="card"><h2>קוד הסוכן של המחשב הזה</h2><div class="lines">כדי לשלוט במחשב הזה ממחשב ראשי, הדבק את הקוד בעמוד "מחשבים ברשת" שם.</div>' +
    '<input class="i ltr mono" readonly value="' + esc(s.agentToken) + '" id="agent-token">' +
    '<div class="row"><button class="btn" data-act="copy-token">העתק</button><button class="btn danger" data-act="rotate-token">צור קוד חדש</button></div>' +
    '<div class="small">כתובות המחשב: ' + s.addresses.map((a) => '<span class="mono">' + esc(a.ip) + '</span>' + (a.tailscale ? ' (Tailscale)' : '')).join(' · ') + ' · פורט ' + s.port + '</div></section>' +

    '<section class="card"><h2>AdGuard Home</h2><form data-form="settings" data-section="adguard" class="form-col">' +
    '<label class="f">כתובת<input class="i ltr" name="url" value="' + esc(s.adguard.url) + '" placeholder="http://127.0.0.1:3000"></label>' +
    '<label class="f">משתמש<input class="i ltr" name="user" value="' + esc(s.adguard.user) + '" autocomplete="off"></label>' +
    '<label class="f">סיסמה' + (s.adguard.passSet ? ' (שמורה – השאר ריק כדי לא לשנות)' : '') + '<input class="i ltr" type="password" name="pass" autocomplete="new-password"></label>' +
    '<button class="btn primary">שמור</button></form></section>' +

    '<section class="card"><h2>Nextcloud</h2><form data-form="settings" data-section="nextcloud" class="form-col">' +
    '<label class="f">כתובת<input class="i ltr" name="url" value="' + esc(s.nextcloud.url) + '" placeholder="https://cloud.example.com"></label>' +
    '<label class="f">משתמש מנהל (לא חובה – לנתוני אחסון)<input class="i ltr" name="user" value="' + esc(s.nextcloud.user) + '" autocomplete="off"></label>' +
    '<label class="f">סיסמת אפליקציה' + (s.nextcloud.appPasswordSet ? ' (שמורה)' : '') + '<input class="i ltr" type="password" name="appPassword" autocomplete="new-password"></label>' +
    '<label class="check"><input type="checkbox" name="allowSelfSigned"' + (s.nextcloud.allowSelfSigned ? ' checked' : '') + '> לקבל תעודת אבטחה עצמית (רשת ביתית)</label>' +
    '<button class="btn primary">שמור</button></form></section>' +

    '<section class="card"><h2>בית חכם (Home Assistant)</h2><form data-form="settings" data-section="homeassistant" class="form-col">' +
    '<label class="f">כתובת<input class="i ltr" name="url" value="' + esc((s.homeassistant || {}).url || '') + '" placeholder="http://192.168.1.50:8123"></label>' +
    '<label class="f">Long-Lived Access Token' + ((s.homeassistant || {}).tokenSet ? ' (שמור – השאר ריק כדי לא לשנות)' : '') + '<input class="i ltr" type="password" name="token" autocomplete="off"></label>' +
    '<label class="check"><input type="checkbox" name="allowSelfSigned"' + ((s.homeassistant || {}).allowSelfSigned !== false ? ' checked' : '') + '> לקבל תעודת אבטחה עצמית (רשת ביתית)</label>' +
    '<button class="btn primary">שמור</button></form></section>' +

    '<section class="card"><h2>Tailscale</h2><form data-form="settings" data-section="tailscale" class="form-col">' +
    '<label class="f">נתיב לתוכנה (ריק = אוטומטי)<input class="i ltr" name="cli" value="' + esc(s.tailscale.cli) + '" placeholder="C:\\Program Files\\Tailscale\\tailscale.exe"></label>' +
    '<button class="btn primary">שמור</button></form></section>' +

    '<section class="card"><h2>החלפת סיסמה</h2><form data-form="password" class="form-col">' +
    '<label class="f">סיסמה נוכחית<input class="i ltr" type="password" name="current" required autocomplete="current-password"></label>' +
    '<label class="f">סיסמה חדשה (לפחות 8 תווים)<input class="i ltr" type="password" name="password" minlength="8" required autocomplete="new-password"></label>' +
    '<button class="btn primary">החלף סיסמה</button></form></section>' +
    '</div>';
}

// ---------- מי מחובר עכשיו (לוח בקרה) ----------
const CAT_ICON = {
  router: '<path d="M4 15h16v5H4z"/><path d="M8 17.5h.01M12 15V9M8 7a6 6 0 0 1 8 0"/>',
  switch: '<rect x="3" y="8" width="18" height="8" rx="2"/><path d="M7 12h.01M10 12h.01M13 12h.01M16 12h.01"/>',
  camera: '<path d="M3 8h12v8H3z"/><path d="M15 11l6-3v8l-6-3"/>',
  iot: '<path d="M9 18h6M10 21h4M12 3a6 6 0 0 0-4 10.5c.6.6 1 1.4 1 2.5h6c0-1.1.4-1.9 1-2.5A6 6 0 0 0 12 3z"/>',
  media: '<rect x="3" y="5" width="18" height="12" rx="2"/><path d="M8 21h8"/>',
  printer: '<path d="M7 9V3h10v6"/><rect x="3" y="9" width="18" height="8" rx="2"/><path d="M7 14h10v7H7z"/>',
  nas: '<rect x="5" y="3" width="14" height="18" rx="2"/><path d="M9 7h6M9 11h6M12 17h.01"/>',
  computer: '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/>',
  phone: '<rect x="7" y="2" width="10" height="20" rx="2"/><path d="M12 18h.01"/>',
  unknown: '<circle cx="12" cy="12" r="9"/><path d="M9.5 9a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .9-1 1.7M12 17h.01"/>',
  modem: '<rect x="3" y="12" width="18" height="7" rx="2"/><path d="M7 15.5h.01M11 15.5h.01M17 12V5"/>',
  ap: '<circle cx="12" cy="15" r="2"/><path d="M8.5 11.5a5 5 0 0 1 7 0M5.5 8.5a9 9 0 0 1 13 0"/>',
  patch: '<rect x="2" y="8" width="20" height="8" rx="1"/><path d="M5 12h2M9 12h2M13 12h2M17 12h2"/>',
  nvr: '<rect x="3" y="7" width="18" height="10" rx="2"/><circle cx="8" cy="12" r="2"/><path d="M14 11h4M14 13h4"/>',
  ups: '<rect x="6" y="3" width="12" height="18" rx="2"/><path d="M13 7l-3 5h4l-3 5"/>',
  server: '<rect x="4" y="3" width="16" height="7" rx="1.5"/><rect x="4" y="14" width="16" height="7" rx="1.5"/><path d="M8 6.5h.01M8 17.5h.01"/>',
  other: '<rect x="4" y="6" width="16" height="12" rx="2"/>'
};
const CAT_COLOR = { router: '#00A884', switch: '#53BDEB', ap: '#53BDEB', modem: '#00A884', camera: '#E36B5A', iot: '#F2A93B', media: '#8E7CC3', printer: '#7C8B95', nas: '#3B82C4', nvr: '#E36B5A', computer: '#2D9C9C', phone: '#5B8DEF', ups: '#C9A227', server: '#3B82C4', patch: '#7C8B95', unknown: '#AEBAC1', other: '#AEBAC1' };
function catIcon(type, size = 22, color = '#fff') {
  return '<svg width="' + size + '" height="' + size + '" viewBox="0 0 24 24" fill="none" stroke="' + color + '" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + (CAT_ICON[type] || CAT_ICON.other) + '</svg>';
}
function avatar(type, size = 44) {
  return '<span class="av" style="width:' + size + 'px;height:' + size + 'px;background:' + (CAT_COLOR[type] || '#AEBAC1') + '">' + catIcon(type, Math.round(size / 2)) + '</span>';
}
const CAT_LABEL = { router: 'נתב', switch: 'סוויץ\' / נקודת גישה', camera: 'מצלמות', iot: 'בית חכם', media: 'טלוויזיה / מדיה', printer: 'מדפסות', nas: 'אחסון', computer: 'מחשבים', phone: 'טלפונים / טאבלטים', unknown: 'לא מזוהים' };

function renderNet(r) {
  const el = $('#d-net');
  if (!el) return;
  if (!r || !r.ok) {
    el.innerHTML = '<div class="card-top"><div class="card-title">' + catIcon('router', 22, '#00A884') + 'מי מחובר עכשיו לרשת</div>' + badge('off', 'סורק…') + '</div><div class="lines">סורק את הרשת הביתית. זה לוקח כמה שניות.</div>';
    return;
  }
  const d = r.data;
  const chips = Object.keys(CAT_LABEL).filter((k) => d.counts[k]).map((k) =>
    '<a class="chip" href="#/cabinet">' + avatar(k, 26) + '<span>' + CAT_LABEL[k] + '</span><b>' + d.counts[k] + '</b></a>').join('');
  el.innerHTML = '<div class="card-top"><div class="card-title">' + catIcon('router', 22, '#00A884') + 'מי מחובר עכשיו לרשת</div><span class="small">נסרק ' + timeAgo(d.scannedAt) + '</span></div>' +
    '<div class="stats"><div class="stat"><b>' + d.total + '</b><span>מכשירים מחוברים</span></div>' +
    (d.router ? '<div class="stat"><b style="font-size:18px;line-height:1.4">' + esc(d.router.name || d.router.model || 'נתב') + '</b><span>הנתב · <span class="mono">' + esc(d.router.ip) + '</span></span></div>' : '') + '</div>' +
    '<div class="chips">' + chips + '</div><a href="#/cabinet">לארון התקשורת ←</a>';
}

// ---------- ארון התקשורת ----------
async function cabinetPage(main, force) {
  S.cabFilter = S.cabFilter || 'all';
  main.innerHTML = '<div class="head"><div><h1>ארון התקשורת</h1><div class="sub" id="cab-sub">סורק את הרשת הביתית…</div></div>' +
    '<div class="row"><button class="btn" data-act="cab-scan">סרוק שוב</button><button class="btn primary" data-act="cab-add">+ הוסף ציוד לארון</button></div></div>' +
    '<div class="cab-layout"><section class="card rack-card"><div class="card-top"><h2 style="margin:0">הארון שלי</h2><span class="small" id="rack-count"></span></div><div class="rack" id="rack"><div class="empty" style="color:#C9D1D6">טוען…</div></div>' +
    '<div class="small">סוויץ\' רגיל (לא מנוהל), פאנל ניתוב ואל-פסק לא נראים ברשת, אז מוסיפים אותם כאן ידנית.</div></section>' +
    '<div class="cab-main"><section class="card" id="cab-router"><div class="empty">מזהה את הנתב…</div></section>' +
    '<section class="card" id="map-card"><h2>מפת הבית והרשת</h2><div class="empty">סורק…</div></section>' +
    '<section class="card"><div class="cat-tiles" id="cat-tiles"></div></section>' +
    '<section class="card"><div class="card-top"><h2 style="margin:0">מכשירים ברשת</h2><input class="i" id="dev-filter" placeholder="חיפוש לפי שם, IP או יצרן…" style="height:38px;width:240px;border-radius:20px"></div><div id="dev-list"><div class="empty">סורק… (כ-10 שניות בפעם הראשונה)</div></div></section></div></div>';
  $('#dev-filter').addEventListener('input', () => renderDevList());
  const tok = S.token;
  try {
    const [cab, rooms] = await Promise.all([api('GET', '/api/cabinet'), api('GET', '/api/rooms')]);
    if (tok !== S.token) return;
    S.cab = cab;
    S.rooms = rooms;
    renderRack();
  } catch (e) { toast(e.message, true); }
  try {
    const net = await api('GET', '/api/network' + (force ? '?refresh=1' : ''));
    if (tok !== S.token) return;
    S.net = net;
    $('#cab-sub').innerHTML = net.devices.length + ' מכשירים מחוברים ברשת <span class="mono">' + esc(net.subnets.join(', ')) + '</span> · נסרק ' + timeAgo(net.scannedAt);
    renderRack();
    renderRouter();
    renderMap();
    renderCatTiles();
    renderDevList();
  } catch (e) {
    if (tok === S.token) $('#dev-list').innerHTML = '<div class="err">' + esc(e.message) + '</div>';
  }
}

function renderRouter() {
  const r = S.net.router;
  const el = $('#cab-router');
  if (!r) { el.innerHTML = '<h2>הנתב</h2><div class="lines">לא זוהה נתב. ייתכן שהמחשב מחובר דרך רשת אחרת.</div>'; return; }
  el.innerHTML = '<div class="dev-row" style="border:none;padding:0">' + avatar('router', 56) +
    '<div><div style="font-size:18px;font-weight:700">' + esc(r.name || 'הנתב שלך') + '</div>' +
    '<div class="small">' + esc([r.vendor, r.model].filter(Boolean).join(' · ') || 'היצרן לא מפרסם את הדגם') + '</div></div>' +
    '<div style="text-align:left"><div class="mono">' + esc(r.ip) + '</div><a href="http://' + esc(r.ip) + '" target="_blank" rel="noopener">ממשק הנתב ↗</a></div></div>';
}

function renderCatTiles() {
  const c = S.net.counts;
  const tiles = [['all', 'הכול', S.net.devices.length]].concat(Object.keys(CAT_LABEL).map((k) => [k, CAT_LABEL[k], c[k] || 0]));
  $('#cat-tiles').innerHTML = tiles.map(([k, label, n]) =>
    '<button class="cat' + (S.cabFilter === k ? ' sel' : '') + (n || k === 'all' ? '' : ' zero') + '" data-act="cab-filter" data-cat="' + k + '">' +
    (k === 'all' ? '<span class="av" style="width:34px;height:34px;background:#54656F">' + catIcon('switch', 17) + '</span>' : avatar(k, 34)) +
    '<b>' + n + '</b><span>' + label + '</span></button>').join('');
}

function renderDevList() {
  if (!S.net) return;
  const q = ($('#dev-filter') ? $('#dev-filter').value : '').trim().toLowerCase();
  const list = S.net.devices.filter((d) => (S.cabFilter === 'all' || d.category === S.cabFilter) &&
    (!q || [d.name, d.ip, d.mac, d.vendor, d.model, d.hostname].join(' ').toLowerCase().includes(q)));
  $('#dev-list').innerHTML = list.length ? list.map((d) =>
    '<div class="dev-row">' + avatar(d.category) +
    '<div style="min-width:0"><div class="dev-name">' + esc(d.name || 'מכשיר ללא שם') + (d.self ? ' <span class="badge ok">המחשב הזה</span>' : '') + (d.gateway ? ' <span class="badge ok">נתב</span>' : '') + '</div>' +
    '<div class="small">' + esc([d.categoryLabel, d.vendor, d.model].filter(Boolean).join(' · ')) + (d.randomMac ? ' · כתובת MAC פרטית' : '') + '</div>' +
    '<div class="seen">' + d.seenBy.map((x) => '<span>' + esc(x) + '</span>').join('') + '</div></div>' +
    '<div class="dev-side"><div class="mono">' + esc(d.ip) + '</div><div class="small mono">' + esc(d.mac || '') + '</div>' +
    '<div class="row" style="gap:6px;justify-content:flex-end"><button class="btn sm primary" data-act="dev-connect" data-ip="' + esc(d.ip) + '">התחבר</button>' +
    (d.mac ? '<button class="btn sm" data-act="dev-edit" data-mac="' + esc(d.mac) + '">שם וסוג</button>' : '') + '</div></div></div>').join('')
    : '<div class="empty">אין מכשירים בקטגוריה הזו.</div>';
}

function renderRack() {
  const items = (S.cab && S.cab.items) || [];
  const online = new Set(S.net ? S.net.devices.map((d) => d.ip) : []);
  $('#rack-count').textContent = items.length ? items.length + ' יחידות' : '';
  $('#rack').innerHTML = items.length ? items.map((it, i) => {
    const st = !it.ip ? '' : !S.net ? '<span class="led"></span>' : online.has(it.ip) ? '<span class="led on" title="מחובר"></span>' : '<span class="led off" title="לא נראה ברשת"></span>';
    return '<div class="ru">' + avatar(it.type, 36) +
      '<div style="min-width:0"><div class="ru-name">' + esc(it.name) + '</div><div class="ru-sub">' + esc([S.cab.types[it.type], it.model, it.ports ? it.ports + ' פורטים' : ''].filter(Boolean).join(' · ')) + '</div>' +
      (it.ip ? '<div class="ru-sub mono">' + esc(it.ip) + '</div>' : '') + (it.notes ? '<div class="ru-sub">' + esc(it.notes) + '</div>' : '') + '</div>' +
      '<div class="ru-side">' + st + '<div class="ru-btns">' +
      '<button class="ru-btn" data-act="rack-move" data-id="' + it.id + '" data-dir="up" aria-label="הזז למעלה"' + (i === 0 ? ' disabled' : '') + '>▲</button>' +
      '<button class="ru-btn" data-act="rack-move" data-id="' + it.id + '" data-dir="down" aria-label="הזז למטה"' + (i === items.length - 1 ? ' disabled' : '') + '>▼</button>' +
      '<button class="ru-btn" data-act="rack-del" data-id="' + it.id + '" aria-label="הסר">✕</button></div></div></div>';
  }).join('') : '<div class="rack-empty">הארון ריק.<br>הוסף את הנתב, הסוויץ\', ה-NAS ושאר הציוד שלך.</div>';
}

function modalForm(title, inner, formName) {
  const bg = document.createElement('div');
  bg.className = 'modal-bg';
  bg.innerHTML = '<div class="modal" role="dialog" aria-modal="true"><h3>' + esc(title) + '</h3><form data-form="' + formName + '" class="form-col">' + inner +
    '<div class="row"><button class="btn primary">שמור</button><button type="button" class="btn" data-close>ביטול</button></div></form></div>';
  bg.addEventListener('click', (e) => { if (e.target === bg || e.target.closest('[data-close]')) bg.remove(); });
  document.body.appendChild(bg);
  const f = $('input,select', bg);
  if (f) f.focus();
}

// ---------- מפת הבית והרשת ----------
function mapLayout() {
  const devs = S.net.devices;
  const router = devs.find((d) => d.gateway);
  const cats = Object.keys(CAT_LABEL).filter((k) => k !== 'router' && devs.some((d) => d.category === k && !d.gateway));
  const nodes = [];
  const links = [];
  const catPos = {};
  const n = Math.max(cats.length, 1);
  cats.forEach((k, i) => {
    const a = (-90 + (i + 0.5) * 360 / n) * Math.PI / 180;
    const cx = Math.cos(a) * 165;
    const cy = Math.sin(a) * 165;
    catPos[k] = { x: cx, y: cy, a };
    links.push([0, 0, cx, cy, k]);
    const list = devs.filter((d) => d.category === k && !d.gateway);
    const span = Math.min((360 / n) * 0.86, list.length * 17) * Math.PI / 180;
    list.forEach((d, j) => {
      const t = list.length === 1 ? 0 : (j / (list.length - 1) - 0.5) * span;
      const r = 300 + (j % 2) * 46;
      const x = Math.cos(a + t) * r;
      const y = Math.sin(a + t) * r;
      nodes.push({ d, x, y, k });
      links.push([cx, cy, x, y, k]);
    });
  });
  return { router, cats, catPos, nodes, links };
}

function bboxFor(points, pad) {
  const xs = points.map((p) => p[0]);
  const ys = points.map((p) => p[1]);
  const x0 = Math.min(...xs) - pad, x1 = Math.max(...xs) + pad, y0 = Math.min(...ys) - pad, y1 = Math.max(...ys) + pad;
  const size = Math.max(x1 - x0, y1 - y0);
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
  return [cx - size / 2, cy - size / 2, size, size];
}

function svgIcon(type, x, y, size, color) {
  const s = size / 24;
  return '<g transform="translate(' + (x - size / 2) + ',' + (y - size / 2) + ') scale(' + s + ')" fill="none" stroke="' + (color || '#fff') + '" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" pointer-events="none">' + (CAT_ICON[type] || CAT_ICON.other) + '</g>';
}

function shortName(t, n) { t = String(t || ''); return t.length > n ? t.slice(0, n - 1) + '…' : t; }

function renderMap() {
  const el = $('#map-card');
  if (!el || !S.net) return;
  S.map = S.map || { view: 'net', focus: null, sel: null };
  const m = S.map;
  el.innerHTML = '<div class="card-top"><h2 style="margin:0">מפת הבית והרשת</h2><div class="seg" role="tablist">' +
    '<button role="tab" class="' + (m.view === 'net' ? 'on' : '') + '" data-act="map-view" data-view="net">מפת רשת</button>' +
    '<button role="tab" class="' + (m.view === 'home' ? 'on' : '') + '" data-act="map-view" data-view="home">מפת הבית</button></div></div>' +
    '<div id="map-body"></div><div id="map-detail" class="map-detail"></div>';
  if (m.view === 'net') renderNetMap(); else renderHomeMap();
  renderMapDetail();
}

function renderNetMap() {
  const m = S.map;
  const L = mapLayout();
  const focusPts = m.focus ? [[L.catPos[m.focus].x, L.catPos[m.focus].y]].concat(L.nodes.filter((n) => n.k === m.focus).map((n) => [n.x, n.y])) : null;
  const vb = focusPts ? bboxFor(focusPts, 70) : [-420, -420, 840, 840];
  const showLabels = !!m.focus || L.nodes.length <= 14;
  const dim = (k) => (m.focus && k !== m.focus ? ' dim' : '');
  let svg = '<svg class="netmap" viewBox="' + vb.join(' ') + '" role="img" aria-label="מפת הרשת: הנתב במרכז, סוגי המכשירים סביבו והמכשירים עצמם בחוץ">';
  svg += L.links.map(([x1, y1, x2, y2, k]) => '<line class="ln' + dim(k) + '" x1="' + x1 + '" y1="' + y1 + '" x2="' + x2 + '" y2="' + y2 + '" stroke="' + (CAT_COLOR[k] || '#AEBAC1') + '"/>').join('');
  // נתב במרכז
  const rsel = L.router && m.sel === L.router.ip ? ' sel' : '';
  svg += '<g class="nd router' + rsel + '" data-dev="' + (L.router ? esc(L.router.ip) : '') + '" tabindex="0"><circle r="46" fill="#00A884"/>' + svgIcon('router', 0, -6, 34) +
    '<text y="30" class="t-in">נתב</text></g>';
  // קטגוריות
  L.cats.forEach((k) => {
    const p = L.catPos[k];
    const cnt = S.net.devices.filter((d) => d.category === k && !d.gateway).length;
    svg += '<g class="nd cat' + dim(k) + (m.focus === k ? ' sel' : '') + '" data-cat="' + k + '" tabindex="0" transform="translate(' + p.x + ',' + p.y + ')">' +
      '<circle r="34" fill="#fff" stroke="' + CAT_COLOR[k] + '" stroke-width="4"/>' + svgIcon(k, 0, -4, 26, CAT_COLOR[k]) +
      '<circle cx="24" cy="-24" r="13" fill="' + CAT_COLOR[k] + '"/><text x="24" y="-19.5" class="t-badge">' + cnt + '</text>' +
      '<text y="52" class="t-cat">' + esc(CAT_LABEL[k]) + '</text></g>';
  });
  // מכשירים
  L.nodes.forEach((n) => {
    const sel = m.sel === n.d.ip ? ' sel' : '';
    svg += '<g class="nd dev' + dim(n.k) + sel + '" data-dev="' + esc(n.d.ip) + '" tabindex="0" transform="translate(' + n.x + ',' + n.y + ')">' +
      '<circle class="hit" r="26" fill="transparent"/><circle r="19" fill="' + CAT_COLOR[n.k] + '"/>' + svgIcon(n.k, 0, 0, 20) +
      (showLabels || sel ? '<text y="35" class="t-dev">' + esc(shortName(n.d.name || n.d.ip, 13)) + '</text>' : '') + '</g>';
  });
  svg += '</svg>';
  $('#map-body').innerHTML = '<div class="map-hint">' + (m.focus ? '<button class="btn sm" data-act="map-back">→ כל הרשת</button> <span>' + esc(CAT_LABEL[m.focus]) + '</span>' : 'גע בסוג כדי להתקרב, ובמכשיר כדי לראות פרטים') + '</div>' + svg;
}

function renderHomeMap() {
  const devs = S.net.devices;
  const rooms = S.rooms || [];
  const chip = (d) => '<button class="room-dev' + (S.map.sel === d.ip ? ' sel' : '') + '" data-act="map-sel" data-ip="' + esc(d.ip) + '" title="' + esc(d.name || d.ip) + '">' +
    avatar(d.category, 38) + '<span>' + esc(shortName(d.name || d.ip, 14)) + '</span></button>';
  const roomHtml = (name, list, extra) => '<div class="room' + (extra || '') + '"><div class="room-name"><span>' + esc(name) + '</span>' +
    (extra ? '' : '<button class="room-x" data-act="room-del" data-room="' + esc(name) + '" aria-label="מחק חדר">✕</button>') + '</div>' +
    '<div class="room-devs">' + (list.length ? list.map(chip).join('') : '<span class="small">ריק</span>') + '</div></div>';
  const unassigned = devs.filter((d) => !d.room || !rooms.includes(d.room));
  $('#map-body').innerHTML = '<div class="map-hint">גע במכשיר כדי לראות פרטים. כדי לשייך מכשיר לחדר: "שם, סוג וחדר".</div>' +
    '<div class="house"><div class="roof"></div><div class="rooms">' + rooms.map((r) => roomHtml(r, devs.filter((d) => d.room === r))).join('') +
    '<button class="room add" data-act="room-add"><span>+ הוסף חדר</span></button></div></div>' +
    (unassigned.length ? roomHtml('לא משויכים לחדר (' + unassigned.length + ')', unassigned, ' tray') : '');
}

function renderMapDetail() {
  const el = $('#map-detail');
  const d = S.map.sel && S.net.devices.find((x) => x.ip === S.map.sel);
  if (!d) { el.innerHTML = ''; el.hidden = true; return; }
  el.hidden = false;
  el.innerHTML = '<div class="dev-row" style="border:none;padding:0">' + avatar(d.category, 52) +
    '<div style="min-width:0"><div class="dev-name" style="font-size:17px">' + esc(d.name || 'מכשיר ללא שם') + '</div>' +
    '<div class="small">' + esc([d.categoryLabel, d.vendor, d.model].filter(Boolean).join(' · ')) + '</div>' +
    '<div class="small">חדר: <b>' + esc(d.room || 'לא משויך') + '</b></div></div>' +
    '<button class="room-x" data-act="map-close" aria-label="סגור" style="align-self:flex-start">✕</button></div>' +
    '<div class="tiles" style="margin-top:4px"><div class="tile"><span class="small">כתובת IP</span><b class="mono" style="font-size:15px">' + esc(d.ip) + '</b></div>' +
    '<div class="tile"><span class="small">MAC</span><b class="mono" style="font-size:13px">' + esc(d.mac || '—') + '</b></div></div>' +
    '<div class="seen">' + d.seenBy.map((x) => '<span>' + esc(x) + '</span>').join('') + '</div>' +
    '<div class="row"><button class="btn primary sm" data-act="dev-connect" data-ip="' + esc(d.ip) + '">התחבר</button>' + (d.mac ? '<button class="btn sm" data-act="dev-edit" data-mac="' + esc(d.mac) + '">שם, סוג וחדר</button>' : '') + '</div>';
  if (window.innerWidth < 760) el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}


// ---------- מערכות חשמל (בית חכם) ----------
Object.assign(CAT_ICON, {
  boiler: '<rect x="6" y="3" width="12" height="18" rx="4"/><path d="M12 9c1.5 1.6 2 2.6 2 3.6a2 2 0 0 1-4 0c0-1 .5-2 2-3.6z"/>',
  ac: '<path d="M12 2v20M4.9 6.5l14.2 11M4.9 17.5l14.2-11M9 4l3 2 3-2M9 20l3-2 3 2"/>',
  shutter: '<rect x="4" y="3" width="16" height="18" rx="1.5"/><path d="M4 7h16M4 11h16M4 15h16"/>',
  light: '<path d="M9 18h6M10 21h4M12 3a6 6 0 0 0-4 10.5c.6.6 1 1.4 1 2.5h6c0-1.1.4-1.9 1-2.5A6 6 0 0 0 12 3z"/>',
  plug: '<path d="M9 2v6M15 2v6M6 8h12v3a6 6 0 0 1-12 0zM12 17v5"/>',
  fan: '<circle cx="12" cy="12" r="2"/><path d="M12 10c0-4 1-7 4-7 2 0 2 3-1 5M14 12c4 0 7 1 7 4 0 2-3 2-5-1M12 14c0 4-1 7-4 7-2 0-2-3 1-5M10 12c-4 0-7-1-7-4 0-2 3-2 5 1"/>'
});
Object.assign(CAT_COLOR, { boiler: '#F08A24', ac: '#3BA6E8', shutter: '#8E7CC3', light: '#E8B007', plug: '#2D9C9C', fan: '#53BDEB' });
const SH_KINDS = [['all', 'הכול'], ['boiler', 'דוד שמש'], ['ac', 'מיזוג'], ['shutter', 'תריסים'], ['light', 'תאורה'], ['plug', 'שקעים'], ['fan', 'מאווררים']];
const HVAC_LABEL = { off: 'כבוי', cool: 'קירור', heat: 'חימום', auto: 'אוטומטי', heat_cool: 'אוטומטי', dry: 'ייבוש', fan_only: 'מאוורר' };
const PENDING_TIMEOUT = 30000;
S.pending = {};

// טקסט מצב אחיד לכל המסכים
function statusText(i) {
  if (i.status === 'unknown') return 'מצב לא ידוע';
  if (i.kind === 'shutter') {
    if (i.position != null) return i.position <= 0 ? 'סגור' : i.position >= 100 ? 'פתוח לגמרי' : 'פתוח ' + i.position + '%';
    return i.status === 'on' ? 'פתוח' : 'סגור';
  }
  if (i.kind === 'ac') return i.status === 'on' ? (HVAC_LABEL[i.state] || 'פועל') : 'כבוי';
  return i.status === 'on' ? 'דולק' : 'כבוי';
}

function powerText(p) {
  if (!p || p.totalW == null) return 'אין נתוני מדידת הספק';
  return 'הספק נמדד: <b dir="ltr">' + fmtNum(p.totalW) + ' W</b> <span class="small">(' + p.reporting + ' מתוך ' + p.devices + ' מכשירים מדווחים)</span>';
}

function alertsBanner(list) {
  if (!list || !list.length) return '';
  return list.map((a) => '<div class="banner alert" role="alert">' +
    '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#B42318" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="flex:none;margin-top:2px"><path d="M12 3l10 18H2z"/><path d="M12 10v5"/><path d="M12 18h.01"/></svg>' +
    '<div style="flex:1"><b>' + esc(a.name) + '</b> – ' + esc(a.text) + ' <span class="small">(' + timeAgo(a.at) + ')</span></div>' +
    '<button class="btn sm" data-act="alert-dismiss" data-id="' + esc(a.id) + '">בדקתי, סגור</button></div>').join('');
}

function renderAlerts(list) {
  const el = $('#d-alerts');
  if (el) el.innerHTML = alertsBanner(list);
}

function renderHome(r) {
  const el = $('#d-home');
  if (!el) return;
  if (!r || !r.ok) {
    el.innerHTML = '<div class="card-top"><div class="card-title">' + catIcon('boiler', 22, '#F08A24') + 'מערכות חשמל</div>' + badge(r && r.notConfigured ? 'off' : 'warn', r && r.notConfigured ? 'לא מחובר' : 'אין קשר') + '</div>' +
      '<div class="lines">' + (r && r.notConfigured ? 'חבר את הבית החכם כדי לשלוט בדוד, במזגנים ובתריסים מכאן.' : 'אין קשר עם הבית החכם כרגע. ' + esc(r ? r.error : '')) + '</div><a href="#/electric">למערכות החשמל ←</a>';
    return;
  }
  const d = r.data;
  const b = d.boiler[0];
  const bText = !b ? '' : b.timerStatus === 'failed' ? 'כיבוי לא אושר!' : b.status === 'unknown' ? 'מצב לא ידוע' : b.status === 'on' ? 'דולק' + (b.timerEndsAt ? ' · עוד ' + Math.max(1, Math.round((b.timerEndsAt - Date.now()) / 60000)) + ' דק׳' : '') : 'כבוי';
  el.innerHTML = '<div class="card-top"><div class="card-title">' + catIcon('boiler', 22, '#F08A24') + 'מערכות חשמל</div><span class="small">' + powerText(d.power) + '</span></div>' +
    '<div class="chips">' +
    (b ? '<a class="chip' + (b.timerStatus === 'failed' ? ' chip-bad' : b.status === 'unknown' ? ' chip-warn' : '') + '" href="#/electric">' + avatar('boiler', 26) + '<span>דוד שמש</span><b>' + bText + '</b></a>' : '') +
    (d.acTotal ? '<a class="chip" href="#/electric">' + avatar('ac', 26) + '<span>מזגנים פועלים</span><b>' + d.acOn + '/' + d.acTotal + '</b></a>' : '') +
    (d.shuttersTotal ? '<a class="chip" href="#/electric">' + avatar('shutter', 26) + '<span>תריסים פתוחים</span><b>' + d.shuttersOpen + '/' + d.shuttersTotal + '</b></a>' : '') +
    '<a class="chip" href="#/electric">' + avatar('light', 26) + '<span>אורות דולקים</span><b>' + d.lightsOn + '</b></a>' +
    (d.unknown ? '<a class="chip chip-warn" href="#/electric"><span>מצב לא ידוע</span><b>' + d.unknown + '</b></a>' : '') + '</div>' +
    '<a href="#/electric">לכל מערכות החשמל ←</a>';
}

function electricPage(main) {
  S.shFilter = S.shFilter || 'all';
  main.innerHTML = '<div class="head"><div><h1>מערכות חשמל</h1><div class="sub" id="sh-sub">מתחבר לבית החכם…</div></div></div>' +
    '<div id="sh-alerts"></div><div id="sh-stale"></div><div class="seg sh-filter" id="sh-filter"></div><div id="sh-body"><div class="empty">טוען…</div></div>';
  shPoll();
}

function shPoll() {
  const tok = S.token;
  const pid = S.shPollId = (S.shPollId || 0) + 1;
  const alive = () => tok === S.token && pid === S.shPollId;
  const loop = async () => {
    if (!alive()) return;
    try { await loadSmartHome(); } catch { /* מוצג בעמוד */ }
    if (alive()) S.timers.push(setTimeout(loop, Object.keys(S.pending).length ? 2000 : 8000));
  };
  loop();
}

async function loadSmartHome() {
  const tok = S.token;
  let d;
  try { d = await api('GET', '/api/smarthome'); } catch (e) {
    if (tok !== S.token) return;
    if (S.sh && !(e.data && e.data.error && /לא מחובר/.test(e.data.error))) {
      // אבד הקשר: לא מציגים "כבוי" – כל המכשירים במצב לא ידוע, עם זמן העדכון האחרון
      S.sh.items.forEach((i) => { i.status = 'unknown'; i.available = false; });
      $('#sh-stale').innerHTML = '<div class="banner warn"><div><b>אין קשר עם הבית החכם.</b> המצבים לא ידועים כרגע. עדכון אחרון התקבל ' + timeAgo(S.sh.at) + '. ' + esc(e.message) + '</div></div>';
      renderSmartHome();
      return;
    }
    $('#sh-sub').textContent = 'הבית החכם לא מחובר';
    $('#sh-filter').innerHTML = '';
    $('#sh-body').innerHTML = shSetupCard(e.message);
    return;
  }
  if (tok !== S.token) return;
  $('#sh-stale').innerHTML = '';
  const busy = document.activeElement && document.activeElement.type === 'range';
  S.sh = d;
  // אישור פקודות: מחכים שהמכשיר ידווח על המצב המבוקש
  for (const [id, p] of Object.entries(S.pending)) {
    const i = d.items.find((x) => x.id === id);
    if (i && p.expect && i.status === p.expect) delete S.pending[id];
    else if (i && !p.expect && Date.now() - p.since > 3000) delete S.pending[id];
    else if (Date.now() - p.since > PENDING_TIMEOUT) {
      delete S.pending[id];
      toast((i ? i.name : id) + ' לא אישר את הפקודה. בדוק את המכשיר.', true);
    }
  }
  $('#sh-alerts').innerHTML = alertsBanner(d.alerts);
  $('#sh-sub').innerHTML = d.items.length + ' מערכות · ' + powerText(d.power);
  const counts = {};
  d.items.forEach((i) => { counts[i.kind] = (counts[i.kind] || 0) + 1; });
  $('#sh-filter').innerHTML = SH_KINDS.filter(([k]) => k === 'all' || counts[k]).map(([k, l]) =>
    '<button class="' + (S.shFilter === k ? 'on' : '') + '" data-act="sh-filter" data-kind="' + k + '">' + l + (k === 'all' ? '' : ' ' + counts[k]) + '</button>').join('');
  if (!busy) renderSmartHome();
}

function shSetupCard(msg) {
  return '<section class="card"><div class="card-top"><h2 style="margin:0">חיבור הבית החכם</h2>' + badge('off', 'לא מחובר') + '</div>' +
    '<div class="lines">Osmo שולט בדוד השמש, במזגנים, בתריסים, בתאורה ובשקעים דרך <b>Home Assistant</b> – תוכנה חינמית שמדברת עם מאות מותגים: ' +
    'Switcher, Shelly, Sonoff, Tuya / Smart Life, Philips Hue, Sensibo ו-Broadlink (למזגנים רגילים עם שלט), ועוד.</div>' +
    '<ol class="steps"><li>מתקינים Home Assistant (על המחשב הזה או על Raspberry Pi) ומוסיפים בו את המכשירים.</li>' +
    '<li>ב-Home Assistant: הפרופיל שלך ← אבטחה ← <b>Long-Lived Access Token</b> ← יצירה והעתקה.</li>' +
    '<li>כאן ב<a href="#/settings">הגדרות</a>: מדביקים את הכתובת (למשל <span class="mono">http://192.168.1.50:8123</span>) ואת הטוקן.</li></ol>' +
    (msg ? '<div class="small">' + esc(msg) + '</div>' : '') + '<a class="btn primary" href="#/settings">לחיבור בהגדרות</a></section>';
}

function sw(item, pending) {
  const cls = item.status === 'on' ? ' on' : item.status === 'unknown' ? ' unknown' : '';
  return '<button class="sw' + cls + (pending ? ' pending' : '') + '" role="switch" aria-checked="' + (item.status === 'unknown' ? 'mixed' : item.status === 'on') + '" aria-label="' + esc(item.name) + '" data-act="sh-toggle" data-id="' + esc(item.id) + '"' + (pending ? ' disabled' : '') + '><span></span></button>';
}

function stateLine(i, pending) {
  if (pending) return '<span class="pend"><span class="spin" aria-hidden="true"></span>ממתין לאישור מהמכשיר…</span>';
  const txt = statusText(i);
  if (i.status === 'unknown') return '<span class="unk">' + txt + '</span>' + (i.lastUpdated ? ' · עדכון אחרון ' + timeAgo(i.lastUpdated) : '');
  return txt + (i.power != null && i.status === 'on' ? ' · <span dir="ltr">' + fmtNum(i.power) + ' W</span>' : '');
}

function shCard(i) {
  const pending = !!S.pending[i.id];
  const head = '<div class="sh-head">' + avatar(i.kind, 42) + '<div style="min-width:0"><div class="sh-name">' + esc(i.name) + '</div><div class="small">' + stateLine(i, pending) + '</div></div>' +
    (['ac', 'shutter', 'boiler'].includes(i.kind) ? '' : sw(i, pending)) + '</div>';
  let body = '';
  if (i.kind === 'boiler') {
    const left = i.timerEndsAt ? Math.max(1, Math.round((i.timerEndsAt - Date.now()) / 60000)) : 0;
    const cls = i.status === 'on' ? ' on' : i.status === 'unknown' ? ' unknown' : '';
    let state;
    if (pending) state = '<span class="pend"><span class="spin" aria-hidden="true"></span>ממתין לאישור מהמכשיר…</span>';
    else if (i.timerStatus === 'failed') state = '<span class="unk">הטיימר הסתיים אבל הכיבוי לא אושר</span>';
    else if (i.status === 'unknown') state = '<span class="unk">מצב לא ידוע</span>' + (i.lastUpdated ? ' · עדכון אחרון ' + timeAgo(i.lastUpdated) : '');
    else if (i.status === 'on') state = 'דולק' + (left ? ' · נכבה בעוד <b>' + left + ' דק׳</b>' + (i.deviceTimer ? ' <span class="small">(טיימר במכשיר)</span>' : '') : '');
    else state = 'כבוי';
    body = '<div class="boiler"><button class="power' + cls + (pending ? ' pending' : '') + '" data-act="sh-toggle" data-id="' + esc(i.id) + '" aria-pressed="' + (i.status === 'on') + '"' + (pending ? ' disabled' : '') +
      ' aria-label="' + (i.status === 'on' ? 'כבה' : i.status === 'unknown' ? 'כבה (המצב לא ידוע)' : 'הדלק') + ' את ' + esc(i.name) + '">' +
      (i.status === 'unknown' && !pending ? '<b style="font-size:34px">?</b>' : '<svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M12 3v8M7 6.5a7 7 0 1 0 10 0"/></svg>') + '</button>' +
      '<div class="boiler-state">' + state + '</div>' +
      (i.status === 'unknown' || i.timerStatus === 'failed' ? '<div class="sh-chips"><button class="on danger-chip" data-act="sh-op" data-op="off" data-id="' + esc(i.id) + '">כבה עכשיו</button></div>' : '') +
      '<div class="sh-chips">' + [20, 30, 45, 60].map((m) => '<button data-act="sh-for" data-id="' + esc(i.id) + '" data-min="' + m + '"' + (pending ? ' disabled' : '') + '>' + m + ' דק׳</button>').join('') + '</div></div>';
  } else if (i.kind === 'ac') {
    const modes = (i.hvacModes.length ? i.hvacModes : ['off', 'cool', 'heat']).filter((m, k, a) => HVAC_LABEL[m] && a.findIndex((x) => HVAC_LABEL[x] === HVAC_LABEL[m]) === k);
    const can = i.status === 'on' && !pending;
    body = '<div class="ac"><button class="round" data-act="sh-temp" data-id="' + esc(i.id) + '" data-d="-1" aria-label="הורד טמפרטורה"' + (can ? '' : ' disabled') + '>−</button>' +
      '<div class="ac-temp"><b dir="ltr"' + (i.status === 'unknown' ? ' style="color:#AEBAC1"' : '') + '>' + (i.targetTemp != null ? i.targetTemp + '°' : '—') + '</b><span class="small">' + (i.currentTemp != null ? 'בחדר ' + i.currentTemp + '°' : '') + '</span></div>' +
      '<button class="round" data-act="sh-temp" data-id="' + esc(i.id) + '" data-d="1" aria-label="העלה טמפרטורה"' + (can ? '' : ' disabled') + '>+</button></div>' +
      '<div class="sh-chips">' + modes.map((m) => '<button class="' + (i.status !== 'unknown' && i.state === m ? 'on' : '') + '" data-act="sh-mode" data-id="' + esc(i.id) + '" data-mode="' + m + '"' + (pending ? ' disabled' : '') + '>' + HVAC_LABEL[m] + '</button>').join('') + '</div>';
  } else if (i.kind === 'shutter') {
    const pos = i.position != null ? i.position : (i.status === 'on' ? 100 : 0);
    body = '<div class="shut"><div class="win' + (i.status === 'unknown' ? ' unknown' : '') + '" aria-hidden="true"><div class="slats" style="height:' + (i.status === 'unknown' ? 0 : 100 - pos) + '%"></div></div>' +
      '<div class="shut-ctl"><button class="btn sm" data-act="sh-op" data-op="on" data-id="' + esc(i.id) + '"' + (pending ? ' disabled' : '') + '>פתח</button>' +
      '<button class="btn sm" data-act="sh-op" data-op="stop" data-id="' + esc(i.id) + '">עצור</button>' +
      '<button class="btn sm" data-act="sh-op" data-op="off" data-id="' + esc(i.id) + '"' + (pending ? ' disabled' : '') + '>סגור</button>' +
      (i.position != null && i.status !== 'unknown' ? '<label class="small">מיקום<input type="range" min="0" max="100" step="5" value="' + pos + '" data-sh-range="position" data-id="' + esc(i.id) + '" aria-label="מיקום התריס"></label>' : '') + '</div></div>';
  } else if (i.kind === 'light' && i.brightness != null && i.status !== 'unknown') {
    body = '<label class="small">עוצמה<input type="range" min="1" max="100" value="' + (i.status === 'on' ? i.brightness : 0) + '" data-sh-range="brightness" data-id="' + esc(i.id) + '" aria-label="עוצמת אור"></label>';
  }
  const state = i.status === 'on' ? ' is-on' : i.status === 'unknown' ? ' is-unknown' : '';
  return '<section class="card sh sh-' + i.kind + state + '">' + head + body + '</section>';
}

function renderSmartHome() {
  const items = S.sh.items.filter((i) => S.shFilter === 'all' || i.kind === S.shFilter);
  $('#sh-body').innerHTML = items.length ? '<div class="sh-grid">' + items.map(shCard).join('') + '</div>' : '<div class="empty">אין מערכות מהסוג הזה.</div>';
}

// איזה מצב אמור להתקבל אחרי הפקודה (כדי להציג "ממתין לאישור")
function expectedAfter(i, op, value) {
  if (op === 'on' || op === 'on_for') return 'on';
  if (op === 'off') return 'off';
  if (op === 'mode') return value === 'off' ? 'off' : 'on';
  if (op === 'position') return Number(value) > 0 ? 'on' : 'off';
  if (op === 'brightness') return 'on';
  return null;
}

async function shAct(id, op, value) {
  const item = S.sh && S.sh.items.find((x) => x.id === id);
  S.pending[id] = { expect: expectedAfter(item, op, value), since: Date.now() };
  if (S.sh) renderSmartHome();
  try {
    const r = await api('POST', '/api/smarthome/' + encodeURIComponent(id), { op, value, name: item ? item.name : '' });
    if (op === 'on_for') toast('הדוד יידלק ל-' + value + ' דקות ויכבה לבד' + (r.deviceTimer ? ' (טיימר מובנה במכשיר)' : ' (טיימר של Osmo)'));
  } catch (e) {
    delete S.pending[id];
    if (S.sh) renderSmartHome();
    throw e;
  }
  shPoll();
}

document.addEventListener('change', async (e) => {
  const r = e.target.closest && e.target.closest('[data-sh-range]');
  if (!r) return;
  try { await shAct(r.dataset.id, r.dataset.shRange, Number(r.value)); r.blur(); } catch (err) { toast(err.message, true); }
});

// ---------- התחברות למכשיר ----------
const CONNECT_ICON = {
  web: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/>',
  rdp: '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/>',
  vnc: '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M9 9l3 3-3 3M13 15h3"/>',
  ssh: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 9l3 3-3 3M12 15h5"/>',
  smb: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  rtsp: '<path d="M3 8h12v8H3z"/><path d="M15 11l6-3v8l-6-3"/>'
};
function isHomeNetwork() {
  const h = location.hostname;
  return h === 'localhost' || h === '127.0.0.1' || /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(h) || location.protocol === 'file:';
}
async function connectModal(ip) {
  const d = (S.net && S.net.devices.find((x) => x.ip === ip)) || { ip, name: ip, category: 'unknown' };
  const bg = document.createElement('div');
  bg.className = 'modal-bg';
  bg.innerHTML = '<div class="modal" role="dialog" aria-modal="true"><div class="dev-row" style="border:none;padding:0">' + avatar(d.category, 48) +
    '<div><h3>התחברות ל' + esc(d.name || d.ip) + '</h3><div class="small mono">' + esc(d.ip) + '</div></div></div>' +
    '<div id="cx-body"><div class="empty">בודק אילו דרכי חיבור פתוחות במכשיר…</div></div>' +
    '<button type="button" class="btn" data-close>סגור</button></div>';
  bg.addEventListener('click', (e) => { if (e.target === bg || e.target.closest('[data-close]')) bg.remove(); });
  document.body.appendChild(bg);
  const body = $('#cx-body', bg);
  let r;
  try { r = await api('GET', '/api/network/' + encodeURIComponent(ip) + '/connect'); } catch (e) { body.innerHTML = '<div class="err">' + esc(e.message) + '</div>'; return; }
  const icon = (k) => '<span class="av" style="width:40px;height:40px;background:var(--accent-soft)"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#008069" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + (CONNECT_ICON[k] || CONNECT_ICON.web) + '</svg></span>';
  const item = (o) => {
    const sub = '<span class="small mono" dir="ltr" style="display:block;text-align:right">' + esc(o.url || o.copy || ('פורט ' + o.port)) + '</span>' + (o.hint ? '<span class="small" style="display:block">' + esc(o.hint) + '</span>' : '');
    if (o.download) return '<a class="cx" href="' + esc(o.download) + '" download>' + icon(o.kind) + '<span><b>' + esc(o.label) + '</b>' + sub + '</span><span class="cx-go">הורד ופתח</span></a>';
    if (o.url) return '<a class="cx" href="' + esc(o.url) + '" target="_blank" rel="noopener">' + icon(o.kind) + '<span><b>' + esc(o.label) + '</b>' + sub + '</span><span class="cx-go">פתח ↗</span></a>' +
      (o.copy ? '<button class="cx cx-sub" data-act="cx-copy" data-copy="' + esc(o.copy) + '"><span></span><span class="small">או העתק את הפקודה: <span class="mono">' + esc(o.copy) + '</span></span><span class="cx-go">העתק</span></button>' : '');
    return '<button class="cx" data-act="cx-copy" data-copy="' + esc(o.copy) + '">' + icon(o.kind) + '<span><b>' + esc(o.label) + '</b>' + sub + '</span><span class="cx-go">העתק</span></button>';
  };
  body.innerHTML = (r.options.length ? '<div class="cx-list">' + r.options.map(item).join('') + '</div>'
    : '<div class="lines">המכשיר לא פותח אף דרך חיבור מוכרת (ממשק ווב, שולחן עבודה מרוחק, SSH, תיקיות משותפות או וידאו).<br>' +
      (['iot', 'media', 'phone'].includes(r.category) ? 'מכשירי בית חכם, טלוויזיות וטלפונים נשלטים בדרך כלל רק מהאפליקציה של היצרן.' : 'אם זה מחשב Windows – הפעל בו "שולחן עבודה מרוחק" בהגדרות.') + '</div>') +
    (isHomeNetwork() ? '' : '<div class="banner info" style="margin-top:10px"><div>אתה מחוץ לרשת הביתית. כדי שהחיבורים יעבדו מבחוץ, הטלפון צריך להיות מחובר ל-Tailscale והשרת צריך לשתף את הרשת הביתית (Subnet router).</div></div>');
}
// ---------- גישה מרחוק ללוח הבקרה בלבד ----------
async function loadRemoteAccess() {
  const tok = S.token;
  const el = $('#ra-card');
  let st;
  try { st = await api('GET', '/api/remote-access'); } catch (e) { if (tok === S.token) el.innerHTML = '<div class="err">' + esc(e.message) + '</div>'; return; }
  if (tok !== S.token) return;
  const opt = (mode, title, text, extra) => '<button class="choice' + (st.mode === mode ? ' sel' : '') + '" data-act="ra-set" data-mode="' + mode + '"' + (st.available ? '' : ' disabled') + '>' +
    '<span class="radio"></span><span><b>' + title + '</b>' + (extra || '') + '<span class="small" style="display:block;margin-top:2px">' + text + '</span></span></button>';
  el.innerHTML = '<div class="card-top"><h2 style="margin:0">גישה מרחוק לתוכנה בלבד</h2>' + (st.mode && st.mode !== 'off' ? badge('ok', 'פעיל') : badge('off', 'כבוי')) + '</div>' +
    '<div class="lines">נכנסים ללוח הבקרה מכל מקום ורואים מי מחובר לרשת בבית, מצב השירותים והמחשבים. <b>אין גישה לקבצים או לשולחן העבודה של המחשב</b> – רק לתוכנה, עם הסיסמה שלה.</div>' +
    (st.available ? '' : '<div class="err">' + esc(st.reason) + '</div>') +
    '<div class="choices">' +
    opt('off', 'כבוי', 'אפשר להיכנס רק מהבית.') +
    opt('tailnet', 'רק מהמכשירים שלי', 'צריך אפליקציית Tailscale בטלפון. הכי בטוח – אף אחד אחר לא רואה את הכתובת.', ' <span class="badge ok">מומלץ</span>') +
    opt('public', 'מכל דפדפן, עם סיסמה', 'בלי אפליקציה – כתובת https שנפתחת מכל טלפון או מחשב. מוגן בסיסמת התוכנה.') +
    '</div>' +
    (st.url ? '<div class="url-box"><span class="small">הכתובת שלך:</span><a class="mono" href="' + esc(st.url) + '" target="_blank" rel="noopener">' + esc(st.url) + '</a><button class="btn sm" data-act="ra-copy" data-url="' + esc(st.url) + '">העתק</button></div>' : '');
}

// ---------- פעולות ----------
const actions = {
  async logout() {
    await api('POST', '/api/logout', {});
    S.session.loggedIn = false;
    showAuth();
  },
  refresh() { route(); },
  more() { const sh = $('#sheet'); sh.hidden = !sh.hidden; },
  async 'ag-toggle'(el) {
    const on = el.dataset.on === '1';
    if (!on && !(await confirmBox('להשהות את חסימת הפרסומות?', 'כל המכשירים בבית יראו שוב פרסומות ואתרי מעקב עד שתפעיל מחדש.', 'השהה'))) return;
    await api('POST', '/api/adguard/protection', { enabled: on });
    toast(on ? 'החסימה הופעלה' : 'החסימה הושהתה');
    route();
  },
  'ports-refresh'() { clearTimers(); S.token++; ports($('#main'), true); },
  async 'port-toggle'(el) {
    const enabled = el.dataset.on === '1';
    await api('POST', '/api/ports/toggle', { externalPort: Number(el.dataset.port), protocol: el.dataset.proto, enabled });
    toast(enabled ? 'הפורט נפתח' : 'הפורט נסגר');
    route();
  },
  async 'port-del'(el) {
    if (!(await confirmBox('למחוק את הכלל?', 'פורט ' + el.dataset.port + ' (' + el.dataset.proto + ') ייסגר ויימחק מהנתב.', 'מחק'))) return;
    await api('POST', '/api/ports/delete', { externalPort: Number(el.dataset.port), protocol: el.dataset.proto });
    toast('הכלל נמחק');
    route();
  },
  'pc-pick'(el) {
    S.pc = el.dataset.id;
    S.procFilter = '';
    const f = $('#proc-filter');
    if (f) f.value = '';
    renderPcList();
    startPc();
  },
  'pc-add'() { addPcModal(); },
  async 'pc-remove'() {
    const c = S.computers.find((x) => x.id === S.pc);
    if (!(await confirmBox('להסיר את ' + c.name + '?', 'המחשב יוסר מהרשימה בלבד. התוכנה עליו תמשיך לרוץ.', 'הסר'))) return;
    await api('DELETE', '/api/computers/' + encodeURIComponent(S.pc));
    S.pc = 'local';
    route();
  },
  async 'pc-power'(el) {
    const a = el.dataset.action;
    const c = S.computers.find((x) => x.id === S.pc);
    if (a !== 'cancel') {
      const label = a === 'restart' ? 'להפעיל מחדש' : 'לכבות';
      if (!(await confirmBox(label + ' את ' + c.name + '?', 'הפעולה תתבצע בעוד 30 שניות. עבודה שלא נשמרה תאבד. אפשר לבטל עם "בטל כיבוי".' + (c.local ? ' שים לב: זה המחשב שמריץ את השרת – הלוח יתנתק.' : ''), a === 'restart' ? 'הפעל מחדש' : 'כבה'))) return;
    }
    await api('POST', '/api/computers/' + encodeURIComponent(S.pc) + '/power', { action: a });
    toast(a === 'cancel' ? 'בוטל' : 'הפקודה נשלחה – בעוד 30 שניות');
  },
  async 'pc-wake'() {
    await api('POST', '/api/computers/' + encodeURIComponent(S.pc) + '/wake', {});
    toast('נשלחה פקודת הדלקה. אם המחשב תומך ב-Wake-on-LAN, הוא יעלה בעוד כדקה.');
  },
  async kill(el) {
    const name = el.dataset.name;
    if (!(await confirmBox('לסיים את ' + name + '?', 'התהליך ייסגר מיד. עבודה שלא נשמרה בתוכנה הזו תאבד.', 'סיים משימה'))) return;
    el.disabled = true;
    await api('POST', '/api/computers/' + encodeURIComponent(S.pc) + '/kill', { pid: Number(el.dataset.pid) });
    toast(name + ' נסגר');
  },
  'sh-filter'(el) { S.shFilter = el.dataset.kind; document.querySelectorAll('#sh-filter button').forEach((b) => b.classList.toggle('on', b === el)); renderSmartHome(); },
  async 'sh-toggle'(el) {
    const i = S.sh.items.find((x) => x.id === el.dataset.id);
    // מצב לא ידוע: הפעולה הבטוחה היא כיבוי
    await shAct(i.id, i.status === 'off' ? 'on' : 'off');
  },
  async 'sh-for'(el) { await shAct(el.dataset.id, 'on_for', Number(el.dataset.min)); },
  async 'alert-dismiss'(el) {
    await api('POST', '/api/smarthome-alerts/' + encodeURIComponent(el.dataset.id) + '/dismiss', {});
    el.closest('.banner').remove();
  },
  async 'sh-op'(el) { await shAct(el.dataset.id, el.dataset.op); },
  async 'sh-mode'(el) { await shAct(el.dataset.id, 'mode', el.dataset.mode); },
  async 'sh-temp'(el) {
    const i = S.sh.items.find((x) => x.id === el.dataset.id);
    const t = Math.max(i.minTemp, Math.min(i.maxTemp, (i.targetTemp || 24) + Number(el.dataset.d)));
    await shAct(i.id, 'temp', t);
  },
  'dev-connect'(el) { connectModal(el.dataset.ip); },
  async 'cx-copy'(el) {
    try { await navigator.clipboard.writeText(el.dataset.copy); toast('הועתק: ' + el.dataset.copy); } catch { toast(el.dataset.copy); }
  },
  'map-view'(el) { S.map.view = el.dataset.view; S.map.focus = null; renderMap(); },
  'map-back'() { S.map.focus = null; renderNetMap(); },
  'map-sel'(el) { S.map.sel = el.dataset.ip; if (S.map.view === 'home') renderHomeMap(); else renderNetMap(); renderMapDetail(); },
  'map-close'() { S.map.sel = null; renderMap(); },
  'room-add'() { modalForm('חדר חדש', '<label class="f">שם החדר<input class="i" name="name" required maxlength="30" placeholder="חדר אורחים"></label>', 'room-add'); },
  async 'room-del'(el) {
    if (!(await confirmBox('למחוק את החדר "' + el.dataset.room + '"?', 'המכשירים שבו יעברו ל"לא משויכים".', 'מחק'))) return;
    S.rooms = await api('DELETE', '/api/rooms/' + encodeURIComponent(el.dataset.room));
    S.net = await api('GET', '/api/network');
    renderMap();
  },
  async 'cab-scan'() { clearTimers(); S.token++; cabinetPage($('#main'), true); },
  'cab-add'() {
    const types = (S.cab && S.cab.types) || {};
    modalForm('הוספת ציוד לארון',
      '<label class="f">סוג<select class="i" name="type">' + Object.entries(types).map(([k, v]) => '<option value="' + k + '">' + esc(v) + '</option>').join('') + '</select></label>' +
      '<label class="f">שם<input class="i" name="name" required maxlength="60" placeholder="סוויץ\' ראשי"></label>' +
      '<label class="f">דגם<input class="i ltr" name="model" maxlength="60" placeholder="TP-Link TL-SG108"></label>' +
      '<label class="f">כתובת IP (אם יש)<input class="i ltr" name="ip" maxlength="40" placeholder="192.168.1.2"></label>' +
      '<label class="f">מספר פורטים<input class="i ltr" name="ports" type="number" min="0" max="96"></label>' +
      '<label class="f">הערה<input class="i" name="notes" maxlength="200" placeholder="מדף עליון, מחובר ל-UPS"></label>', 'rack-add');
  },
  'cab-filter'(el) { S.cabFilter = el.dataset.cat; renderCatTiles(); renderDevList(); },
  async 'rack-move'(el) { await api('POST', '/api/cabinet/' + el.dataset.id + '/move', { dir: el.dataset.dir }); S.cab = await api('GET', '/api/cabinet'); renderRack(); },
  async 'rack-del'(el) {
    const it = S.cab.items.find((x) => x.id === el.dataset.id);
    if (!(await confirmBox('להסיר את ' + it.name + ' מהארון?', 'הפריט יוסר מהרשימה בלבד.', 'הסר'))) return;
    await api('DELETE', '/api/cabinet/' + el.dataset.id);
    S.cab = await api('GET', '/api/cabinet');
    renderRack();
  },
  'dev-edit'(el) {
    const d = S.net.devices.find((x) => x.mac === el.dataset.mac);
    S.editMac = d.mac;
    modalForm('שם וסוג למכשיר',
      '<p>' + esc(d.ip) + ' · <span class="mono">' + esc(d.mac) + '</span></p>' +
      '<label class="f">שם<input class="i" name="name" maxlength="60" value="' + esc(d.labeled || d.name ? d.name : '') + '" placeholder="מצלמת כניסה"></label>' +
      '<label class="f">סוג<select class="i" name="type">' + Object.entries(S.net.categories).map(([k, v]) => '<option value="' + k + '"' + (k === d.category ? ' selected' : '') + '>' + esc(v) + '</option>').join('') + '</select></label>' +
      '<label class="f">חדר<select class="i" name="room"><option value="">ללא חדר</option>' + (S.rooms || []).map((r) => '<option' + (r === d.room ? ' selected' : '') + '>' + esc(r) + '</option>').join('') + '</select></label>', 'dev-label');
  },
  async 'ra-set'(el) {
    const mode = el.dataset.mode;
    if (mode === 'public' && !(await confirmBox('לפתוח גישה מכל דפדפן?', 'כל מי שיש לו את הכתובת יגיע למסך הכניסה של התוכנה. ודא שהסיסמה שלך חזקה (לפחות 12 תווים). לא תהיה גישה לקבצים או לשולחן העבודה – רק ללוח הבקרה.', 'הפעל', false))) return;
    el.disabled = true;
    try {
      await api('POST', '/api/remote-access', { mode });
      toast(mode === 'off' ? 'הגישה מרחוק כובתה' : 'הגישה מרחוק הופעלה');
    } catch (e) {
      if (e.data && e.data.approveUrl) {
        const bg = document.createElement('div');
        bg.className = 'modal-bg';
        bg.innerHTML = '<div class="modal"><h3>צריך אישור חד-פעמי</h3><p>' + esc(e.message) + '</p><a class="btn primary" href="' + esc(e.data.approveUrl) + '" target="_blank" rel="noopener">פתח את דף האישור ↗</a><button class="btn" data-close>סגור</button></div>';
        bg.addEventListener('click', (ev) => { if (ev.target === bg || ev.target.closest('[data-close]')) bg.remove(); });
        document.body.appendChild(bg);
      } else throw e;
    }
    loadRemoteAccess();
  },
  async 'ra-copy'(el) {
    try { await navigator.clipboard.writeText(el.dataset.url); toast('הכתובת הועתקה'); } catch { toast(el.dataset.url); }
  },
  async 'copy-token'() {
    const v = $('#agent-token').value;
    try { await navigator.clipboard.writeText(v); toast('הקוד הועתק'); } catch { $('#agent-token').select(); toast('סמן והעתק ידנית (Ctrl+C)'); }
  },
  async 'rotate-token'() {
    if (!(await confirmBox('ליצור קוד סוכן חדש?', 'מחשב ראשי שמחובר עם הקוד הישן יאבד את הגישה, ותצטרך לעדכן אותו שם.', 'צור קוד חדש'))) return;
    const r = await api('POST', '/api/agent-token/rotate', {});
    $('#agent-token').value = r.agentToken;
    toast('נוצר קוד חדש');
  }
};

const forms = {
  async setup(f, d) {
    if (d.password !== d.password2) throw new Error('הסיסמאות לא זהות');
    await api('POST', '/api/setup', { password: d.password, name: d.name });
    computeBase();
    setUrl('settings', true);
    boot();
  },
  async login(f, d) {
    await api('POST', '/api/login', { password: d.password });
    boot();
  },
  async 'port-add'(f, d) {
    const ip = d.customIp.trim() || d.internalClient;
    if (!ip) throw new Error('בחר מחשב או הקלד כתובת');
    await api('POST', '/api/ports', {
      name: d.name, externalPort: Number(d.externalPort), internalPort: Number(d.internalPort || d.externalPort),
      internalClient: ip, protocol: d.protocol
    });
    toast('הפורט נפתח');
    route();
  },
  async 'pc-add'(f, d) {
    const c = await api('POST', '/api/computers', d);
    f.closest('.modal-bg').remove();
    toast(c.name + ' נוסף');
    S.pc = c.id;
    route();
  },
  async settings(f, d) {
    const sec = f.dataset.section;
    const body = sec === 'general' ? { name: d.name } : { [sec]: d };
    await api('POST', '/api/settings', body);
    if (sec === 'general') S.session.name = d.name;
    toast('נשמר');
    route();
  },
  async 'room-add'(f, d) {
    S.rooms = await api('POST', '/api/rooms', { name: d.name });
    f.closest('.modal-bg').remove();
    renderMap();
  },
  async 'rack-add'(f, d) {
    await api('POST', '/api/cabinet', d);
    f.closest('.modal-bg').remove();
    S.cab = await api('GET', '/api/cabinet');
    renderRack();
    toast('נוסף לארון');
  },
  async 'dev-label'(f, d) {
    await api('POST', '/api/network/label', { mac: S.editMac, name: d.name, type: d.type, room: d.room });
    f.closest('.modal-bg').remove();
    S.net = await api('GET', '/api/network');
    renderMap();
    renderCatTiles();
    renderDevList();
    toast('נשמר');
  },
  async password(f, d) {
    await api('POST', '/api/password', d);
    f.reset();
    toast('הסיסמה הוחלפה');
  }
};

document.addEventListener('click', async (e) => {
  const el = e.target.closest('[data-act]');
  if (!el || !actions[el.dataset.act]) return;
  e.preventDefault();
  try { await actions[el.dataset.act](el); } catch (err) { toast(err.message, true); el.disabled = false; }
});

document.addEventListener('click', (e) => {
  const g = e.target.closest && e.target.closest('svg.netmap [data-dev], svg.netmap [data-cat]');
  if (!g || !S.map) return;
  if (g.dataset.cat) { S.map.focus = S.map.focus === g.dataset.cat ? null : g.dataset.cat; renderNetMap(); return; }
  if (g.dataset.dev) { S.map.sel = g.dataset.dev; renderNetMap(); renderMapDetail(); }
});
document.addEventListener('keydown', (e) => {
  if ((e.key === 'Enter' || e.key === ' ') && e.target.closest && e.target.closest('svg.netmap .nd')) { e.preventDefault(); e.target.dispatchEvent(new MouseEvent('click', { bubbles: true })); }
});

document.addEventListener('submit', async (e) => {
  const f = e.target.closest('form[data-form]');
  if (!f) return;
  e.preventDefault();
  const btn = $('button:not([type=button])', f);
  if (btn) btn.disabled = true;
  try { await forms[f.dataset.form](f, formData(f)); } catch (err) { toast(err.message, true); } finally { if (btn && document.contains(btn)) btn.disabled = false; }
});

boot();
