'use strict';
// ארון התקשורת: גילוי מכשירים ברשת הביתית
// משלב: טבלת ARP (כל מי שמחובר), UPnP/SSDP (נתבים, טלוויזיות, NAS),
// mDNS/Bonjour (מדפסות, Chromecast, HomeKit, Hue), ONVIF (מצלמות אבטחה), ושמות מה-DNS של הנתב.
const dgram = require('dgram');
const dns = require('dns');
const os = require('os');
const crypto = require('crypto');
const { run, powershell, isWin } = require('./run');
const http = require('./http');
const config = require('./config');

const CATEGORIES = {
  router: 'נתב',
  switch: 'סוויץ\' / נקודת גישה',
  camera: 'מצלמה',
  iot: 'בית חכם (IoT)',
  media: 'טלוויזיה / מדיה',
  printer: 'מדפסת',
  nas: 'אחסון (NAS)',
  computer: 'מחשב',
  phone: 'טלפון / טאבלט',
  unknown: 'לא מזוהה'
};

const MDNS_SERVICES = [
  '_googlecast._tcp.local', '_airplay._tcp.local', '_raop._tcp.local', '_spotify-connect._tcp.local',
  '_ipp._tcp.local', '_printer._tcp.local', '_pdl-datastream._tcp.local',
  '_hap._tcp.local', '_hue._tcp.local', '_matter._tcp.local', '_miio._udp.local', '_esphomelib._tcp.local', '_shelly._tcp.local',
  '_smb._tcp.local', '_afpovertcp._tcp.local', '_workstation._tcp.local', '_device-info._tcp.local',
  '_companion-link._tcp.local', '_sleep-proxy._udp.local', '_rtsp._tcp.local'
];

let cache = null;
let pending = null;

// ---------- עזרים ----------
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function ipToInt(ip) {
  return ip.split('.').reduce((a, b) => (a << 8) + Number(b), 0) >>> 0;
}

function lanInterfaces() {
  const out = [];
  for (const [name, list] of Object.entries(os.networkInterfaces())) {
    for (const a of list || []) {
      if (a.family !== 'IPv4' || a.internal) continue;
      if (!/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(a.address)) continue;
      out.push({ name, ip: a.address, netmask: a.netmask, mac: a.mac });
    }
  }
  return out;
}

function normMac(mac) {
  const hex = String(mac || '').replace(/[^0-9a-f]/gi, '').toLowerCase();
  return hex.length === 12 ? hex.match(/../g).join(':') : '';
}

// MAC "אקראי" (פרטיות) – אופייני לטלפונים ומחשבים ניידים מודרניים
function isRandomMac(mac) {
  const first = parseInt(mac.slice(0, 2), 16);
  return Number.isFinite(first) && (first & 0x02) === 0x02;
}

function withTimeout(p, ms, fallback) {
  return Promise.race([p, sleep(ms).then(() => fallback)]);
}

// ---------- שער ברירת מחדל ----------
async function gatewayIp() {
  try {
    if (isWin) {
      const out = await powershell("(Get-NetRoute -DestinationPrefix '0.0.0.0/0' | Sort-Object RouteMetric | Select-Object -First 1).NextHop");
      return out.trim();
    }
    const out = await run('ip', ['route', 'show', 'default']);
    const m = /default via (\d+\.\d+\.\d+\.\d+)/.exec(out);
    return m ? m[1] : '';
  } catch {
    return '';
  }
}

// ---------- "מעיר" את כל הכתובות כדי שיופיעו בטבלת ARP ----------
async function sweep() {
  const sock = dgram.createSocket('udp4');
  await new Promise((r) => sock.bind(0, r));
  const buf = Buffer.from([0]);
  for (const iface of lanInterfaces()) {
    const base = iface.ip.split('.').slice(0, 3).join('.');
    for (let i = 1; i < 255; i++) {
      const ip = base + '.' + i;
      if (ip !== iface.ip) sock.send(buf, 9, ip, () => {});
    }
  }
  await sleep(2500);
  sock.close();
}

