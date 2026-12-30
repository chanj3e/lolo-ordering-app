'use strict';

/* Delivery zones, read by the app and edited from the dashboard. */

const { json, readBody } = require('../http');
const { publicZones, setZones } = require('../zones');
const { tokenOk } = require('../security');

async function handle(ctx) {
  const { req, res, u } = ctx;
  const p = u.pathname;
  const method = ctx.method;

  /* ---------- مناطق التوصيل ---------- */
  if (p === '/api/zones' && method === 'GET') {
    return json(res, 200, publicZones());
  }
  if (p === '/api/zones' && method === 'POST') {
    if (!tokenOk(req)) return json(res, 401, { error: 'token' });
    const body = await readBody(req).catch(() => ({}));
    if (!Array.isArray(body.zones)) return json(res, 400, { error: 'محتاج zones: []', code: 'BAD_BODY' });
    setZones(body.zones);
    return json(res, 200, publicZones());
  }

  return false;
}

module.exports = { handle };
