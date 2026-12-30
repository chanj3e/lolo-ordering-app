'use strict';

/* The day counter, "تصفية", and the closes for any date range. */

const { json, readBody } = require('../http');
const { publicDay, markDayStarted, clearDay } = require('../day');
const { stats, isVisibleNow, sumOf, listOrders, ST_COUNTED } = require('../orders');
const { bizDayKey } = require('../time');
const { tokenOk } = require('../security');

async function handle(ctx) {
  const { req, res, u } = ctx;
  const p = u.pathname;
  const method = ctx.method;

  /* ---------- يوم العمل: العدّاد والتصفية ---------- */
  if (p === '/api/day' && method === 'GET') {
    if (!tokenOk(req)) return json(res, 401, { error: 'token' });
    return json(res, 200, {
      ok: true,
      day: publicDay(),
      stats: stats(),
      orders: listOrders().filter(isVisibleNow).slice(-200)
    });
  }
  /* «ابدأ الاستقبال» في الداشبورد بيسجل بداية الخدمة — العد بيبدأ من اللحظة دي */
  if (p === '/api/day/start' && method === 'POST') {
    if (!tokenOk(req)) return json(res, 401, { error: 'token' });
    const body = await readBody(req).catch(() => ({}));
    markDayStarted(body.by || 'dashboard');
    return json(res, 200, { ok: true, day: publicDay() });
  }
  if (p === '/api/day/clear' && method === 'POST') {
    if (!tokenOk(req)) return json(res, 401, { error: 'token' });
    const body = await readBody(req).catch(() => ({}));
    const day = clearDay(body.by || 'dashboard');
    return json(res, 200, { ok: true, day, stats: stats() });
  }

  /* ---------- التقفيلات: أي مدى تواريخ ---------- */
  if (p === '/api/closes' && method === 'GET') {
    if (!tokenOk(req)) return json(res, 401, { error: 'token' });
    const from = /^\d{4}-\d{2}-\d{2}$/.test(u.searchParams.get('from') || '') ? u.searchParams.get('from') : bizDayKey();
    const to = /^\d{4}-\d{2}-\d{2}$/.test(u.searchParams.get('to') || '') ? u.searchParams.get('to') : from;
    const lo = from <= to ? from : to;
    const hi = from <= to ? to : from;
    const rows = listOrders()
      .filter((o) => {
        const k = bizDayKey(o.createdAt);
        return k && k >= lo && k <= hi;
      })
      .sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt))
      .map((o) => ({
        id: o.id,
        dayKey: bizDayKey(o.createdAt),
        seq: o.seq || o.number || 0,
        number: o.seq || o.number || 0,
        createdAt: o.createdAt,
        status: o.status,
        itemsTotal: Number(o.itemsTotal != null ? o.itemsTotal : o.subtotal) || 0,
        delivery: Number(o.delivery) || 0,
        total: Number(o.total) || 0,
        payment: o.payment || '',
        paymentMethod: o.paymentMethod || '',
        paid: !!o.paid,
        trial: !!o.trial,
        zone: (o.customer && o.customer.zone) || (o.zone && o.zone.name) || '',
        discount: Number(o.discount) || 0,
        name: (o.customer && o.customer.name) || '',
        phone: (o.customer && o.customer.phone) || ''
      }));
    const counted = rows.filter((r) => ST_COUNTED.indexOf(r.status) >= 0 && !r.trial);
    return json(res, 200, {
      ok: true,
      from: lo,
      to: hi,
      rows,
      totals: {
        count: counted.length,
        items: sumOf(counted, 'itemsTotal'),
        delivery: sumOf(counted, 'delivery'),
        total: sumOf(counted, 'total'),
        /* للعلم بس: اللي اتخصم من كوبونات — مش جزء من التلات مجاميع */
        discounts: sumOf(counted, 'discount')
      },
      counts: {
        received: rows.length,
        accepted: rows.filter((r) => r.status === 'accepted').length,
        ready: rows.filter((r) => r.status === 'ready').length,
        out: rows.filter((r) => r.status === 'out_for_delivery').length,
        delivered: rows.filter((r) => r.status === 'delivered').length,
        rejected: rows.filter((r) => r.status === 'rejected').length,
        pending: rows.filter((r) => r.status === 'pending').length
      }
    });
  }

  return false;
}

module.exports = { handle };