async function arpTable() {
  const out = [];
  try {
    if (isWin) {
      const text = await run('arp', ['-a']);
      for (const line of text.split(/\r?\n/)) {
        const m = /^\s*(\d+\.\d+\.\d+\.\d+)\s+([0-9a-f]{2}(?:-[0-9a-f]{2}){5})\s+(\w+)/i.exec(line);
        if (m && !/^ff/i.test(m[2]) && !/^01-00-5e/i.test(m[2])) out.push({ ip: m[1], mac: normMac(m[2]) });
      }
    } else {
      const text = await run('ip', ['neigh']);
      for (const line of text.split('\n')) {
        const m = /^(\d+\.\d+\.\d+\.\d+) .*lladdr ([0-9a-f:]{17})/i.exec(line);
        if (m) out.push({ ip: m[1], mac: normMac(m[2]) });
      }
    }
  } catch { /* ignore */ }
  return out.filter((x) => !x.ip.endsWith('.255') && x.mac && x.mac !== 'ff:ff:ff:ff:ff:ff');
}

// ---------- UPnP / SSDP ----------
function ssdpSearch(timeout = 3000) {
  return new Promise((resolve) => {
    const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    const found = new Map(); // ip -> {locations:Set, server, st:Set}
    sock.on('message', (msg, rinfo) => {
      const t = msg.toString();
      const get = (h) => { const m = new RegExp('^' + h + ':\\s*(.+)$', 'im').exec(t); return m ? m[1].trim() : ''; };
      const e = found.get(rinfo.address) || { locations: new Set(), server: '', st: new Set() };
      const loc = get('location');
      if (loc) e.locations.add(loc);
      e.server = e.server || get('server');
      const st = get('st') || get('nt');
      if (st) e.st.add(st);
      found.set(rinfo.address, e);
    });
    sock.on('error', () => resolve(found));
    sock.bind(0, () => {
      const q = ['M-SEARCH * HTTP/1.1', 'HOST: 239.255.255.250:1900', 'MAN: "ssdp:discover"', 'MX: 2', 'ST: ssdp:all', '', ''].join('\r\n');
      sock.send(q, 1900, '239.255.255.250');
      setTimeout(() => sock.send(q, 1900, '239.255.255.250'), 700);
    });
    setTimeout(() => { try { sock.close(); } catch { /* ignore */ } resolve(found); }, timeout);
  });
}

function xmlTag(xml, name) {
  const m = new RegExp('<(?:\\w+:)?' + name + '>([^<]*)</', 'i').exec(xml);
  return m ? m[1].trim() : '';
}

async function ssdpDescribe(found) {
  const out = new Map();
  const jobs = [...found.entries()].slice(0, 40).map(async ([ip, e]) => {
    const info = { server: e.server, st: [...e.st] };
    // מתאר עדיף: של המכשיר הראשי (rootdevice)
    for (const loc of [...e.locations].slice(0, 2)) {
      try {
        const r = await http.request(loc, { timeout: 2500 });
        if (r.status >= 400) continue;
        const xml = r.text;
        info.friendlyName = info.friendlyName || xmlTag(xml, 'friendlyName');
        info.manufacturer = info.manufacturer || xmlTag(xml, 'manufacturer');
        info.modelName = info.modelName || xmlTag(xml, 'modelName');
        info.modelNumber = info.modelNumber || xmlTag(xml, 'modelNumber');
        info.deviceType = info.deviceType || xmlTag(xml, 'deviceType');
        break;
      } catch { /* next */ }
    }
    out.set(ip, info);
  });
  await Promise.all(jobs);
  return out;
}

// ---------- mDNS / Bonjour ----------
function encodeName(name) {
  const parts = name.split('.').filter(Boolean);
  const bufs = parts.map((p) => { const b = Buffer.from(p, 'utf8'); return Buffer.concat([Buffer.from([b.length]), b]); });
  return Buffer.concat([...bufs, Buffer.from([0])]);
}

function mdnsQuery(names) {
  const header = Buffer.alloc(12);
  header.writeUInt16BE(names.length, 4);
  const qs = names.map((n) => {
    const tail = Buffer.alloc(4);
    tail.writeUInt16BE(12, 0);          // PTR
    tail.writeUInt16BE(0x8001, 2);      // IN + "unicast response please"
    return Buffer.concat([encodeName(n), tail]);
  });
  return Buffer.concat([header, ...qs]);
}

