'use strict';

const fs = require('fs');
const { SETTINGS_FILE, DATA_DIR, DAY_START_HOUR, DAY_END_HOUR } = require('./config');
const { broadcast, broadcastPublic } = require('./events');
const log = require('./log');

/* Shop settings. Today it is only the fallback delivery fee, used for an order
   that arrives without a zone. */

let settings = { deliveryFee: 0 };

function loadSettings() {
  try {
    const o = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8'));
    if (o && typeof o === 'object') settings = { deliveryFee: Math.max(0, Math.min(500, Number(o.deliveryFee) || 0)) };
  } catch (e) {
    if (e.code !== 'ENOENT') log.error('مش قادر أقرا settings.json: ' + e.message);
  }
}

function saveSettings() {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const tmp = SETTINGS_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(settings, null, 1));
    fs.renameSync(tmp, SETTINGS_FILE);
  } catch (e) {
    log.error('مش قادر أحفظ settings.json: ' + e.message);
  }
}

function publicSettings() {
  return { deliveryFee: Number(settings.deliveryFee) || 0, dayStartHour: DAY_START_HOUR, dayEndHour: DAY_END_HOUR };
}

function deliveryFee() {
  return Number(settings.deliveryFee) || 0;
}

function setDeliveryFee(value) {
  settings.deliveryFee = Math.max(0, Math.min(500, Number(value) || 0));
  saveSettings();
  broadcast('settings', publicSettings());
  broadcastPublic('settings', publicSettings());
}

module.exports = { loadSettings, publicSettings, deliveryFee, setDeliveryFee };
