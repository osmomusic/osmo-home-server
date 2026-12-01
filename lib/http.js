'use strict';
// בקשות HTTP לשירותים אחרים (AdGuard, Nextcloud, מחשבים מרוחקים)
const http = require('http');
const https = require('https');

function request(urlStr, opts = {}) {
  const { method = 'GET', headers = {}, body, auth, timeout = 8000, insecure = false } = opts;
  return new Promise((resolve, reject) => {
    let u;
    try {
      u = new URL(urlStr);
    } catch {
      return reject(new Error('כתובת לא תקינה: ' + urlStr));
    }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return reject(new Error('רק http/https נתמכים'));
    const lib = u.protocol === 'https:' ? https : http;
    const h = { ...headers };
    let data = null;
    if (body !== undefined) {
      data = typeof body === 'string' ? body : JSON.stringify(body);
      if (!h['Content-Type']) h['Content-Type'] = 'application/json';
      h['Content-Length'] = Buffer.byteLength(data);
    }
    if (auth) h.Authorization = 'Basic ' + Buffer.from(auth).toString('base64');
    const req = lib.request(u, { method, headers: h, timeout, rejectUnauthorized: !insecure }, (res) => {
      const chunks = [];
      let size = 0;
      res.on('data', (c) => {
        size += c.length;
        if (size > 10 * 1024 * 1024) req.destroy(new Error('תשובה גדולה מדי'));
        else chunks.push(c);
      });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('timeout', () => req.destroy(new Error('אין תשובה (timeout)')));
    req.on('error', (e) => reject(e.code === 'ECONNREFUSED' ? new Error('השירות לא עונה בכתובת ' + u.host) : e));
    if (data) req.write(data);
    req.end();
  });
}

async function json(urlStr, opts) {
  const r = await request(urlStr, opts);
  if (r.status >= 400) {
    let msg = 'HTTP ' + r.status;
    try {
      const j = JSON.parse(r.text);
      if (j && j.error) msg = j.error;
    } catch { /* not json */ }
    const e = new Error(msg);
    e.status = r.status;
    throw e;
  }
  if (!r.text) return null;
  try {
    return JSON.parse(r.text);
  } catch {
    return r.text;
  }
}

module.exports = { request, json };
