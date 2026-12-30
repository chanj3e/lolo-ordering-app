'use strict';

const fs = require('fs');
const { COUPONS_FILE, DATA_DIR } = require('./config');
const { normCode } = require('./text');
const log = require('./log');

/* Discount codes: a percentage or a fixed amount, with a minimum order, an expiry
   date and a use limit. */

let coupons = [];

function loadCoupons() {
  try {
    const o = JSON.parse(fs.readFileSync(COUPONS_FILE, 'utf8'));
    if (o && Array.isArray(o.coupons)) coupons = o.coupons;
  } catch (e) { if (e.code !== 'ENOENT') log.error('مش قادر أقرا coupons.json: ' + e.message); }
}

function saveCoupons() {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const tmp = COUPONS_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify({ coupons }, null, 1));
    fs.renameSync(tmp, COUPONS_FILE);
  } catch (e) { log.error('مش قادر أحفظ coupons.json: ' + e.message); }
}

function findCoupon(code) {
  const c = normCode(code);
  if (!c) return null;
  return coupons.find((x) => normCode(x.code) === c) || null;
}

function publicCoupon(c) {
  return { code: c.code, type: c.type, value: c.value, min: c.min || 0, active: c.active !== false, expiresAt: c.expiresAt || null, limit: c.limit || 0, used: c.used || 0 };
}

function checkCoupon(code, subtotal) {
  const c = findCoupon(code);
  const sub = Number(subtotal) || 0;
  if (!c) return { ok: false, code: 'NOT_FOUND', message: 'الكود مش موجود' };
  if (c.active === false) return { ok: false, code: 'INACTIVE', message: 'الكود متوقف' };
  if (c.expiresAt && Date.parse(c.expiresAt) < Date.now()) return { ok: false, code: 'EXPIRED', message: 'الكود خلصت مدته' };
  if (c.limit && (c.used || 0) >= c.limit) return { ok: false, code: 'USED_UP', message: 'الكود خلص' };
  if (c.min && sub < Number(c.min)) return { ok: false, code: 'MIN', message: 'الكود للأوردرات من ' + c.min + ' ج.م' };
  let discount = c.type === 'percent' ? Math.round(sub * (Number(c.value) || 0) / 100) : Math.round(Number(c.value) || 0);
  discount = Math.max(0, Math.min(sub, discount));
  return { ok: true, code: c.code, type: c.type, value: c.value, discount, message: 'الخصم ' + discount + ' ج.م' };
}

function publicCoupons() {
  return coupons.map(publicCoupon);
}

/* Adding a code that already exists replaces it and keeps its use count. */
function upsertCoupon(rec) {
  const old = findCoupon(rec.code);
  if (old) rec.used = old.used || 0;
  coupons = coupons.filter((c) => normCode(c.code) !== normCode(rec.code));
  coupons.push(rec);
  saveCoupons();
  return rec;
}

function deleteCoupon(code) {
  const key = normCode(code);
  coupons = coupons.filter((c) => normCode(c.code) !== key);
  saveCoupons();
}

module.exports = {
  loadCoupons,
  publicCoupon,
  publicCoupons,
  checkCoupon,
  upsertCoupon,
  deleteCoupon
};
