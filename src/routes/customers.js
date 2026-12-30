'use strict';

/* Customer accounts from the app, and the customer list on the dashboard. */

const { json, readBody } = require('../http');
const customers = require('../customers');
const { publicCustomer, newSession, endSession, customerAuth } = require('../customers');
const { hashPassword, checkPassword } = require('../password');
const { newCode, checkCode, clearCode } = require('../codes');
const { normPhone, cleanText, addUnique } = require('../text');
const { bizDayKey } = require('../time');
const { ordersForPhone, listOrders, ST_COUNTED } = require('../orders');
const { tokenOk } = require('../security');

async function handle(ctx) {
  const { req, res, u } = ctx;
  const p = u.pathname;
  const method = ctx.method;

  /* ---------- حسابات العملاء (من التطبيق) ---------- */
  if (p === '/api/customer/register' && method === 'POST') {
    const body = await readBody(req).catch(() => ({}));
    const phone = normPhone(body.phone);
    const pw = String(body.password || '');
    const name = cleanText(body.name, 120);
    if (phone.length < 10) return json(res, 400, { ok: false, code: 'BAD_PHONE', message: 'رقم الموبايل مش صح' });
    if (pw.length < 6) return json(res, 400, { ok: false, code: 'BAD_PASSWORD', message: 'الباسورد لازم ٦ حروف أو أرقام على الأقل' });
    if (customers.find(phone)) return json(res, 409, { ok: false, code: 'PHONE_TAKEN', message: 'الرقم ده معمول بيه حساب قبل كده — اعمل دخول' });
    customers.add(phone, {
      phone,
      name,
      pass: hashPassword(pw),
      createdAt: new Date().toISOString(),
      addresses: [],
      /* لو الرقم ده ليه أوردرات قديمة، الحساب «غير متحقق» لحد ما الكاشير يديه كود —
         كده محدش يعمل حساب برقم حد ويشوف أوردراته. */
      verified: ordersForPhone(phone).length === 0
    });
    /* أوردرات قديمة اتعملت كضيف بنفس الرقم — بناخد منها الاسم والعنوان */
    ordersForPhone(phone).forEach((o) => {
      const account = customers.find(phone);
      if (!account.name && o.customer && o.customer.name) account.name = o.customer.name;
      if (o.customer && o.customer.address) addUnique(account.addresses, o.customer.address);
    });
    customers.save();
    const token = newSession(phone);
    return json(res, 201, { ok: true, token, customer: publicCustomer(customers.find(phone)) });
  }
  if (p === '/api/customer/login' && method === 'POST') {
    const body = await readBody(req).catch(() => ({}));
    const phone = normPhone(body.phone);
    const c = customers.find(phone);
    if (!c || !checkPassword(String(body.password || ''), c.pass)) {
      return json(res, 401, { ok: false, code: 'BAD_LOGIN', message: 'الرقم أو الباسورد مش مطابق' });
    }
    const token = newSession(phone);
    return json(res, 200, { ok: true, token, customer: publicCustomer(c) });
  }
  /* العميل بيطلب كود تحقق — الكود بيظهر في الداشبورد والكاشير بيقوله له على التليفون */
  if (p === '/api/customer/verify-request' && method === 'POST') {
    const who = customerAuth(req, u);
    if (!who) return json(res, 401, { ok: false, code: 'NO_SESSION', message: 'محتاج تعمل دخول' });
    newCode(who.phone, 'verify');
    return json(res, 200, { ok: true, message: 'كلم المطعم على 01020961090 وهو هيقولك الكود' });
  }
  if (p === '/api/customer/verify' && method === 'POST') {
    const who = customerAuth(req, u);
    if (!who) return json(res, 401, { ok: false, code: 'NO_SESSION', message: 'محتاج تعمل دخول' });
    const body = await readBody(req).catch(() => ({}));
    if (!checkCode(who.phone, body.code, 'verify')) return json(res, 400, { ok: false, code: 'BAD_CODE', message: 'الكود غلط أو انتهى' });
    who.customer.verified = true;
    who.customer.verifiedAt = new Date().toISOString();
    customers.save();
    clearCode(who.phone);
    return json(res, 200, { ok: true, customer: publicCustomer(who.customer) });
  }
  /* استرجاع باسورد: نفس الفكرة — كود من الكاشير */
  if (p === '/api/customer/reset-request' && method === 'POST') {
    const body = await readBody(req).catch(() => ({}));
    const phone = normPhone(body.phone);
    if (!customers.find(phone)) return json(res, 404, { ok: false, code: 'NO_ACCOUNT', message: 'مفيش حساب بالرقم ده' });
    newCode(phone, 'reset');
    return json(res, 200, { ok: true, message: 'كلم المطعم على 01020961090 وهو هيقولك كود الاسترجاع' });
  }
  if (p === '/api/customer/reset' && method === 'POST') {
    const body = await readBody(req).catch(() => ({}));
    const phone = normPhone(body.phone);
    const c = customers.find(phone);
    if (!c) return json(res, 404, { ok: false, code: 'NO_ACCOUNT', message: 'مفيش حساب بالرقم ده' });
    if (!checkCode(phone, body.code, 'reset')) return json(res, 400, { ok: false, code: 'BAD_CODE', message: 'الكود غلط أو انتهى' });
    const pw = String(body.password || '');
    if (pw.length < 6) return json(res, 400, { ok: false, code: 'BAD_PASSWORD', message: 'الباسورد لازم ٦ حروف أو أرقام على الأقل' });
    c.pass = hashPassword(pw);
    c.verified = true;
    customers.save();
    clearCode(phone);
    const token = newSession(phone);
    return json(res, 200, { ok: true, token, customer: publicCustomer(c) });
  }
  /* المفضلة */
  if (p === '/api/customer/favourites' && method === 'GET') {
    const who = customerAuth(req, u);
    if (!who) return json(res, 401, { ok: false, code: 'NO_SESSION', message: 'محتاج تعمل دخول' });
    return json(res, 200, { ok: true, favourites: who.customer.favorites || [] });
  }
  if (p === '/api/customer/favourites' && method === 'POST') {
    const who = customerAuth(req, u);
    if (!who) return json(res, 401, { ok: false, code: 'NO_SESSION', message: 'محتاج تعمل دخول' });
    const body = await readBody(req).catch(() => ({}));
    const list = Array.isArray(body.favourites) ? body.favourites.slice(0, 60).map((x) => cleanText(x, 80)).filter(Boolean) : [];
    who.customer.favorites = list;
    customers.save();
    return json(res, 200, { ok: true, favourites: list });
  }

  if (p === '/api/customer/logout' && method === 'POST') {
    const who = customerAuth(req, u);
    if (who) endSession(who.token);
    return json(res, 200, { ok: true });
  }
  if (p === '/api/customer/me' && method === 'GET') {
    const who = customerAuth(req, u);
    if (!who) return json(res, 401, { ok: false, code: 'NO_SESSION', message: 'محتاج تعمل دخول' });
    const created = Date.parse(who.customer.createdAt || 0) || 0;
    const mine = ordersForPhone(who.phone)
      .filter((o) => who.customer.verified || (Date.parse(o.createdAt) || 0) >= created)
      .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
    return json(res, 200, {
      ok: true,
      customer: publicCustomer(who.customer),
      orders: mine.map((o) => ({
        id: o.id,
        number: o.seq || o.number,
        dayKey: bizDayKey(o.createdAt),
        createdAt: o.createdAt,
        status: o.status,
        itemsTotal: Number(o.itemsTotal != null ? o.itemsTotal : o.subtotal) || 0,
        delivery: Number(o.delivery) || 0,
        total: Number(o.total) || 0,
        items: (o.lines || []).reduce((s, l) => s + (Number(l.qty) || 1), 0),
        payment: o.payment || '',
        paymentMethod: o.paymentMethod || '',
        paid: !!o.paid,
        lines: (o.lines || []).map((l) => ({
          itemId: l.itemId || '',
          name: l.name,
          variant: l.variant || '',
          opt: l.opt || '',
          qty: Number(l.qty) || 1,
          price: Number(l.price) || 0,
          combo: l.combo || [],
          notes: l.notes || ''
        }))
      }))
    });
  }

  /* ---------- العملاء في الداشبورد ---------- */
  if (p === '/api/customers' && method === 'GET') {
    if (!tokenOk(req)) return json(res, 401, { error: 'token' });
    const map = {};
    listOrders().forEach((o) => {
      const ph = normPhone(o.customer && o.customer.phone);
      if (!ph) return;
      let rec = map[ph];
      if (!rec) {
        rec = map[ph] = {
          phone: ph,
          names: [],
          addresses: [],
          orders: [],
          count: 0,
          spent: 0,
          lastAt: null,
          registered: !!customers.find(ph),
          verified: customers.find(ph) ? !!customers.find(ph).verified : false,
          accountName: customers.find(ph) ? (customers.find(ph).name || '') : ''
        };
      }
      if (o.customer && o.customer.name) addUnique(rec.names, o.customer.name);
      if (o.customer && o.customer.address) addUnique(rec.addresses, o.customer.address);
      rec.count++;
      if (ST_COUNTED.indexOf(o.status) >= 0) rec.spent += Number(o.total) || 0;
      const t = Date.parse(o.createdAt) || 0;
      if (!rec.lastAt || t > (Date.parse(rec.lastAt) || 0)) rec.lastAt = o.createdAt;
      rec.orders.push({
        id: o.id,
        number: o.seq || o.number,
        dayKey: bizDayKey(o.createdAt),
        createdAt: o.createdAt,
        total: Number(o.total) || 0,
        itemsTotal: Number(o.itemsTotal != null ? o.itemsTotal : o.subtotal) || 0,
        delivery: Number(o.delivery) || 0,
        status: o.status
      });
    });
    Object.keys(customers.all()).forEach((ph) => {
      if (map[ph]) return;
      const account = customers.find(ph);
      map[ph] = {
        phone: ph,
        names: account.name ? [account.name] : [],
        addresses: (account.addresses || []).slice(0, 10),
        orders: [],
        count: 0,
        spent: 0,
        lastAt: account.createdAt || null,
        registered: true,
        verified: !!account.verified,
        accountName: account.name || ''
      };
    });
    const list = Object.keys(map).map((k) => map[k]).sort((a, b) => (Date.parse(b.lastAt) || 0) - (Date.parse(a.lastAt) || 0));
    list.forEach((r) => { r.orders.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt)); });
    return json(res, 200, { ok: true, count: list.length, accounts: Object.keys(customers.all()).length, customers: list });
  }

  return false;
}

module.exports = { handle };
