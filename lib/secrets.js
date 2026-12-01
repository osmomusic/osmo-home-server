'use strict';
// הצפנת סודות (סיסמאות ומפתחות) לפני שהם נשמרים ב-config.json
// Windows: DPAPI (אחסון מוגן של Windows, ברמת המחשב – עובד גם כשהשרת רץ כשירות SYSTEM וגם כמשתמש רגיל).
//          קובץ שהועתק למחשב אחר לא ניתן לפענוח.
// מערכות אחרות: AES-256-GCM עם מפתח בקובץ נפרד שרק המשתמש יכול לקרוא.
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const isWin = process.platform === 'win32';
const ENTROPY = 'OsmoHomeServer.v1';
const memo = new Map(); // plaintext -> encrypted (כדי לא להצפין מחדש בכל שמירה)

function isEncrypted(v) {
  return typeof v === 'string' && /^(dpapi|aes):/.test(v);
}

function ps(script) {
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script], {
    encoding: 'utf8', windowsHide: true, timeout: 20000
  });
  if (r.status !== 0) throw new Error('DPAPI: ' + String(r.stderr || r.error || 'שגיאה').trim().slice(0, 200));
  return String(r.stdout).trim();
}

function dpapi(op, b64) {
  const fn = op === 'protect' ? 'Protect' : 'Unprotect';
  return ps(
    'Add-Type -AssemblyName System.Security; ' +
    '$e=[Text.Encoding]::UTF8.GetBytes("' + ENTROPY + '"); ' +
    '$d=[Convert]::FromBase64String("' + b64 + '"); ' +
    '[Convert]::ToBase64String([Security.Cryptography.ProtectedData]::' + fn + '($d,$e,[Security.Cryptography.DataProtectionScope]::LocalMachine))'
  );
}

function keyFile() {
  const dir = process.env.OSMO_KEY_DIR || path.join(os.homedir(), '.osmo-home-server');
  return path.join(dir, 'secret.key');
}

function aesKey() {
  const f = keyFile();
  try {
    return Buffer.from(fs.readFileSync(f, 'utf8').trim(), 'hex');
  } catch {
    fs.mkdirSync(path.dirname(f), { recursive: true, mode: 0o700 });
    const k = crypto.randomBytes(32);
    fs.writeFileSync(f, k.toString('hex'), { mode: 0o600 });
    return k;
  }
}

function encrypt(plain) {
  if (plain == null || plain === '' || isEncrypted(plain)) return plain;
  const s = String(plain);
  if (memo.has(s)) return memo.get(s);
  let out;
  if (isWin) {
    out = 'dpapi:' + dpapi('protect', Buffer.from(s, 'utf8').toString('base64'));
  } else {
    const iv = crypto.randomBytes(12);
    const c = crypto.createCipheriv('aes-256-gcm', aesKey(), iv);
    const enc = Buffer.concat([c.update(s, 'utf8'), c.final()]);
    out = 'aes:' + Buffer.concat([iv, c.getAuthTag(), enc]).toString('base64');
  }
  memo.set(s, out);
  return out;
}

function decrypt(v) {
  if (!isEncrypted(v)) return v;
  let plain;
  if (v.startsWith('dpapi:')) {
    if (!isWin) throw new Error('הסוד הוצפן ב-Windows ואי אפשר לפענח אותו במערכת אחרת');
    plain = Buffer.from(dpapi('unprotect', v.slice(6)), 'base64').toString('utf8');
  } else {
    const buf = Buffer.from(v.slice(4), 'base64');
    const d = crypto.createDecipheriv('aes-256-gcm', aesKey(), buf.subarray(0, 12));
    d.setAuthTag(buf.subarray(12, 28));
    plain = Buffer.concat([d.update(buf.subarray(28)), d.final()]).toString('utf8');
  }
  memo.set(plain, v);
  return plain;
}

module.exports = { encrypt, decrypt, isEncrypted };
