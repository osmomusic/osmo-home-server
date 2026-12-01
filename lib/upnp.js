'use strict';
// פתיחת פורטים בנתב דרך UPnP (IGD) – בלי ספריות חיצוניות
const dgram = require('dgram');
const os = require('os');
const http = require('./http');

const SSDP_ADDR = '239.255.255.250';
const SEARCH_TARGETS = [
  'urn:schemas-upnp-org:device:InternetGatewayDevice:1',
  'urn:schemas-upnp-org:device:InternetGatewayDevice:2',
  'urn:schemas-upnp-org:service:WANIPConnection:1',
  'urn:schemas-upnp-org:service:WANIPConnection:2',
  'urn:schemas-upnp-org:service:WANPPPConnection:1'
];
const DESC_PREFIX = 'Osmo: ';

let gatewayCache = null; // { controlURL, serviceType, routerIp, routerName, localIp, at }

function discover(timeout = 3000) {
  return new Promise((resolve, reject) => {
    const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    const found = new Set();
    let done = false;
    const finish = (err) => {
      if (done) return;
      done = true;
      try { sock.close(); } catch { /* ignore */ }
      if (err) reject(err); else resolve([...found]);
    };
    sock.on('message', (msg) => {
      const m = /^location:\s*(.+)$/im.exec(msg.toString());
      if (m) found.add(m[1].trim());
    });
    sock.on('error', finish);
    sock.bind(0, () => {
      for (const st of SEARCH_TARGETS) {
        const q = ['M-SEARCH * HTTP/1.1', 'HOST: ' + SSDP_ADDR + ':1900', 'MAN: "ssdp:discover"', 'MX: 2', 'ST: ' + st, '', ''].join('\r\n');
        sock.send(q, 1900, SSDP_ADDR);
      }
    });
    setTimeout(() => finish(), timeout);
  });
}

function tag(xml, name) {
  const m = new RegExp('<(?:\\w+:)?' + name + '>([^<]*)</(?:\\w+:)?' + name + '>', 'i').exec(xml);
  return m ? m[1].trim() : '';
}

function ipToInt(ip) {
  return ip.split('.').reduce((a, b) => (a << 8) + Number(b), 0) >>> 0;
}

function localIpFor(routerIp) {
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list || []) {
      if (a.family !== 'IPv4' || a.internal) continue;
      const mask = ipToInt(a.netmask);
      if ((ipToInt(a.address) & mask) === (ipToInt(routerIp) & mask)) return a.address;
    }
  }
  return '';
}

async function gateway(force = false) {
  if (!force && gatewayCache && Date.now() - gatewayCache.at < 10 * 60 * 1000) return gatewayCache;
  const locations = await discover();
  for (const loc of locations) {
    try {
      const r = await http.request(loc, { timeout: 4000 });
      const xml = r.text;
      const services = xml.match(/<service>[\s\S]*?<\/service>/gi) || [];
      for (const s of services) {
        const type = tag(s, 'serviceType');
        if (!/WAN(IP|PPP)Connection/.test(type)) continue;
        const ctrl = tag(s, 'controlURL');
        const baseUrl = tag(xml, 'URLBase') || loc;
        const u = new URL(loc);
        gatewayCache = {
          controlURL: new URL(ctrl, baseUrl).toString(),
          serviceType: type,
          routerIp: u.hostname,
          routerName: tag(xml, 'friendlyName') || tag(xml, 'modelName') || 'נתב',
          localIp: localIpFor(u.hostname),
          at: Date.now()
        };
        return gatewayCache;
      }
    } catch { /* try next */ }
  }
  gatewayCache = null;
  const e = new Error('לא נמצא נתב עם UPnP פעיל ברשת');
  e.noGateway = true;
  throw e;
}

function xmlEsc(v) {
  return String(v).replace(/[<>&'"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' }[c]));
}

async function soap(action, args = {}) {
  const g = await gateway();
  const params = Object.entries(args).map(([k, v]) => '<' + k + '>' + xmlEsc(v) + '</' + k + '>').join('');
  const body = '<?xml version="1.0"?>' +
    '<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/">' +
    '<s:Body><u:' + action + ' xmlns:u="' + g.serviceType + '">' + params + '</u:' + action + '></s:Body></s:Envelope>';
  const r = await http.request(g.controlURL, {
    method: 'POST',
    headers: { 'Content-Type': 'text/xml; charset="utf-8"', SOAPAction: '"' + g.serviceType + '#' + action + '"' },
    body,
    timeout: 6000
  });
  if (r.status >= 400) {
    const code = tag(r.text, 'errorCode');
    const desc = tag(r.text, 'errorDescription');
    const e = new Error(upnpErrorText(Number(code), desc) || 'שגיאת UPnP ' + r.status);
    e.upnpCode = code ? Number(code) : null;
    throw e;
  }
  const out = {};
  const re = /<(New\w+)>([^<]*)<\/\1>/g;
  let m;
  while ((m = re.exec(r.text))) out[m[1]] = m[2];
  return out;
}