function readName(buf, offset, depth = 0) {
  const labels = [];
  let pos = offset;
  let jumped = false;
  let end = offset;
  while (pos < buf.length && depth < 10) {
    const len = buf[pos];
    if (len === 0) { if (!jumped) end = pos + 1; break; }
    if ((len & 0xc0) === 0xc0) {
      if (!jumped) end = pos + 2;
      pos = ((len & 0x3f) << 8) | buf[pos + 1];
      jumped = true;
      depth++;
      continue;
    }
    labels.push(buf.toString('utf8', pos + 1, pos + 1 + len));
    pos += 1 + len;
  }
  return { name: labels.join('.'), end };
}

function parseMdns(buf) {
  const out = { services: [], instances: [], hostnames: [] };
  try {
    const qd = buf.readUInt16BE(4);
    const total = buf.readUInt16BE(6) + buf.readUInt16BE(8) + buf.readUInt16BE(10);
    let pos = 12;
    for (let i = 0; i < qd; i++) pos = readName(buf, pos).end + 4;
    for (let i = 0; i < total && pos < buf.length; i++) {
      const n = readName(buf, pos);
      pos = n.end;
      const type = buf.readUInt16BE(pos);
      const rdlen = buf.readUInt16BE(pos + 8);
      const rdStart = pos + 10;
      if (type === 12) { // PTR
        const target = readName(buf, rdStart).name;
        out.services.push(n.name);
        out.instances.push(target);
      } else if (type === 1 || type === 33) { // A / SRV
        if (/\.local$/i.test(n.name) && type === 1) out.hostnames.push(n.name);
      }
      pos = rdStart + rdlen;
    }
  } catch { /* partial packet */ }
  return out;
}

function mdnsBrowse(timeout = 3000) {
  return new Promise((resolve) => {
    const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    const found = new Map(); // ip -> {services:Set, names:Set}
    sock.on('message', (msg, rinfo) => {
      const p = parseMdns(msg);
      if (!p.services.length && !p.hostnames.length) return;
      const e = found.get(rinfo.address) || { services: new Set(), names: new Set() };
      p.services.forEach((s) => e.services.add(s.replace(/\.local$/i, '')));
      p.instances.forEach((n) => { const nice = n.split('._')[0]; if (nice && !nice.startsWith('_')) e.names.add(nice); });
      p.hostnames.forEach((h) => e.names.add(h.replace(/\.local$/i, '')));
      found.set(rinfo.address, e);
    });
    sock.on('error', () => resolve(found));
    sock.bind(0, () => {
      const q = mdnsQuery(MDNS_SERVICES);
      try { sock.addMembership('224.0.0.251'); } catch { /* not needed for unicast replies */ }
      sock.send(q, 5353, '224.0.0.251');
      setTimeout(() => sock.send(q, 5353, '224.0.0.251'), 800);
    });
    setTimeout(() => { try { sock.close(); } catch { /* ignore */ } resolve(found); }, timeout);
  });
}

