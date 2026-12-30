'use strict';

const fs = require('fs');
const { DAYS_FILE, DATA_DIR, DAY_START_HOUR, DAY_END_HOUR } = require('./config');
const { cleanText } = require('./text');
const { bizDayKey } = require('./time');
const { broadcast } = require('./events');
const log = require('./log');

/* Business-day counters. Every day has its own order counter; "تصفية" marks the
   moment it was pressed and restarts the counter at one without deleting orders. */

let days = {};

let daysTimer = null;

function loadDays() {
  try {
    const o = JSON.parse(fs.readFileSync(DAYS_FILE, 'utf8'));
    if (o && o.days && typeof o.days === 'object') days = o.days;
  } catch (e) {
    if (e.code !== 'ENOENT') log.error('مش قادر أقرا days.json: ' + e.message);
  }
}

function saveDays() {
  if (daysTimer) return;
  daysTimer = setTimeout(() => {
    daysTimer = null;
    try {
      fs.mkdirSync(DATA_DIR, { recursive: true });
      const tmp = DAYS_FILE + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify({ days }, null, 1));
      fs.renameSync(tmp, DAYS_FILE);
    } catch (e) {
      log.error('مش قادر أحفظ days.json: ' + e.message);
    }
  }, 120);
}

function dayState(key) {
  const k = key || bizDayKey();
  if (!days[k]) days[k] = { seq: 0, startedAt: null, clearedAt: null, clearedSeq: 0 };
  return days[k];
}

function publicDay() {
  const k = bizDayKey();
  const d = dayState(k);
  return {
    dayKey: k,
    seq: d.seq || 0,
    startedAt: d.startedAt || null,
    clearedAt: d.clearedAt || null,
    clearedSeq: d.clearedSeq || 0,
    dayStartHour: DAY_START_HOUR,
    dayEndHour: DAY_END_HOUR,
    serverTime: new Date().toISOString()
  };
}

function nextSeq() {
  const d = dayState();
  d.seq = (d.seq || 0) + 1;
  saveDays();
  return d.seq;
}

function markDayStarted(by) {
  const d = dayState();
  if (d.startedAt) return;
  d.startedAt = new Date().toISOString();
  d.startedBy = cleanText(by, 60);
  saveDays();
  broadcast('day', publicDay());
}

function clearDay(by) {
  const d = dayState();
  d.clearedAt = new Date().toISOString();
  d.clearedSeq = d.seq || 0;
  d.seq = 0;
  d.clearedBy = cleanText(by, 60);
  saveDays();
  broadcast('day', publicDay());
  log.info('تصفية — العد رجع من ١');
  return publicDay();
}

module.exports = { loadDays, publicDay, nextSeq, markDayStarted, clearDay, dayState };
