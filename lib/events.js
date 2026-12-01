'use strict';
// יומן "פעילות אחרונה" – נשמר ב-events.json
const fs = require('fs');
const path = require('path');

const FILE = path.join(path.dirname(require('./config').FILE), 'events.json');
const MAX = 200;
let events = [];

try {
  events = JSON.parse(fs.readFileSync(FILE, 'utf8'));
  if (!Array.isArray(events)) events = [];
} catch { events = []; }

let saveTimer = null;
function persist() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try { fs.writeFileSync(FILE, JSON.stringify(events), 'utf8'); } catch { /* ignore */ }
  }, 500);
}

function add(type, text) {
  events.unshift({ t: Date.now(), type, text: String(text).slice(0, 300) });
  if (events.length > MAX) events.length = MAX;
  persist();
}

function recent(n = 20) {
  return events.slice(0, n);
}

module.exports = { add, recent };