// ---------- ONVIF – מצלמות אבטחה ----------
function onvifProbe(timeout = 3000) {
  return new Promise((resolve) => {
    const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    const found = new Map(); // ip -> {name, hardware}
    sock.on('message', (msg, rinfo) => {
      const t = msg.toString();
      if (!/ProbeMatch/i.test(t)) return;
      const scopes = decodeURIComponent((/<[^>]*Scopes[^>]*>([^<]*)</i.exec(t) || [])[1] || '');
      const pick = (k) => { const m = new RegExp('onvif://www\\.onvif\\.org/' + k + '/([^\\s]+)', 'i').exec(scopes); return m ? m[1].replace(/_/g, ' ') : ''; };
      found.set(rinfo.address, { name: pick('name'), hardware: pick('hardware') });
    });
    sock.on('error', () => resolve(found));
    sock.bind(0, () => {
      const id = crypto.randomUUID();
      const probe = '<?xml version="1.0" encoding="UTF-8"?>' +
        '<e:Envelope xmlns:e="http://www.w3.org/2003/05/soap-envelope" xmlns:w="http://schemas.xmlsoap.org/ws/2004/08/addressing" ' +
        'xmlns:d="http://schemas.xmlsoap.org/ws/2005/04/discovery" xmlns:dn="http://www.onvif.org/ver10/network/wsdl">' +
        '<e:Header><w:MessageID>uuid:' + id + '</w:MessageID><w:To e:mustUnderstand="true">urn:schemas-xmlsoap-org:ws:2005:04:discovery</w:To>' +
        '<w:Action e:mustUnderstand="true">http://schemas.xmlsoap.org/ws/2005/04/discovery/Probe</w:Action></e:Header>' +
        '<e:Body><d:Probe><d:Types>dn:NetworkVideoTransmitter</d:Types></d:Probe></e:Body></e:Envelope>';
      sock.send(probe, 3702, '239.255.255.250');
    });
    setTimeout(() => { try { sock.close(); } catch { /* ignore */ } resolve(found); }, timeout);
  });
}

async function reverseNames(ips) {
  const out = new Map();
  await Promise.all(ips.map(async (ip) => {
    const names = await withTimeout(dns.promises.reverse(ip).catch(() => []), 1500, []);
    if (names && names[0]) out.set(ip, names[0].replace(/\.(lan|home|local|localdomain)$/i, ''));
  }));
  return out;
}

// ---------- סיווג ----------
const has = (s, re) => re.test(String(s || ''));

function classify(d) {
  const all = [d.ssdp && [d.ssdp.manufacturer, d.ssdp.modelName, d.ssdp.friendlyName, d.ssdp.deviceType, d.ssdp.server].join(' '), d.hostname, [...(d.mdnsNames || [])].join(' ')].join(' ');
  const svc = [...(d.mdnsServices || [])].join(' ');
  if (d.isGateway || has(d.ssdp && d.ssdp.deviceType, /InternetGatewayDevice/i)) return 'router';
  if (d.onvif || has(svc, /_rtsp/) || has(all, /hikvision|dahua|ezviz|reolink|imou|axis|uniview|foscam|ip ?cam|camera|nvr|dvr/i)) return 'camera';
  if (d.isSelf || d.isKnownComputer) return 'computer';
  if (has(svc, /_ipp|_printer|_pdl-datastream/) || has(all, /printer|laserjet|officejet|deskjet|epson|canon|brother/i)) return 'printer';
  if (has(all, /synology|qnap|diskstation|nas\b|wd ?my ?cloud|truenas/i)) return 'nas';
  if (has(svc, /_hap|_hue|_matter|_miio|_esphome|_shelly/) || has(all, /hue|xiaomi|mi home|roborock|tuya|sonoff|shelly|tasmota|esp(8266|32)|switcher|smart ?plug|bulb|ring|nest|ecobee|broadlink|aqara/i)) return 'iot';
  if (has(svc, /_googlecast|_airplay|_raop|_spotify/) || has(all, /MediaRenderer|tv|bravia|webos|tizen|roku|chromecast|fire ?tv|apple ?tv|sonos|soundbar|xbox|playstation/i)) return 'media';
  if (has(all, /switch|access ?point|\bap\b|mesh|deco|eero|unifi|omada|extender|repeater/i)) return 'switch';
  if (has(svc, /_workstation|_smb|_afpovertcp|_companion-link|_device-info/) || has(all, /desktop|laptop|pc\b|macbook|imac|windows/i)) return 'computer';
  if (has(all, /iphone|ipad|android|galaxy|pixel|redmi|oneplus/i) || d.randomMac) return 'phone';
  return 'unknown';
}

function bestName(d) {
  return d.label ||
    (d.onvif && d.onvif.name) ||
    (d.ssdp && d.ssdp.friendlyName) ||
    [...(d.mdnsNames || [])][0] ||
    d.hostname ||
    (d.ssdp && d.ssdp.modelName) ||
    '';
}

