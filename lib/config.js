'use strict';
// הגדרות התוכנה – נשמרות בקובץ config.json ליד התוכנה
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const secrets = require('./secrets');

// שדות סודיים – נשמרים מוצפנים בקובץ, ופתוחים רק בזיכרון של השרת
const SECRET_PATHS = [['adguard', 'pass'], ['nextcloud', 'appPassword'], ['homeassistant', 'token'], ['agentToken']];

function mapSecrets(obj, fn) {
  for (const p of SECRET_PATHS) {
    let o = obj;
    for (let i = 0; i < p.length - 1; i++) o = o && o[p[i]];
    const k = p[p.length - 1];
    if (o && o[k]) o[k] = fn(o[k]);
  }
  for (const c of obj.computers || []) if (c.token) c.token = fn(c.token);
  return obj;
}

function hasPlainSecrets(obj) {
  let found = false;
  mapSecrets(JSON.parse(JSON.stringify(obj)), (v) => { if (!secrets.isEncrypted(v)) found = true; return v; });
  return found;
}

const FILE = process.env.OSMO_CONFIG || path.join(__dirname, '..', 'config.json');

const defaults = {
  name: os.hostname(),
  port: 8420,
  bind: '0.0.0.0',
  passwordHash: '',
  agentToken: '',
  adguard: { url: 'http://127.0.0.1:3000', user: '', pass: '' },
  nextcloud: { url: '', user: '', appPassword: '', allowSelfSigned: true },
  tailscale: { cli: '' },
  homeassistant: { url: '', token: '', allowSelfSigned: true },
  computers: []
};

let cfg = null;

function isPlainObject(v) {
  return v && typeof v === 'object' && !Array.isArray(v);
}

function merge(base, over) {
  const out = { ...base };
  for (const k of Object.keys(over || {})) {
    out[k] = isPlainObject(base[k]) && isPlainObject(over[k]) ? merge(base[k], over[k]) : over[k];
  }
  return out;
}

function load() {
  let data = {};
  try {
    data = JSON.parse(fs.readFileSync(FILE, 'utf8'));
  } catch (e) {
    if (e.code !== 'ENOENT') throw new Error('קובץ ההגדרות פגום: ' + FILE + ' (' + e.message + ')');
  }
  const needsMigration = hasPlainSecrets(data);
  cfg = merge(defaults, data);
  if (!Array.isArray(cfg.computers)) cfg.computers = [];
  mapSecrets(cfg, (v) => secrets.decrypt(v));
  let dirty = needsMigration;
  if (!cfg.agentToken) {
    cfg.agentToken = crypto.randomBytes(24).toString('hex');
    dirty = true;
  }
  if (dirty) {
    save();
    if (needsMigration) console.log('  * הסיסמאות והמפתחות הועברו לאחסון מוצפן');
  }
  return cfg;
}

function save() {
  const out = mapSecrets(JSON.parse(JSON.stringify(cfg)), (v) => secrets.encrypt(v));
  fs.writeFileSync(FILE + '.tmp', JSON.stringify(out, null, 2), 'utf8');
  fs.renameSync(FILE + '.tmp', FILE);
}

module.exports = { load, save, get: () => cfg, FILE };
