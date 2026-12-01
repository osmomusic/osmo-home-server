'use strict';
// מערכות חשמל בבית החכם – דרך Home Assistant (חינם, תומך במאות מותגים)
// דוד שמש, מזגנים, תריסים, תאורה, שקעים ומאווררים
const http = require('./http');
const config = require('./config');
const events = require('./events');

const DOMAINS = ['switch', 'climate', 'cover', 'light', 'water_heater', 'fan'];
const BOILER_RE = /דוד|בוילר|boiler|water.?heater|switcher|heater|dud/i;
const timers = new Map(); // entity_id -> { endsAt, handle }
let cache = null;

function ha() {
  const h = config.get().homeassistant || {};
  if (!h.url || !h.token) {
    const e = new Error('הבית החכם עוד לא מחובר – הגדר את Home Assistant בעמוד ההגדרות');
    e.notConfigured = true;
    throw e;
  }
  return h;
}

function call(path, method = 'GET', body) {
  const h = ha();
  return http.json(h.url.replace(/\/$/, '') + path, {
    method, body, headers: { Authorization: 'Bearer ' + h.token }, timeout: 8000, insecure: !!h.allowSelfSigned
  });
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

function powerFor(entityId, sensors) {
  const base = entityId.split('.')[1];
  const s = sensors.find((x) => x.entity_id.startsWith('sensor.' + base) && (x.attributes.device_class === 'power' || /power|watt|הספק/i.test(x.entity_id)));
  const v = s ? Number(s.state) : NaN;
  return Number.isFinite(v) ? Math.round(v) : null;
}

async function list() {
  const all = await call('/api/states');
  const sensors = all.filter((e) => e.entity_id.startsWith('sensor.'));
  const items = all.filter((e) => DOMAINS.includes(e.entity_id.split('.')[0]))
    .map((e) => {
      const a = e.attributes || {};
      const kind = kindOf(e);
      const t = timers.get(e.entity_id);
      return {
        id: e.entity_id,
        name: a.friendly_name || e.entity_id,
        kind,
        state: e.state,
        on: !['off', 'closed', 'unavailable', 'unknown'].includes(e.state),
        available: e.state !== 'unavailable',
        power: a.current_power_w != null ? Math.round(a.current_power_w) : powerFor(e.entity_id, sensors),
        // מזגן
        currentTemp: a.current_temperature != null ? a.current_temperature : null,
        targetTemp: a.temperature != null ? a.temperature : null,
        hvacModes: a.hvac_modes || [],
        minTemp: a.min_temp != null ? a.min_temp : 16,
        maxTemp: a.max_temp != null ? a.max_temp : 30,
        // תריס
        position: a.current_position != null ? a.current_position : null,
        // תאורה
        brightness: a.brightness != null ? Math.round((a.brightness / 255) * 100) : null,
        timerEndsAt: t ? t.endsAt : null
      };
    });
  const order = { boiler: 0, ac: 1, shutter: 2, light: 3, plug: 4, fan: 5, other: 6 };
  items.sort((x, y) => order[x.kind] - order[y.kind] || x.name.localeCompare(y.name, 'he'));
  const totalPower = items.reduce((s, i) => s + (i.on && i.power ? i.power : 0), 0);
  cache = { at: Date.now(), items, totalPower };
  return cache;
}

async function summary() {
  if (cache && Date.now() - cache.at < 15000) return brief(cache);
  return brief(await list());
}

function brief(c) {
  const by = (k) => c.items.filter((i) => i.kind === k);
  return {
    total: c.items.length,
    totalPower: c.totalPower,
    boiler: by('boiler').map((b) => ({ name: b.name, on: b.on, timerEndsAt: b.timerEndsAt })),
    acOn: by('ac').filter((i) => i.on).length,
    acTotal: by('ac').length,
    shuttersOpen: by('shutter').filter((i) => i.on).length,
    shuttersTotal: by('shutter').length,
    lightsOn: by('light').filter((i) => i.on).length
  };
}

function clearTimer(id) {
  const t = timers.get(id);
  if (t) { clearTimeout(t.handle); timers.delete(id); }
}

async function service(domain, name, data) {
  await call('/api/services/' + domain + '/' + name, 'POST', data);
}

async function act(id, op, value) {
  if (!/^[a-z_]+\.[a-z0-9_]+$/i.test(id)) throw new Error('מזהה לא תקין');
  const domain = id.split('.')[0];
  if (!DOMAINS.includes(domain)) throw new Error('סוג מכשיר לא נתמך');
  const base = { entity_id: id };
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
      clearTimer(id);
      await service(domain, 'turn_on', base);
      const endsAt = Date.now() + minutes * 60000;
      const handle = setTimeout(() => {
        timers.delete(id);
        service(domain, 'turn_off', base).then(() => events.add('smarthome', 'כובה אוטומטית אחרי ' + minutes + ' דקות: ' + id)).catch(() => {});
      }, minutes * 60000);
      timers.set(id, { endsAt, handle });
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
}

module.exports = { list, summary, act };