// ---------- סריקה מלאה ----------
async function scan() {
  const started = Date.now();
  const cfg = config.get();
  const labels = cfg.deviceLabels || {};
  const [gw] = await Promise.all([gatewayIp(), sweep()]);
  const [arp, ssdpRaw, mdns, onvif] = await Promise.all([arpTable(), ssdpSearch(), mdnsBrowse(), onvifProbe()]);
  const ssdp = await ssdpDescribe(ssdpRaw);

  const devices = new Map();
  const ensure = (ip) => {
    if (!devices.has(ip)) devices.set(ip, { ip, mac: '', seenBy: new Set() });
    return devices.get(ip);
  };
  const lanSelf = lanInterfaces();
  for (const s of lanSelf) Object.assign(ensure(s.ip), { mac: normMac(s.mac), isSelf: true }).seenBy.add('המחשב הזה');
  for (const a of arp) { const d = ensure(a.ip); d.mac = d.mac || a.mac; d.seenBy.add('ARP'); }
  for (const [ip, info] of ssdp) { const d = ensure(ip); d.ssdp = info; d.seenBy.add('UPnP'); }
  for (const [ip, info] of mdns) { const d = ensure(ip); d.mdnsServices = info.services; d.mdnsNames = info.names; d.seenBy.add('mDNS'); }
  for (const [ip, info] of onvif) { const d = ensure(ip); d.onvif = info; d.seenBy.add('ONVIF'); }

  // רק כתובות ברשת הביתית
  const local = (ip) => lanSelf.some((s) => (ipToInt(ip) & ipToInt(s.netmask)) === (ipToInt(s.ip) & ipToInt(s.netmask)));
  for (const ip of [...devices.keys()]) if (!local(ip)) devices.delete(ip);

  const knownLan = new Set((cfg.computers || []).map((c) => c.lanIp).filter(Boolean));
  const names = await reverseNames([...devices.keys()]);
  const list = [...devices.values()].map((d) => {
    d.hostname = names.get(d.ip) || '';
    d.isGateway = d.ip === gw;
    d.isKnownComputer = knownLan.has(d.ip);
    d.randomMac = d.mac ? isRandomMac(d.mac.replace(/:/g, '')) : false;
    const lab = d.mac ? labels[d.mac] : null;
    if (lab) d.label = lab.name;
    let category = lab && lab.type ? lab.type : classify(d);
    const vendor = (d.ssdp && d.ssdp.manufacturer) || (d.onvif && d.onvif.hardware && d.onvif.hardware.split(' ')[0]) || '';
    const model = (d.ssdp && [d.ssdp.modelName, d.ssdp.modelNumber].filter(Boolean).join(' ')) || (d.onvif && d.onvif.hardware) || '';
    return {
      ip: d.ip,
      mac: d.mac,
      name: bestName(d) || (d.isGateway ? 'נתב' : ''),
      hostname: d.hostname,
      vendor,
      model,
      category,
      categoryLabel: CATEGORIES[category],
      gateway: d.isGateway,
      self: !!d.isSelf,
      randomMac: d.randomMac,
      services: [...(d.mdnsServices || [])],
      seenBy: [...d.seenBy],
      labeled: !!lab,
      room: (lab && lab.room) || ''
    };
  }).sort((a, b) => ipToInt(a.ip) - ipToInt(b.ip));

  const counts = {};
  for (const k of Object.keys(CATEGORIES)) counts[k] = 0;
  list.forEach((d) => { counts[d.category]++; });

  const router = list.find((d) => d.gateway) || null;
  return {
    scannedAt: Date.now(),
    tookMs: Date.now() - started,
    gateway: gw,
    router: router && {
      ip: router.ip, name: router.name, vendor: router.vendor, model: router.model,
      ssdp: !!(ssdp.get(router.ip))
    },
    subnets: lanSelf.map((s) => s.ip.split('.').slice(0, 3).join('.') + '.0/24'),
    counts,
    categories: CATEGORIES,
    devices: list
  };
}

async function get(force) {
  if (!force && cache && Date.now() - cache.scannedAt < 60 * 1000) return cache;
  if (!pending) pending = scan().then((r) => { cache = r; return r; }).finally(() => { pending = null; });
  return pending;
}

