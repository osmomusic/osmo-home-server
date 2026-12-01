'use strict';
// מערכות חשמל בבית החכם – דרך Home Assistant (חינם, תומך במאות מותגים)
// דוד שמש, מזגנים, תריסים, תאורה, שקעים ומאווררים
//
// טיימר הדוד – בטיחות קודם:
//  1. אם המכשיר תומך בטיימר מובנה (Switcher) – משתמשים בו, כך שהדוד כבה גם אם השרת נפל.
//  2. שעת הכיבוי נשמרת בקובץ (timers.json). אחרי אתחול השרת הטיימר ממשיך, ואם השעה עברה – מכבים מיד.
//  3. אחרי כל כיבוי בודקים מול המכשיר שהוא באמת כבה. אם לא – מנסים שוב, ומציגים התראה עד שהכיבוי מאושר.
const fs = require('fs');
const path = require('path');
const http = require('./http');
const config = require('./config');
const events = require('./events');

const DOMAINS = ['switch', 'climate', 'cover', 'light', 'water_heater', 'fan'];
const BOILER_RE = /דוד|בוילר|boiler|water.?heater|switcher|heater|dud/i;
const MINUTE = Number(process.env.OSMO_MINUTE_MS) || 60000;      // לבדיקות: אפשר לקצר "דקה"
const VERIFY_DELAY = Math.max(300, Math.round(MINUTE / 12));        // 5 שניות
const RETRY_DELAY = Math.max(500, Math.round(MINUTE / 2));          // 30 שניות
const SLOW_RETRY = MINUTE * 5;                                      // אחרי 4 כישלונות – כל 5 דקות
const DEVICE_GRACE = Math.max(500, MINUTE);                         // זמן לטיימר המובנה לפני שהגיבוי מתערב
const STATE_FILE = path.join(path.dirname(config.FILE), 'timers.json');

let store = { timers: {}, alerts: [] };
const handles = new Map();
let cache = null;

// ---------- שמירה בקובץ ----------
function loadStore() {
  try {
    const j = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
    store = { timers: j.timers || {}, alerts: Array.isArray(j.alerts) ? j.alerts : [] };
  } catch { store = { timers: {}, alerts: [] }; }
}
function saveStore() {
  try {
    fs.writeFileSync(STATE_FILE + '.tmp', JSON.stringify(store, null, 2), 'utf8');
    fs.renameSync(STATE_FILE + '.tmp', STATE_FILE);
  } catch (e) { console.error('[טיימרים] שמירה נכשלה:', e.message); }
}

