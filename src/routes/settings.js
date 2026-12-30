'use strict';

/* Public config the app reads, and the dashboard settings. */

const { json, readBody } = require('../http');
const { publicSettings, setDeliveryFee } = require('../settings');
const { publicReceiving } = require('../receiving');
const { OPEN_HOUR, CLOSE_HOUR } = require('../config');
const { tokenOk } = require('../security');

async function handle(ctx) {
  const { req, res, u } = ctx;
  const p = u.pathname;
  const method = ctx.method;

  /* ---------- إعدادات عامة (التطبيق بيقرا رسوم الدليفري من هنا) ---------- */
  if (p === '/api/config' && method === 'GET') {
    const pr = publicReceiving();
    return json(res, 200, Object.assign({
      ok: true,
      serverTime: new Date().toISOString(),
      open: pr.serviceOpen,
      hoursOpen: pr.hoursOpen,
      hoursText: pr.hoursText,
      openHour: OPEN_HOUR,
      closeHour: CLOSE_HOUR,
      closedMessage: pr.message
    }, publicSettings()));
  }
  if (p === '/api/settings' && method === 'GET') {
    if (!tokenOk(req)) return json(res, 401, { error: 'token' });
    return json(res, 200, Object.assign({ ok: true }, publicSettings()));
  }
  if (p === '/api/settings' && method === 'POST') {
    if (!tokenOk(req)) return json(res, 401, { error: 'token' });
    const body = await readBody(req).catch(() => ({}));
    if (body.deliveryFee !== undefined) setDeliveryFee(body.deliveryFee);
    return json(res, 200, Object.assign({ ok: true }, publicSettings()));
  }

  return false;
}

module.exports = { handle };
