'use strict';

const fs = require('fs');
const crypto = require('crypto');
const { CODES_FILE, DATA_DIR } = require('./config');
const { broadcast } = require('./events');
const { find } = require('./customers');
const log = require('./log');

/* Phone verification and password-reset codes. There is no SMS provider, so the
   code appears on the dashboard and the cashier reads it to the customer. */

let codes = {};

function loadCodes() {
  try {
    const o = JSON.parse(fs.readFileSync(CODES_FILE, 'utf8'));
    if (o && o.codes && typeof o.codes === 'object') codes = o.codes;
  } catch (e) { if (e.code !== 'ENOENT') log.error('مش قادر أقرا codes.json: ' + e.message); }
}

function saveCodes() {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const tmp = CODES_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify({ codes }, null, 1));
    fs.renameSync(tmp, CODES_FILE);
  } catch (e) { log.error('مش قادر أحفظ codes.json: ' + e.message); }
}

function newCode(phone, type) {
  const code = String(crypto.randomInt(100000, 1000000));
  codes[phone] = { code, type, createdAt: new Date().toISOString(), expiresAt: Date.now() + 15 * 60 * 1000 };
  saveCodes();
  broadcast('codes', publicCodes());
  return code;
}

function checkCode(phone, code, type) {
  const c = codes[phone];
  if (!c) return false;
  if (Date.now() > (c.expiresAt || 0)) return false;
  if (type && c.type !== type) return false;
  return String(c.code) === String(code || '').trim();
}

function publicCodes() {
  return Object.keys(codes).map((ph) => ({
    phone: ph,
    name: find(ph) ? (find(ph).name || '') : '',
    code: codes[ph].code,
    type: codes[ph].type,
    expiresAt: codes[ph].expiresAt
  })).sort((a, b) => (b.expiresAt || 0) - (a.expiresAt || 0));
}

function clearCode(phone) {
  delete codes[phone];
  saveCodes();
}

module.exports = { loadCodes, newCode, checkCode, publicCodes, clearCode };