const DEFAULT_ROOMS = ['סלון', 'מטבח', 'חדר שינה', 'חדר ילדים', 'חדר עבודה', 'כניסה', 'מרפסת / חצר', 'ארון תקשורת'];

function rooms() {
  const cfg = config.get();
  return Array.isArray(cfg.rooms) ? cfg.rooms : DEFAULT_ROOMS.slice();
}

function roomAdd(name) {
  const n = String(name || '').trim().slice(0, 30);
  if (!n) throw new Error('צריך שם לחדר');
  const cfg = config.get();
  const list = rooms();
  if (list.includes(n)) throw new Error('כבר יש חדר בשם הזה');
  cfg.rooms = list.concat(n);
  config.save();
  return cfg.rooms;
}

function roomRemove(name) {
  const cfg = config.get();
  cfg.rooms = rooms().filter((r) => r !== name);
  for (const l of Object.values(cfg.deviceLabels || {})) if (l.room === name) l.room = '';
  config.save();
  if (cache) cache.devices.forEach((d) => { if (d.room === name) d.room = ''; });
  return cfg.rooms;
}

function setLabel({ mac, name, type, room }) {
  const m = normMac(mac);
  if (!m) throw new Error('כתובת MAC לא תקינה');
  if (type && !CATEGORIES[type]) throw new Error('סוג לא מוכר');
  const r = String(room || '').trim();
  if (r && !rooms().includes(r)) throw new Error('חדר לא מוכר');
  const cfg = config.get();
  cfg.deviceLabels = cfg.deviceLabels || {};
  const n = String(name || '').trim().slice(0, 60);
  if (!n && !type && !r) delete cfg.deviceLabels[m];
  else cfg.deviceLabels[m] = { name: n, type: type || '', room: r };
  config.save();
  if (cache) {
    const d = cache.devices.find((x) => x.mac === m);
    if (d) {
      if (n) d.name = n;
      if (type) { d.category = type; d.categoryLabel = CATEGORIES[type]; }
      d.room = r;
      d.labeled = true;
      cache.counts = Object.fromEntries(Object.keys(CATEGORIES).map((k) => [k, cache.devices.filter((x) => x.category === k).length]));
    }
  }
}

// ---------- ציוד בארון (רשימה ידנית) ----------
const RACK_TYPES = {
  router: 'נתב', modem: 'מודם / ONT סיב', switch: 'סוויץ\'', ap: 'נקודת גישה / מגדיל טווח', patch: 'פאנל ניתוב',
  nas: 'NAS', nvr: 'מקליט מצלמות (NVR)', ups: 'אל-פסק (UPS)', server: 'שרת', other: 'אחר'
};

function rackList() {
  return (config.get().cabinet || []);
}

function rackAdd(input) {
  const type = RACK_TYPES[input.type] ? input.type : 'other';
  const name = String(input.name || '').trim().slice(0, 60);
  if (!name) throw new Error('צריך שם לציוד');
  const item = {
    id: crypto.randomBytes(5).toString('hex'),
    type,
    name,
    model: String(input.model || '').trim().slice(0, 60),
    ip: String(input.ip || '').trim().slice(0, 40),
    ports: Math.max(0, Math.min(96, parseInt(input.ports, 10) || 0)),
    notes: String(input.notes || '').trim().slice(0, 200)
  };
  const cfg = config.get();
  cfg.cabinet = cfg.cabinet || [];
  cfg.cabinet.push(item);
  config.save();
  return item;
}

function rackRemove(id) {
  const cfg = config.get();
  const before = (cfg.cabinet || []).length;
  cfg.cabinet = (cfg.cabinet || []).filter((x) => x.id !== id);
  if (cfg.cabinet.length === before) throw new Error('הפריט לא נמצא');
  config.save();
}

function rackMove(id, dir) {
  const list = config.get().cabinet || [];
  const i = list.findIndex((x) => x.id === id);
  const j = i + (dir === 'up' ? -1 : 1);
  if (i < 0 || j < 0 || j >= list.length) return;
  [list[i], list[j]] = [list[j], list[i]];
  config.save();
}


