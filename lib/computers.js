'use strict';
// מחשבים ברשת: המחשב הזה + מחשבים אחרים שמריצים את Osmo Home Server כסוכן
const dgram = require('dgram');
const crypto = require('crypto');
const config = require('./config');
const http = require('./http');
const system = require('./system');
const processes = require('./processes');
const upnp = require('./upnp');

function publicView(c) {
  return { id: c.id, name: c.name, url: c.url, mac: c.mac || '', lanIp: c.lanIp || '', local: false };
}

function list() {
  const cfg = config.get();
  return [
    { id: 'local', name: cfg.name + ' (המחשב הזה)', url: '', mac: '', lanIp: system.lanIp(), local: true },
    ...cfg.computers.map(publicView)
  ];
}

function find(id) {
  const c = config.get().computers.find((x) => x.id === id);
  if (!c) {
    const e = new Error('המחשב לא נמצא');
    e.status = 404;
    throw e;
  }
  return c;
}

function remote(c, path, method = 'GET', body) {
  return http.json(c.url.replace(/\/$/, '') + path, {
    method, body, headers: { 'X-Osmo-Token': c.token }, timeout: method === 'GET' ? 10000 : 15000
  });
}

async function getSystem(id) {
  if (id === 'local') return system.info();
  return remote(find(id), '/agent/system');
}

async function getProcesses(id) {
  if (id === 'local') return processes.list();
  return remote(find(id), '/agent/processes');
}

async function kill(id, pid) {
  if (id === 'local') return processes.kill(pid);
  const r = await remote(find(id), '/agent/kill', 'POST', { pid });
  return r && r.name;
}

async function power(id, action) {
  if (id === 'local') return system.power(action);
  return remote(find(id), '/agent/power', 'POST', { action });
}

function normalizeMac(mac) {
  const hex = String(mac || '').replace(/[^0-9a-f]/gi, '');
  return hex.length === 12 ? hex.toLowerCase() : null;
}

function wake(id) {
  const c = find(id);
  const hex = normalizeMac(c.mac);
  if (!hex) throw new Error('לא הוגדרה כתובת MAC למחשב הזה');
  const mac = Buffer.from(hex, 'hex');
  const packet = Buffer.alloc(6 + 16 * 6, 0xff);
  for (let i = 0; i < 16; i++) mac.copy(packet, 6 + i * 6);
  const targets = new Set(['255.255.255.255']);
  if (c.lanIp) targets.add(c.lanIp.split('.').slice(0, 3).join('.') + '.255');
  return new Promise((resolve, reject) => {
    const sock = dgram.createSocket('udp4');
    sock.on('error', reject);
    sock.bind(() => {
      sock.setBroadcast(true);
      let left = targets.size * 2;
      for (const t of targets) {
        for (const port of [9, 7]) {
          sock.send(packet, port, t, () => {
            if (--left === 0) { sock.close(); resolve(); }
          });
        }
      }
    });
  });
}

function rdpFile(id) {
  let host;
  let name;
  if (id === 'local') {
    host = system.lanIp() || '127.0.0.1';
    name = config.get().name;
  } else {
    const c = find(id);
    name = c.name;
    host = c.lanIp || new URL(c.url).hostname;
  }
  const content = [
    'full address:s:' + host,
    'prompt for credentials:i:1',
    'screen mode id:i:2',
    'use multimon:i:0',
    'audiomode:i:0',
    'redirectclipboard:i:1',
    'authentication level:i:2'
  ].join('\r\n') + '\r\n';
  return { name, content };
}

function validate(input) {
  const name = String(input.name || '').trim().slice(0, 60);
  if (!name) throw new Error('צריך לתת שם למחשב');
  let u;
  try {
    u = new URL(String(input.url || '').trim());
  } catch {
    throw new Error('כתובת לא תקינה – למשל http://100.101.102.103:8420');
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('הכתובת צריכה להתחיל ב-http://');
  const token = String(input.token || '').trim();
  if (token.length < 16) throw new Error('צריך להדביק את קוד הסוכן של המחשב (מופיע אצלו בעמוד ההגדרות)');
  const mac = input.mac ? normalizeMac(input.mac) : '';
  if (input.mac && !mac) throw new Error('כתובת MAC לא תקינה (למשל AA-BB-CC-DD-EE-FF)');
  const lanIp = String(input.lanIp || '').trim();
  if (lanIp && !upnp.isPrivateIp(lanIp)) throw new Error('IP ברשת הביתית לא תקין');
  return {
    name, url: u.origin, token,
    mac: mac ? mac.match(/../g).join('-').toUpperCase() : '',
    lanIp
  };
}

async function add(input) {
  const c = validate(input);
  // בדיקה שהסוכן עונה והקוד נכון
  try {
    await http.json(c.url + '/agent/ping', { headers: { 'X-Osmo-Token': c.token }, timeout: 6000 });
  } catch (e) {
    throw new Error(e.status === 401 ? 'קוד הסוכן שגוי' : 'המחשב לא עונה בכתובת הזו: ' + e.message);
  }
  c.id = crypto.randomBytes(6).toString('hex');
  config.get().computers.push(c);
  config.save();
  return publicView(c);
}

function removeComputer(id) {
  const cfg = config.get();
  const before = cfg.computers.length;
  cfg.computers = cfg.computers.filter((x) => x.id !== id);
  if (cfg.computers.length === before) throw new Error('המחשב לא נמצא');
  config.save();
}

module.exports = { list, getSystem, getProcesses, kill, power, wake, rdpFile, add, remove: removeComputer, find };
