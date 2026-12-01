'use strict';
// סיסמה, חיבור (session) והגנה מניחוש סיסמאות
const crypto = require('crypto');

const SESSION_TTL = 12 * 60 * 60 * 1000; // 12 שעות
const sessions = new Map();
const attempts = new Map();

function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(String(password), salt, 32);
  return 'scrypt$' + salt.toString('hex') + '$' + hash.toString('hex');
}

function verifyPassword(password, stored) {
  if (!stored || typeof password !== 'string') return false;
  const parts = stored.split('$');
  if (parts.length !== 3) return false;
  const calc = crypto.scryptSync(password, Buffer.from(parts[1], 'hex'), 32);
  const expected = Buffer.from(parts[2], 'hex');
  return expected.length === calc.length && crypto.timingSafeEqual(expected, calc);
}

function safeEqual(a, b) {
  const A = Buffer.from(String(a || ''));
  const B = Buffer.from(String(b || ''));
  return A.length > 0 && A.length === B.length && crypto.timingSafeEqual(A, B);
}

function parseCookies(header) {
  const out = {};
  for (const part of String(header || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

function createSession() {
  const token = crypto.randomBytes(32).toString('hex');
  sessions.set(token, Date.now() + SESSION_TTL);
  return token;
}

function sessionToken(req) {
  return parseCookies(req.headers.cookie).osmo_session || '';
}

function checkSession(req) {
  const token = sessionToken(req);
  if (!token) return false;
  const exp = sessions.get(token);
  if (!exp || exp < Date.now()) {
    sessions.delete(token);
    return false;
  }
  sessions.set(token, Date.now() + SESSION_TTL);
  return true;
}

function destroySession(req) {
  sessions.delete(sessionToken(req));
}

function destroyAllSessions() {
  sessions.clear();
}

// עד 10 ניסיונות כניסה ב-15 דקות לכל כתובת
function allowAttempt(ip) {
  const now = Date.now();
  const list = (attempts.get(ip) || []).filter((t) => now - t < 15 * 60 * 1000);
  if (list.length >= 10) {
    attempts.set(ip, list);
    return false;
  }
  list.push(now);
  attempts.set(ip, list);
  return true;
}

function clearAttempts(ip) {
  attempts.delete(ip);
}

module.exports = {
  hashPassword, verifyPassword, safeEqual, createSession, checkSession,
  destroySession, destroyAllSessions, allowAttempt, clearAttempts, SESSION_TTL
};
