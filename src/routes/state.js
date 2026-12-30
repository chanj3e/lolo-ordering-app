'use strict';

/* Health, the full dashboard state, receiving on/off and the dashboard unlock. */

const { json, readBody } = require('../http');
const { publicReceiving, setReceiving, isOn } = require('../receiving');
const { publicMenuState } = require('../menu');
const { publicDay } = require('../day');
const { publicSettings } = require('../settings');
const { stats, listOrders } = require('../orders');
const { token, tokenOk, checkDashPassword } = require('../security');

async function handle(ctx) {
  const { req, res, u } = ctx;
  const p = u.pathname;
  const method = ctx.method;

  /* ---------- read side ---------- */
  if (p === '/api/health') return json(res, 200, { ok: true, time: new Date().toISOString(), receiving: isOn() });

  /* /api/state فيه كل الأوردرات بأسامي وموبايلات وعناوين العملاء — للداشبورد بس.
     التطبيق والموقع مش محتاجينه: بيقروا /api/receiving و /api/orders/:id. */
  if (p === '/api/state') {
    if (!tokenOk(req)) return json(res, 401, { error: 'token' });
    return json(res, 200, {
      serverTime: new Date().toISOString(),
      receiving: isOn(),
      receivingState: publicReceiving(),
      menuState: publicMenuState(),
      day: publicDay(),
      settings: publicSettings(),
      stats: stats(),
      orders: listOrders().slice(-200)
    });
  }

  /* حالة الاستقبال بس — خفيف عشان التطبيق يسأل عليه كل شوية */
  if (p === '/api/receiving' && method === 'GET') {
    return json(res, 200, Object.assign({ ok: true, serverTime: new Date().toISOString() }, publicReceiving()));
  }

  /* الداشبورد بيغيّر الحالة من هنا */
  if (p === '/api/receiving' && method === 'POST') {
    if (!tokenOk(req)) return json(res, 401, { error: 'token' });
    const body = await readBody(req).catch(() => ({}));
    let want = body.receiving;
    if (want === undefined) want = body.on;
    if (want === undefined) want = body.open;
    if (want === undefined && body.state) want = body.state === 'open' || body.state === 'on' || body.state === true;
    if (typeof want === 'string') want = !(want === 'false' || want === '0' || want === 'off' || want === 'closed');
    if (typeof want !== 'boolean') return json(res, 400, { error: 'محتاج receiving: true أو false', code: 'BAD_BODY' });
    setReceiving(want, body.by || 'dashboard');
    return json(res, 200, Object.assign({ ok: true }, publicReceiving()));
  }

  /* ---------- فتح الداشبورد بالباسورد ---------- */
  if (p === '/api/unlock' && method === 'POST') {
    const body = await readBody(req).catch(() => ({}));
    if (!checkDashPassword(body.password || '')) {
      return json(res, 401, { ok: false, code: 'BAD_PASSWORD', message: 'الباسورد غلط' });
    }
    return json(res, 200, { ok: true, token: token() });
  }

  return false;
}

module.exports = { handle };