function upnpErrorText(code, desc) {
  const map = {
    606: 'הנתב דורש הרשאה לפעולה הזו (נסה לפתוח את הפורט ידנית בהגדרות הנתב)',
    718: 'הפורט החיצוני כבר תפוס על ידי כלל אחר',
    724: 'הנתב דורש שהפורט החיצוני והפנימי יהיו זהים',
    725: 'הנתב תומך רק בכללים קבועים',
    729: 'הנתב תומך רק בכללים קבועים',
    714: 'הכלל לא נמצא בנתב'
  };
  return map[code] || (desc ? desc + (code ? ' (' + code + ')' : '') : '');
}

async function listMappings() {
  const out = [];
  for (let i = 0; i < 128; i++) {
    let r;
    try {
      r = await soap('GetGenericPortMappingEntry', { NewPortMappingIndex: i });
    } catch (e) {
      if (e.upnpCode) break; // 713 = סוף הרשימה
      throw e;
    }
    out.push({
      externalPort: Number(r.NewExternalPort),
      protocol: r.NewProtocol,
      internalPort: Number(r.NewInternalPort),
      internalClient: r.NewInternalClient,
      enabled: r.NewEnabled === '1' || r.NewEnabled === 'true',
      description: r.NewPortMappingDescription || '',
      ours: String(r.NewPortMappingDescription || '').startsWith(DESC_PREFIX),
      lease: Number(r.NewLeaseDuration) || 0
    });
  }
  return out;
}

function isPrivateIp(ip) {
  return /^(10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})$/.test(ip);
}

function isCgnat(ip) {
  const p = ip.split('.').map(Number);
  return p[0] === 100 && p[1] >= 64 && p[1] <= 127;
}

async function status(force = false) {
  let g;
  try {
    g = await gateway(force);
  } catch (e) {
    return { available: false, reason: e.message };
  }
  let externalIp = '';
  try {
    externalIp = (await soap('GetExternalIPAddress')).NewExternalIPAddress || '';
  } catch { /* some routers refuse */ }
  const mappings = await listMappings();
  return {
    available: true,
    router: { name: g.routerName, ip: g.routerIp, service: g.serviceType.split(':').slice(-2).join(':') },
    localIp: g.localIp,
    externalIp,
    behindNat: !!externalIp && (isPrivateIp(externalIp) || isCgnat(externalIp)),
    mappings
  };
}

function validPort(p) {
  p = Number(p);
  return Number.isInteger(p) && p >= 1 && p <= 65535 ? p : null;
}

async function add({ name, externalPort, internalPort, internalClient, protocol, enabled = true }) {
  const ext = validPort(externalPort);
  const int = validPort(internalPort || externalPort);
  if (!ext || !int) throw new Error('מספר פורט חייב להיות בין 1 ל-65535');
  if (!isPrivateIp(String(internalClient || ''))) throw new Error('המחשב היעד חייב להיות כתובת ברשת הביתית (למשל 192.168.1.20)');
  const protos = protocol === 'BOTH' ? ['TCP', 'UDP'] : [protocol];
  if (!protos.every((p) => p === 'TCP' || p === 'UDP')) throw new Error('פרוטוקול לא תקין');
  const desc = DESC_PREFIX + String(name || 'כלל').slice(0, 40);
  for (const p of protos) {
    await soap('AddPortMapping', {
      NewRemoteHost: '',
      NewExternalPort: ext,
      NewProtocol: p,
      NewInternalPort: int,
      NewInternalClient: internalClient,
      NewEnabled: enabled ? 1 : 0,
      NewPortMappingDescription: desc,
      NewLeaseDuration: 0
    });
  }
}

async function remove({ externalPort, protocol }) {
  const ext = validPort(externalPort);
  if (!ext || !['TCP', 'UDP'].includes(protocol)) throw new Error('כלל לא תקין');
  await soap('DeletePortMapping', { NewRemoteHost: '', NewExternalPort: ext, NewProtocol: protocol });
}

async function setEnabled({ externalPort, protocol, enabled }) {
  const list = await listMappings();
  const m = list.find((x) => x.externalPort === Number(externalPort) && x.protocol === protocol);
  if (!m) throw new Error('הכלל לא נמצא בנתב');
  await soap('AddPortMapping', {
    NewRemoteHost: '',
    NewExternalPort: m.externalPort,
    NewProtocol: m.protocol,
    NewInternalPort: m.internalPort,
    NewInternalClient: m.internalClient,
    NewEnabled: enabled ? 1 : 0,
    NewPortMappingDescription: m.description,
    NewLeaseDuration: m.lease
  });
}

module.exports = { status, add, remove, setEnabled, isPrivateIp, _setGatewayForTest: (g) => { gatewayCache = g; } };
