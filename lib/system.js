'use strict';
// מידע על המחשב: מעבד, זיכרון, דיסקים, כתובות רשת, כיבוי/הפעלה מחדש
const os = require('os');
const { run, powershell, parseJsonList, isWin } = require('./run');
const config = require('./config');

function cpuSnapshot() {
  let idle = 0;
  let total = 0;
  for (const c of os.cpus()) {
    for (const k of Object.keys(c.times)) total += c.times[k];
    idle += c.times.idle;
  }
  return { idle, total };
}

async function cpuPercent() {
  const a = cpuSnapshot();
  await new Promise((r) => setTimeout(r, 500));
  const b = cpuSnapshot();
  const total = b.total - a.total;
  if (total <= 0) return 0;
  return Math.round((1 - (b.idle - a.idle) / total) * 1000) / 10;
}

async function disks() {
  if (isWin) {
    const out = await powershell(
      "Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=3' | Select-Object DeviceID,VolumeName,Size,FreeSpace | ConvertTo-Json -Compress"
    );
    return parseJsonList(out).map((d) => ({
      name: d.DeviceID, label: d.VolumeName || '', total: Number(d.Size) || 0, free: Number(d.FreeSpace) || 0
    }));
  }
  const out = await run('df', ['-kP']);
  return out.trim().split('\n').slice(1)
    .map((l) => l.trim().split(/\s+/))
    .filter((p) => p.length >= 6 && p[0].startsWith('/dev/'))
    .map((p) => ({ name: p[5], label: p[0], total: Number(p[1]) * 1024, free: Number(p[3]) * 1024 }));
}

function isTailscaleIp(ip) {
  const p = ip.split('.').map(Number);
  return p[0] === 100 && p[1] >= 64 && p[1] <= 127;
}

function addresses() {
  const out = [];
  for (const [name, list] of Object.entries(os.networkInterfaces())) {
    for (const a of list || []) {
      if (a.family !== 'IPv4' || a.internal) continue;
      out.push({ iface: name, ip: a.address, netmask: a.netmask, tailscale: isTailscaleIp(a.address), mac: a.mac });
    }
  }
  return out;
}

function lanIp() {
  const a = addresses().find((x) => !x.tailscale && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(x.ip));
  return a ? a.ip : '';
}

function osLabel() {
  try {
    return os.version();
  } catch {
    return os.type() + ' ' + os.release();
  }
}

async function info() {
  const [cpu, diskList] = await Promise.all([cpuPercent(), disks().catch(() => [])]);
  const cpus = os.cpus();
  return {
    name: config.get().name,
    hostname: os.hostname(),
    os: osLabel(),
    platform: process.platform,
    uptime: os.uptime(),
    cpu,
    cpuModel: cpus[0] ? cpus[0].model.trim() : '',
    cores: cpus.length,
    mem: { total: os.totalmem(), free: os.freemem() },
    disks: diskList,
    addresses: addresses(),
    lanIp: lanIp()
  };
}

async function power(action) {
  if (!['restart', 'shutdown', 'cancel'].includes(action)) throw new Error('פעולה לא מוכרת');
  if (!isWin) throw new Error('כיבוי והפעלה מחדש נתמכים כרגע רק ב-Windows');
  const args = action === 'restart' ? ['/r', '/t', '30', '/c', 'Osmo Home Server: הפעלה מחדש בעוד 30 שניות']
    : action === 'shutdown' ? ['/s', '/t', '30', '/c', 'Osmo Home Server: כיבוי בעוד 30 שניות']
      : ['/a'];
  await run('shutdown', args);
}

module.exports = { info, power, addresses, lanIp, isTailscaleIp };