// ---------- Home Assistant ----------
function ha() {
  const h = config.get().homeassistant || {};
  if (!h.url || !h.token) {
    const e = new Error('הבית החכם עוד לא מחובר – הגדר את Home Assistant בעמוד ההגדרות');
    e.notConfigured = true;
    throw e;
  }
  return h;
}
function call(p, method = 'GET', body) {
  const h = ha();
  return http.json(h.url.replace(/\/$/, '') + p, {
    method, body, headers: { Authorization: 'Bearer ' + h.token }, timeout: 8000, insecure: !!h.allowSelfSigned
  });
}
async function service(domain, name, data) {
  await call('/api/services/' + domain + '/' + name, 'POST', data);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- מצב: דולק / כבוי / לא ידוע ----------
function statusOf(domain, e) {
  const s = String(e.state || '').toLowerCase();
  if (!s || s === 'unavailable' || s === 'unknown') return 'unknown';
  if (domain === 'cover') {
    const pos = e.attributes && e.attributes.current_position;
    if (pos != null) return pos > 0 ? 'on' : 'off';
    if (s === 'open' || s === 'opening' || s === 'closing') return 'on';
    if (s === 'closed') return 'off';
    return 'unknown';
  }
  if (domain === 'climate') return s === 'off' ? 'off' : 'on';
  if (s === 'on' || s === 'heat' || s === 'eco' || s === 'electric' || s === 'performance') return 'on';
  if (s === 'off') return 'off';
  return 'unknown';
}

function kindOf(entity) {
  const [domain] = entity.entity_id.split('.');
  const name = (entity.attributes && entity.attributes.friendly_name) || entity.entity_id;
  if (domain === 'climate') return 'ac';
  if (domain === 'cover') return 'shutter';
  if (domain === 'light') return 'light';
  if (domain === 'water_heater') return 'boiler';
  if (domain === 'fan') return 'fan';
  if (domain === 'switch') return BOILER_RE.test(name + ' ' + entity.entity_id) ? 'boiler' : 'plug';
  return 'other';
}

// הספק נמדד בוואט – ממיר kW/mW, ומחזיר null כשאין מדידה
function toWatts(value, unit) {
  const v = Number(value);
  if (value === '' || value == null || !Number.isFinite(v)) return null;
  const u = String(unit == null ? 'W' : unit).trim();
  if (/^kW$/i.test(u)) return Math.round(v * 1000);
  if (u === 'mW') return Math.round(v / 1000);
  if (/^W$/i.test(u)) return Math.round(v);
  return null; // יחידה לא מוכרת – לא מנחשים
}
function powerFor(e, sensors) {
  const a = e.attributes || {};
  if (a.current_power_w != null) return toWatts(a.current_power_w, 'W');
  const base = e.entity_id.split('.')[1];
  const s = sensors.find((x) => x.entity_id.startsWith('sensor.' + base) &&
    ((x.attributes || {}).device_class === 'power' || /_power$|_current_power|_watt/i.test(x.entity_id)));
  if (!s || s.state === 'unavailable' || s.state === 'unknown') return null;
  return toWatts(s.state, (s.attributes || {}).unit_of_measurement);
}

function toItem(e, sensors) {
  const a = e.attributes || {};
  const domain = e.entity_id.split('.')[0];
  const status = statusOf(domain, e);
  const t = store.timers[e.entity_id];
  return {
    id: e.entity_id,
    name: a.friendly_name || e.entity_id,
    kind: kindOf(e),
    state: e.state,
    status,
    on: status === 'on',
    available: status !== 'unknown',
    lastUpdated: e.last_updated || e.last_changed || null,
    power: powerFor(e, sensors),
    currentTemp: a.current_temperature != null ? a.current_temperature : null,
    targetTemp: a.temperature != null ? a.temperature : null,
    hvacModes: a.hvac_modes || [],
    minTemp: a.min_temp != null ? a.min_temp : 16,
    maxTemp: a.max_temp != null ? a.max_temp : 30,
    position: a.current_position != null ? a.current_position : null,
    brightness: a.brightness != null ? Math.round((a.brightness / 255) * 100) : null,
    timerEndsAt: t ? t.endsAt : null,
    timerStatus: t ? t.status : null,
    deviceTimer: t ? !!t.deviceTimer : false
  };
}

async function list() {
  const all = await call('/api/states');
  const sensors = all.filter((e) => e.entity_id.startsWith('sensor.'));
  const items = all.filter((e) => DOMAINS.includes(e.entity_id.split('.')[0])).map((e) => toItem(e, sensors));
  const order = { boiler: 0, ac: 1, shutter: 2, light: 3, plug: 4, fan: 5, other: 6 };
  items.sort((x, y) => order[x.kind] - order[y.kind] || x.name.localeCompare(y.name, 'he'));
  const reporting = items.filter((i) => i.power != null);
  cache = {
    at: Date.now(),
    items,
    power: { totalW: reporting.length ? reporting.reduce((s, i) => s + i.power, 0) : null, reporting: reporting.length, devices: items.length },
    alerts: openAlerts()
  };
  return cache;
}

async function summary() {
  const c = cache && Date.now() - cache.at < 15000 ? cache : await list();
  const by = (k) => c.items.filter((i) => i.kind === k);
  return {
    total: c.items.length,
    power: c.power,
    boiler: by('boiler').map((b) => ({ name: b.name, status: b.status, timerEndsAt: b.timerEndsAt, timerStatus: b.timerStatus })),
    acOn: by('ac').filter((i) => i.status === 'on').length,
    acTotal: by('ac').length,
    shuttersOpen: by('shutter').filter((i) => i.status === 'on').length,
    shuttersTotal: by('shutter').length,
    lightsOn: by('light').filter((i) => i.status === 'on').length,
    unknown: c.items.filter((i) => i.status === 'unknown').length,
    alerts: openAlerts()
  };
}

// ---------- התראות ----------
function openAlerts() {
  return store.alerts.filter((a) => !a.resolved);
}
function raiseAlert(entityId, name, text) {
  const existing = store.alerts.find((a) => !a.resolved && a.entity === entityId);
  if (existing) { existing.text = text; existing.at = Date.now(); }
  else store.alerts.push({ id: Date.now().toString(36), entity: entityId, name, text, at: Date.now(), resolved: false });
  saveStore();
  events.add('alert', '⚠ ' + name + ': ' + text);
}
function resolveAlerts(entityId) {
  let changed = false;
  for (const a of store.alerts) if (!a.resolved && a.entity === entityId) { a.resolved = true; a.resolvedAt = Date.now(); changed = true; }
  store.alerts = store.alerts.filter((a) => !a.resolved || Date.now() - a.resolvedAt < 7 * 86400000);
  if (changed) saveStore();
}
function dismissAlert(id) {
  const a = store.alerts.find((x) => x.id === id);
  if (!a) throw new Error('ההתראה לא נמצאה');
  a.resolved = true;
  a.resolvedAt = Date.now();
  saveStore();
}

// ---------- טיימר כיבוי בטוח ----------
function clearTimer(id) {
  if (handles.has(id)) { clearTimeout(handles.get(id)); handles.delete(id); }
  if (store.timers[id]) { delete store.timers[id]; saveStore(); }
}

function schedule(id, delay) {
  if (handles.has(id)) clearTimeout(handles.get(id));
  handles.set(id, setTimeout(() => { handles.delete(id); enforceOff(id); }, Math.max(0, delay)));
}

async function readState(id) {
  const st = await call('/api/states/' + id);
  return statusOf(id.split('.')[0], st);
}

// מכבה ומוודא שהמכשיר באמת כבה. מנסה 4 פעמים, ואז ממשיך לנסות כל 5 דקות עם התראה פתוחה.
async function enforceOff(id) {
  const t = store.timers[id];
  if (!t) return;
  t.status = 'enforcing';
  saveStore();
  let lastErr = '';
  const domain = id.split('.')[0];
  for (let attempt = 1; attempt <= 4; attempt++) {
    if (!store.timers[id]) return; // המשתמש ביטל או הדליק ידנית בינתיים
    try {
      // אם הטיימר המובנה כבר כיבה – אין צורך לשלוח פקודה
      const before = await readState(id).catch(() => 'unknown');
      if (before !== 'off') await service(domain, 'turn_off', { entity_id: id });
      await sleep(VERIFY_DELAY);
      const after = await readState(id);
      if (after === 'off') {
        delete store.timers[id];
        saveStore();
        const late = t.failedAt ? ' (באיחור, אחרי תקלה)' : '';
        events.add('smarthome', t.name + ': כבה אוטומטית בסוף הטיימר – אושר מול המכשיר' + late);
        resolveAlerts(id);
        cache = null;
        return;
      }
      lastErr = after === 'unknown' ? 'אין קשר עם המכשיר' : 'המכשיר עדיין מדווח שהוא דולק';
    } catch (e) {
      lastErr = e.notConfigured ? 'הבית החכם לא מחובר' : 'אין קשר עם Home Assistant (' + e.message + ')';
    }
    if (attempt < 4) await sleep(RETRY_DELAY);
  }
  if (!store.timers[id]) return;
  t.status = 'failed';
  t.failedAt = t.failedAt || Date.now();
  saveStore();
  raiseAlert(id, t.name, 'הטיימר הסתיים אבל הכיבוי לא אושר – ' + lastErr + '. ממשיך לנסות כל 5 דקות. כדאי לבדוק את הדוד.');
  schedule(id, SLOW_RETRY);
}

async function startTimer(id, name, minutes) {
  const domain = id.split('.')[0];
  clearTimer(id);
  let deviceTimer = false;
  // טיימר מובנה במכשיר (Switcher: 1–150 דקות) – עובד גם אם השרת נופל
  if (domain === 'switch' && minutes <= 150) {
    try {
      await service('switcher_kis', 'turn_on_with_timer', { entity_id: id, timer_minutes: minutes });
      deviceTimer = true;
    } catch { /* לא Switcher – ממשיכים עם טיימר הגיבוי */ }
  }
  if (!deviceTimer) await service(domain, 'turn_on', { entity_id: id });
  const endsAt = Date.now() + minutes * MINUTE;
  store.timers[id] = { name, minutes, endsAt, deviceTimer, status: 'running', startedAt: Date.now() };
  saveStore();
  schedule(id, endsAt - Date.now() + (deviceTimer ? DEVICE_GRACE : 0));
  return { endsAt, deviceTimer };
}

// אחרי אתחול השרת: ממשיך טיימרים פתוחים, ומכבה מיד את מה שהיה צריך לכבות
function init() {
  loadStore();
  const now = Date.now();
  for (const [id, t] of Object.entries(store.timers)) {
    const due = t.endsAt + (t.deviceTimer ? DEVICE_GRACE : 0);
    if (due <= now || t.status === 'enforcing' || t.status === 'failed') {
      events.add('smarthome', t.name + ': השרת חזר לפעול – בודק שהדוד כבה כמתוכנן');
      schedule(id, 1000);
    } else {
      schedule(id, due - now);
    }
  }
}

// ---------- פעולות ----------
async function act(id, op, value, name) {
  if (!/^[a-z_]+\.[a-z0-9_]+$/i.test(id)) throw new Error('מזהה לא תקין');
  const domain = id.split('.')[0];
  if (!DOMAINS.includes(domain)) throw new Error('סוג מכשיר לא נתמך');
  const base = { entity_id: id };
  let result = {};
  switch (op) {
    case 'on':
      clearTimer(id);
      await service(domain === 'cover' ? 'cover' : domain, domain === 'cover' ? 'open_cover' : 'turn_on', base);
      break;
    case 'off':
      clearTimer(id);
      await service(domain === 'cover' ? 'cover' : domain, domain === 'cover' ? 'close_cover' : 'turn_off', base);
      break;
    case 'on_for': {
      const minutes = Math.max(1, Math.min(240, parseInt(value, 10) || 0));
      result = await startTimer(id, name || id, minutes);
      break;
    }
    case 'stop':
      await service('cover', 'stop_cover', base);
      break;
    case 'position':
      await service('cover', 'set_cover_position', { ...base, position: Math.max(0, Math.min(100, parseInt(value, 10) || 0)) });
      break;
    case 'temp':
      await service('climate', 'set_temperature', { ...base, temperature: Math.max(10, Math.min(35, Number(value) || 24)) });
      break;
    case 'mode':
      if (!['off', 'cool', 'heat', 'auto', 'dry', 'fan_only', 'heat_cool'].includes(value)) throw new Error('מצב לא מוכר');
      await service('climate', 'set_hvac_mode', { ...base, hvac_mode: value });
      break;
    case 'brightness':
      await service('light', 'turn_on', { ...base, brightness_pct: Math.max(1, Math.min(100, parseInt(value, 10) || 100)) });
      break;
    default:
      throw new Error('פעולה לא מוכרת');
  }
  cache = null;
  return result;
}

module.exports = { init, list, summary, act, dismissAlert, openAlerts, _toWatts: toWatts, _statusOf: statusOf };
