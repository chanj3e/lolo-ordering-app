'use strict';

/* Discount codes. */

const { json, readBody } = require('../http');
const { publicCoupon, publicCoupons, checkCoupon, upsertCoupon, deleteCoupon } = require('../coupons');
const { normCode } = require('../text');
const { tokenOk } = require('../security');

async function handle(ctx) {
  const { req, res, u } = ctx;
  const p = u.pathname;
  const method = ctx.method;

  /* ---------- الكوبونات ---------- */
  if (p === '/api/coupons' && method === 'GET') {
    if (!tokenOk(req)) return json(res, 401, { error: 'token' });
    return json(res, 200, { ok: true, coupons: publicCoupons() });
  }
  if (p === '/api/coupons' && method === 'POST') {
    if (!tokenOk(req)) return json(res, 401, { error: 'token' });
    const body = await readBody(req).catch(() => ({}));
    if (body.del) {
      deleteCoupon(body.del);
      return json(res, 200, { ok: true, coupons: publicCoupons() });
    }
    const code = normCode(body.code);
    if (!code || code.length < 3) return json(res, 400, { ok: false, code: 'BAD_CODE', message: 'الكود قصير' });
    const type = body.type === 'amount' ? 'amount' : 'percent';
    const value = Math.max(0, Number(body.value) || 0);
    if (type === 'percent' && value > 90) return json(res, 400, { ok: false, code: 'BAD_VALUE', message: 'النسبة كبيرة أوي' });
    const rec = {
      code,
      type,
      value,
      min: Math.max(0, Number(body.min) || 0),
      active: body.active === undefined ? true : !!body.active,
      expiresAt: body.expiresAt ? String(body.expiresAt).slice(0, 10) : null,
      limit: Math.max(0, Number(body.limit) || 0),
      used: 0,
      createdAt: new Date().toISOString()
    };
    upsertCoupon(rec);
    return json(res, 200, { ok: true, coupon: publicCoupon(rec), coupons: publicCoupons() });
  }
  if (p === '/api/coupon/check' && method === 'POST') {
    const body = await readBody(req).catch(() => ({}));
    const r = checkCoupon(body.code, body.subtotal);
    return json(res, r.ok ? 200 : 200, r);
  }

  return false;
}

module.exports = { handle };
