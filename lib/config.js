'use strict';
// הגדרות התוכנה – נשמרות בקובץ config.json ליד התוכנה
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');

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
  cfg = merge(defaults, data);
  if (!Array.isArray(cfg.computers)) cfg.computers = [];
  if (!cfg.agentToken) {
    cfg.agentToken = crypto.randomBytes(24).toString('hex');
    save();
  }
  return cfg;
}

function save() {
  fs.writeFileSync(FILE + '.tmp', JSON.stringify(cfg, null, 2), 'utf8');
  fs.renameSync(FILE + '.tmp', FILE);
}

module.exports = { load, save, get: () => cfg, FILE };
