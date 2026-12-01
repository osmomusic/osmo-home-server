'use strict';
// מצב רשת Tailscale – דרך הפקודה tailscale status --json
const fs = require('fs');
const { run, isWin } = require('./run');
const config = require('./config');

function cli() {
  const custom = config.get().tailscale.cli;
  if (custom) return custom;
  if (isWin) {
    const p = 'C:\\Program Files\\Tailscale\\tailscale.exe';
    if (fs.existsSync(p)) return p;
  }
  return 'tailscale';
}

async function status() {
  let out;
  try {
    out = await run(cli(), ['status', '--json'], { timeout: 8000 });
  } catch (e) {
    if (e.code === 'ENOENT') {
      const err = new Error('Tailscale לא מותקן במחשב הזה');
      err.notInstalled = true;
      throw err;
    }
    // כש-Tailscale מנותק הפקודה מחזירה קוד שגיאה אבל עדיין JSON
    if (e.stdout && e.stdout.trim().startsWith('{')) out = e.stdout;
    else throw new Error('Tailscale לא עונה: ' + String(e.stderr || e.message).trim());
  }
  const s = JSON.parse(out);
  const self = s.Self || {};
  const peers = Object.values(s.Peer || {}).map((p) => ({
    name: p.HostName,
    dns: (p.DNSName || '').replace(/\.$/, ''),
    os: p.OS || '',
    ip: (p.TailscaleIPs || [])[0] || '',
    online: !!p.Online,
    lastSeen: p.LastSeen || null,
    direct: !!p.CurAddr,
    relay: p.Relay || ''
  })).sort((a, b) => Number(b.online) - Number(a.online) || a.name.localeCompare(b.name));
  return {
    state: s.BackendState || '',
    connected: s.BackendState === 'Running',
    tailnet: (s.CurrentTailnet && s.CurrentTailnet.Name) || '',
    self: {
      name: self.HostName || '',
      ip: (self.TailscaleIPs || [])[0] || '',
      dns: (self.DNSName || '').replace(/\.$/, '')
    },
    peers,
    online: peers.filter((p) => p.online).length
  };
}

module.exports = { status, cli };
