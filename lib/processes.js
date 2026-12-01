'use strict';
// מנהל משימות: רשימת תהליכים עם אחוז מעבד, וסגירת תהליך
const os = require('os');
const { run, powershell, parseJsonList, isWin } = require('./run');

// תהליכי מערכת שאסור לסגור – סגירתם מקריסה את Windows
const PROTECTED = new Set([
  'system', 'idle', 'system idle process', 'registry', 'memory compression', 'secure system',
  'csrss', 'wininit', 'winlogon', 'smss', 'services', 'lsass', 'lsaiso', 'svchost', 'dwm',
  'fontdrvhost', 'wudfhost', 'init', 'systemd', 'kthreadd'
]);

let prev = new Map();
let prevTime = 0;
let lastByPid = new Map();
let cache = null;
let pending = null;

function cpuSecondsFromPs(t) {
  // [[dd-]hh:]mm:ss
  let days = 0;
  let rest = t;
  if (t.includes('-')) [days, rest] = [Number(t.split('-')[0]), t.split('-')[1]];
  const parts = rest.split(':').map(Number);
  while (parts.length < 3) parts.unshift(0);
  return days * 86400 + parts[0] * 3600 + parts[1] * 60 + parts[2];
}

async function sample() {
  let raw;
  if (isWin) {
    const out = await powershell(
      'Get-Process | Select-Object Id,ProcessName,CPU,WorkingSet64,MainWindowTitle | ConvertTo-Json -Compress',
      { timeout: 20000 }
    );
    raw = parseJsonList(out).map((p) => ({
      pid: p.Id, name: p.ProcessName, cpuSec: Number(p.CPU) || 0, mem: Number(p.WorkingSet64) || 0, title: p.MainWindowTitle || ''
    }));
  } else {
    const out = await run('ps', ['-eo', 'pid=,rss=,time=,comm=']);
    raw = out.trim().split('\n').map((l) => {
      const m = l.trim().match(/^(\d+)\s+(\d+)\s+(\S+)\s+(.+)$/);
      if (!m) return null;
      return { pid: Number(m[1]), mem: Number(m[2]) * 1024, cpuSec: cpuSecondsFromPs(m[3]), name: m[4], title: '' };
    }).filter(Boolean);
  }

  const now = Date.now();
  const dt = prevTime ? (now - prevTime) / 1000 : 0;
  const cores = os.cpus().length || 1;
  const next = new Map();
  const byPid = new Map();
  const processes = raw.map((p) => {
    const key = p.pid + ':' + p.name;
    const before = prev.get(key);
    let cpu = 0;
    if (dt > 0 && before !== undefined) cpu = Math.max(0, ((p.cpuSec - before) / dt / cores) * 100);
    next.set(key, p.cpuSec);
    byPid.set(p.pid, p.name);
    return {
      pid: p.pid, name: p.name, title: p.title, mem: p.mem,
      cpu: Math.min(100, Math.round(cpu * 10) / 10),
      protected: isProtected(p.pid, p.name)
    };
  });
  const warm = dt > 0;
  prev = next;
  prevTime = now;
  lastByPid = byPid;
  processes.sort((a, b) => b.cpu - a.cpu || b.mem - a.mem);
  return { sampledAt: now, warm, count: processes.length, processes };
}

function isProtected(pid, name) {
  return pid === process.pid || pid <= 4 || PROTECTED.has(String(name).toLowerCase());
}

async function list() {
  if (cache && Date.now() - cache.sampledAt < 1500) return cache;
  if (!pending) {
    pending = sample().then((r) => { cache = r; return r; }).finally(() => { pending = null; });
  }
  return pending;
}

async function kill(pid) {
  pid = Number(pid);
  if (!Number.isInteger(pid) || pid <= 0) throw new Error('מספר תהליך לא תקין');
  if (!lastByPid.has(pid)) throw new Error('התהליך לא נמצא – רענן את הרשימה ונסה שוב');
  const name = lastByPid.get(pid);
  if (isProtected(pid, name)) throw new Error('זה תהליך מערכת – סגירה שלו תקריס את המחשב');
  if (isWin) {
    try {
      await run('taskkill', ['/PID', String(pid), '/F']);
    } catch (e) {
      throw new Error('הסגירה נכשלה: ' + String(e.stderr || e.stdout || e.message).trim());
    }
  } else {
    process.kill(pid, 'SIGTERM');
  }
  cache = null;
  return name;
}

module.exports = { list, kill };
