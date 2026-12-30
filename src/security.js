'use strict';

const fs = require('fs');
const crypto = require('crypto');
const { SEC_FILE, DATA_DIR, DEFAULT_PASSWORD_HASH } = require('./config');
const { checkPassword } = require('./password');
const log = require('./log');

/* Dashboard access. The token is generated once and kept in data/security.json;
   every dashboard API call carries it in the X-Lolo-Token header. */

let TOKEN = process.env.DASHBOARD_TOKEN || ''; // لو متحدد، لازم يتقري في الهيدر X-Lolo-Token
/* ولو مش متحدد، بيتولّد مرة واحدة في data/security.json وبيتبعت للداشبورد بعد الباسورد */

let security = { token: '', passwordHash: DEFAULT_PASSWORD_HASH };

function loadSecurity() {
  try {
    const o = JSON.parse(fs.readFileSync(SEC_FILE, 'utf8'));
    if (o && typeof o === 'object') {
      security = {
        token: o.token || '',
        passwordHash: o.passwordHash || DEFAULT_PASSWORD_HASH
      };
    }
  } catch (e) { if (e.code !== 'ENOENT') log.error('مش قادر أقرا security.json: ' + e.message); }
  if (!security.token) {
    security.token = crypto.randomBytes(24).toString('hex');
    saveSecurity();
  }
  if (!TOKEN) TOKEN = security.token;
}

function saveSecurity() {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const tmp = SEC_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(security, null, 1));
    fs.renameSync(tmp, SEC_FILE);
  } catch (e) { log.error('مش قادر أحفظ security.json: ' + e.message); }
}

function checkDashPassword(pw) {
  const given = String(pw == null ? '' : pw).trim();
  const envPw = String(process.env.DASHBOARD_PASSWORD || '').trim();
  if (envPw) return given === envPw;
  const hash = security.passwordHash || DEFAULT_PASSWORD_HASH;
  if (!hash || hash.indexOf('scrypt$') !== 0) return false;
  return checkPassword(given, hash);
}

/* Every dashboard route asks these instead of reading the token directly, so the
   rule lives in one place. An empty token means the check is switched off. */
function token() {
  return TOKEN;
}

function tokenOk(req) {
  const given = req.headers['x-lolo-token'] || '';
  return !TOKEN || given === TOKEN;
}

function tokenOkOrQuery(req, url) {
  const given = req.headers['x-lolo-token'] || url.searchParams.get('token') || '';
  return !TOKEN || given === TOKEN;
}

module.exports = { loadSecurity, token, tokenOk, tokenOkOrQuery, checkDashPassword };
