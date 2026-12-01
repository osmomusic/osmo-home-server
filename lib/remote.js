'use strict';
// גישה מרחוק ללוח הבקרה בלבד (לא למחשב): דרך Tailscale Serve / Funnel
// Serve  = כתובת https פרטית שעובדת רק מהמכשירים שלך ב-Tailscale
// Funnel = כתובת https ציבורית שעובדת מכל דפדפן, מוגנת בסיסמה של התוכנה
const { run } = require('./run');
const tailscale = require('./tailscale');
const config = require('./config');

function parseServe(text) {
  try { return JSON.parse(String(text || '').trim() || '{}') || {}; } catch { return {}; }
}

async function status() {
  let ts;
  try {
    ts = await tailscale.status();
  } catch (e) {
    return { available: false, reason: e.message };
  }
  let out = '';
  try {
    out = await run(tailscale.cli(), ['serve', 'status', '--json'], { timeout: 8000 });
  } catch (e) {
    out = e.stdout || '';
  }
  const j = parseServe(out);
  const on = !!(j.TCP && Object.keys(j.TCP).length) || !!(j.Web && Object.keys(j.Web).length);
  const funnel = !!(j.AllowFunnel && Object.values(j.AllowFunnel).some(Boolean));
  const host = ts.self.dns;
  return {
    available: true,
    connected: ts.connected,
    mode: !on ? 'off' : funnel ? 'public' : 'tailnet',
    url: on && host ? 'https://' + host : '',
    host
  };
}

async function set(mode) {
  if (!['off', 'tailnet', 'public'].includes(mode)) throw new Error('מצב לא מוכר');
  const before = await status();
  if (!before.available) throw new Error(before.reason);
  const cli = tailscale.cli();
  const port = String(config.get().port);
  const exec = async (args) => {
    try {
      return await run(cli, args, { timeout: 25000 });
    } catch (e) {
      const text = String((e.stdout || '') + (e.stderr || '')).trim();
      const link = /(https:\/\/login\.tailscale\.com\/\S+)/.exec(text);
      if (link) {
        const err = new Error('צריך לאשר פעם אחת בחשבון Tailscale. פתח את הקישור, אשר, ונסה שוב.');
        err.approveUrl = link[1];
        throw err;
      }
      throw new Error('Tailscale: ' + (text || e.message).split('\n').slice(-3).join(' '));
    }
  };
  await exec(['serve', 'reset']);
  if (mode === 'tailnet') await exec(['serve', '--bg', port]);
  if (mode === 'public') await exec(['funnel', '--bg', port]);
  return status();
}

module.exports = { status, set };
