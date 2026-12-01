'use strict';
// הרצת פקודות מערכת (PowerShell ב-Windows)
const { execFile } = require('child_process');

const isWin = process.platform === 'win32';

function run(cmd, args, opts = {}) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, {
      timeout: opts.timeout || 15000,
      maxBuffer: 32 * 1024 * 1024,
      windowsHide: true,
      encoding: 'utf8'
    }, (err, stdout, stderr) => {
      if (err) {
        err.stdout = stdout;
        err.stderr = stderr;
        return reject(err);
      }
      resolve(stdout);
    });
  });
}

function powershell(script, opts) {
  return run('powershell.exe', [
    '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command',
    '[Console]::OutputEncoding=[System.Text.Encoding]::UTF8; ' + script
  ], opts);
}

function parseJsonList(text) {
  const t = String(text || '').trim();
  if (!t) return [];
  const v = JSON.parse(t);
  return Array.isArray(v) ? v : [v];
}

module.exports = { run, powershell, parseJsonList, isWin };
