'use strict';

/* Verification and password-reset codes, read by the cashier on the dashboard. */

const { json, readBody } = require('../http');
const { publicCodes, clearCode } = require('../codes');
const { normPhone } = require('../text');
const { tokenOk } = require('../security');

async function handle(ctx) {
  const { req, res, u } = ctx;
  const p = u.pathname;
  const method = ctx.method;

  /* ---------- أكواد التحقق والاسترجاع (الكاشير بيقراها من الداشبورد) ---------- */
  if (p === '/api/codes' && method === 'GET') {
    if (!tokenOk(req)) return json(res, 401, { error: 'token' });
    return json(res, 200, { ok: true, codes: publicCodes() });
  }
  if (p === '/api/codes/clear' && method === 'POST') {
    if (!tokenOk(req)) return json(res, 401, { error: 'token' });
    const body = await readBody(req).catch(() => ({}));
    const ph = normPhone(body.phone);
    if (ph) clearCode(ph);
    return json(res, 200, { ok: true, codes: publicCodes() });
  }

  return false;
}

module.exports = { handle };
