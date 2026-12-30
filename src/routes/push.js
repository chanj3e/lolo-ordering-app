'use strict';

/* Web-push subscription from the customer app. */

const { json, readBody } = require('../http');
const { publicKey, addPushSub, subscriberCount } = require('../push');

async function handle(ctx) {
  const { req, res, u } = ctx;
  const p = u.pathname;
  const method = ctx.method;

  /* ---------- إشعارات الويب ---------- */
  if (p === '/api/push/key' && method === 'GET') {
    return json(res, 200, { ok: true, publicKey: publicKey() });
  }
  if (p === '/api/push/subscribe' && method === 'POST') {
    const body = await readBody(req).catch(() => ({}));
    const rec = addPushSub(body.subscription, body.orderId, body.phone);
    if (!rec) return json(res, 400, { ok: false, code: 'BAD_SUB', message: 'اشتراك غير صالح' });
    return json(res, 201, { ok: true, count: subscriberCount() });
  }

  return false;
}

module.exports = { handle };
