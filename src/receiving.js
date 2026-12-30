'use strict';

const fs = require('fs');
const { RECV_FILE, DATA_DIR, OPEN_HOUR, CLOSE_HOUR, CLOSED_MESSAGE } = require('./config');
const { cleanText, toAr } = require('./text');
const { isOpenHours, CLOSED_HOURS_MESSAGE } = require('./time');
const { broadcast, broadcastPublic } = require('./events');
const { markDayStarted } = require('./day');
const { stats } = require('./orders');
const log = require('./log');

/* Whether the restaurant is taking orders right now. */

let receiving = { on: true, updatedAt: null, updatedBy: '' };

function loadReceiving() {
  try {
    const raw = fs.readFileSync(RECV_FILE, 'utf8');
    const o = JSON.parse(raw);
    if (o && typeof o.on === 'boolean') {
      receiving = { on: o.on, updatedAt: o.updatedAt || null, updatedBy: o.updatedBy || '' };
    }
  } catch (e) {
    if (e.code !== 'ENOENT') log.error('مش قادر أقرا receiving.json: ' + e.message);
  }
}

function saveReceiving() {
  // كتابة فورية (مش مؤجلة) عشان لو السيرفر اتقفل بعد التغيير على طول الحالة تفضل صح
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const tmp = RECV_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(receiving, null, 1));
    fs.renameSync(tmp, RECV_FILE);
  } catch (e) {
    log.error('مش قادر أحفظ receiving.json: ' + e.message);
  }
}

function publicReceiving() {
  const hoursOpen = isOpenHours();
  const serviceOpen = receiving.on && hoursOpen;
  return {
    receiving: receiving.on,
    hoursOpen,
    serviceOpen,
    hoursText: toAr(OPEN_HOUR) + ' الصبح – ' + toAr(CLOSE_HOUR) + ' الفجر',
    state: serviceOpen ? 'open' : 'closed',
    updatedAt: receiving.updatedAt,
    updatedBy: receiving.updatedBy,
    message: serviceOpen ? '' : (hoursOpen ? CLOSED_MESSAGE : CLOSED_HOURS_MESSAGE)
  };
}

function setReceiving(on, by) {
  const next = !!on;
  const changed = next !== receiving.on;
  receiving = { on: next, updatedAt: new Date().toISOString(), updatedBy: cleanText(by, 60) };
  saveReceiving();
  if (changed) {
    if (next) markDayStarted(by);
    broadcast('recv', publicReceiving());
    broadcastPublic('receiving', publicReceiving());
    broadcast('stats', stats());
    log.info('الاستقبال ' + (next ? 'اتشغّل' : 'اتقفل'));
  }
  return receiving;
}

function isOn() {
  return receiving.on;
}

module.exports = { loadReceiving, publicReceiving, setReceiving, isOn };