// ---------- התחברות למכשיר: בודק אילו דרכי חיבור פתוחות ----------
const net = require('net');
const CONNECT_PORTS = [80, 443, 8080, 8443, 5000, 5001, 8123, 32400, 9000, 631, 3389, 5900, 22, 445, 554];

function portOpen(ip, port, timeout = 800) {
  return new Promise((resolve) => {
    const sock = net.connect({ host: ip, port });
    const done = (ok) => { sock.destroy(); resolve(ok); };
    sock.setTimeout(timeout, () => done(false));
    sock.once('connect', () => done(true));
    sock.once('error', () => done(false));
  });
}

function knownDevice(ip) {
  const d = cache && cache.devices.find((x) => x.ip === ip);
  if (!d) {
    const e = new Error('המכשיר לא נמצא בסריקה האחרונה – סרוק שוב');
    e.status = 404;
    throw e;
  }
  return d;
}

async function connectOptions(ip) {
  const d = knownDevice(ip);
  const results = await Promise.all(CONNECT_PORTS.map((p) => portOpen(ip, p).then((ok) => (ok ? p : null))));
  const open = new Set(results.filter(Boolean));
  const o = [];
  const web = (port, https, label, path = '') => o.push({ kind: 'web', label, port, url: (https ? 'https://' : 'http://') + ip + ((https && port === 443) || (!https && port === 80) ? '' : ':' + port) + path });
  if (open.has(5001)) web(5001, true, 'ממשק הניהול (Synology DSM)');
  else if (open.has(5000)) web(5000, false, 'ממשק הניהול (Synology DSM)');
  if (open.has(8123)) web(8123, false, 'Home Assistant');
  if (open.has(32400)) web(32400, false, 'Plex', '/web');
  if (open.has(443)) web(443, true, 'ממשק ווב מאובטח');
  if (open.has(80)) web(80, false, 'ממשק ווב');
  if (open.has(8443)) web(8443, true, 'ממשק ווב (8443)');
  if (open.has(8080)) web(8080, false, 'ממשק ווב (8080)');
  if (open.has(9000)) web(9000, false, 'ממשק ווב (9000)');
  if (open.has(631) && !open.has(80)) web(631, false, 'ממשק המדפסת');
  if (open.has(3389)) o.push({ kind: 'rdp', label: 'שולחן עבודה מרוחק (Windows)', port: 3389, download: '/api/network/' + ip + '/rdp' });
  if (open.has(5900)) o.push({ kind: 'vnc', label: 'שליטה מרחוק (VNC)', port: 5900, url: 'vnc://' + ip });
  if (open.has(22)) o.push({ kind: 'ssh', label: 'טרמינל (SSH)', port: 22, url: 'ssh://' + ip, copy: 'ssh ' + ip });
  if (open.has(445)) o.push({ kind: 'smb', label: 'תיקיות משותפות', port: 445, copy: '\\\\' + ip, hint: 'הדבק בשורת הכתובת של סייר הקבצים' });
  if (open.has(554)) o.push({ kind: 'rtsp', label: 'שידור וידאו חי (RTSP)', port: 554, copy: 'rtsp://' + ip + ':554/', hint: 'פתח ב-VLC: מדיה ← פתח זרם רשת. לרוב צריך גם שם משתמש וסיסמה של המצלמה' });
  return { ip, name: d.name, category: d.category, openPorts: [...open].sort((a, b) => a - b), options: o };
}

function rdpFor(ip) {
  const d = knownDevice(ip);
  return {
    name: d.name || ip,
    content: ['full address:s:' + ip, 'prompt for credentials:i:1', 'screen mode id:i:2', 'authentication level:i:2', 'redirectclipboard:i:1'].join('\r\n') + '\r\n'
  };
}

function peek() {
  if (!cache && !pending) get(false).catch(() => {});
  return cache;
}

module.exports = { connectOptions, rdpFor, get, peek, setLabel, rooms, roomAdd, roomRemove, rackList, rackAdd, rackRemove, rackMove, CATEGORIES, RACK_TYPES, _parseMdns: parseMdns, _classify: classify };
