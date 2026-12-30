'use strict';

const fs = require('fs');
const { ORDERS_FILE, DATA_DIR, KEEP_ORDERS, PAY_METHODS, PAY_LABEL_FROM_TEXT } = require('./config');
const { cleanText, normPhone, addUnique } = require('./text');
const { bizDayKey } = require('./time');
const customers = require('./customers');
const { nextSeq, markDayStarted, dayState } = require('./day');
const { findZone } = require('./zones');
const { checkCoupon } = require('./coupons');
const { deliveryFee } = require('./settings');
const log = require('./log');

/* The orders themselves: what an order is, how it is priced, and what the day
   totals count. */

let state = { orders: [], seq: 0 };

let saveTimer = null;

function loadState() {
  try {
    const raw = fs.readFileSync(ORDERS_FILE, 'utf8');
    const o = JSON.parse(raw);
    if (o && Array.isArray(o.orders)) state = { orders: o.orders, seq: o.seq || 0 };
  } catch (e) {
    if (e.code !== 'ENOENT') log.error('مش قادر أقرا orders.json: ' + e.message);
  }
}

function saveState() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    try {
      fs.mkdirSync(DATA_DIR, { recursive: true });
      const tmp = ORDERS_FILE + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify({ seq: state.seq, orders: state.orders.slice(-KEEP_ORDERS) }, null, 1));
      fs.renameSync(tmp, ORDERS_FILE);
    } catch (e) {
      log.error('مش قادر أحفظ orders.json: ' + e.message);
    }
  }, 150);
}

const ST_LIVE = ['pending', 'accepted', 'ready', 'out_for_delivery'];

const ST_COUNTED = ['accepted', 'ready', 'out_for_delivery', 'delivered'];

function isPickupOrder(o) {
  const t = String((o && o.orderType) || '').toLowerCase();
  return t === 'pickup' || t === 'takeaway' || t === 'hall';
}

function isVisibleNow(o) {
  if (!o) return false;
  if (bizDayKey(o.createdAt) !== bizDayKey()) return false;
  const d = dayState();
  if (!d.clearedAt) return true;
  if (new Date(o.createdAt).getTime() > Date.parse(d.clearedAt)) return true;
  /* الأوردر اللي لسه شغال (مستني قرار أو في التحضير) مبيختفيش بالتصفية — بيتشال
     أول ما يخلص (جاهز أو مرفوض)، عشان مايتوهش على الكاشير. */
  return ST_LIVE.indexOf(o.status) >= 0;
}

function sumOf(list, key) {
  return list.reduce((s, o) => s + (Number(o[key]) || 0), 0);
}

function stats() {
  const today = bizDayKey();
  const todays = state.orders.filter((o) => bizDayKey(o.createdAt) === today && !o.trial);
  const accepted = todays.filter((o) => ST_COUNTED.indexOf(o.status) >= 0);
  return {
    dayKey: today,
    received: todays.length,
    pending: todays.filter((o) => o.status === 'pending').length,
    accepted: todays.filter((o) => o.status === 'accepted').length,
    preparing: todays.filter((o) => o.status === 'accepted').length,
    ready: todays.filter((o) => o.status === 'ready').length,
    out: todays.filter((o) => o.status === 'out_for_delivery').length,
    delivered: todays.filter((o) => o.status === 'delivered').length,
    rejected: todays.filter((o) => o.status === 'rejected').length,
    items: sumOf(accepted, 'itemsTotal'),
    delivery: sumOf(accepted, 'delivery'),
    total: sumOf(accepted, 'total'),
    sales: sumOf(accepted, 'itemsTotal')
  };
}

function comboKindOf(v) {
  const k = String(v == null ? '' : v).trim().toLowerCase().replace(/[\s_-]+/g, '');
  if (k === 'drink' || k === 'offerdrink') return 'drink';
  if (k === 'fries' || k === 'offerfries') return 'fries';
  return '';
}

function normalizeLine(l) {
  const qty = Math.max(1, Math.min(99, Number(l.qty) || 1));
  const combo = Array.isArray(l.combo)
    ? l.combo.map((c) => ({ name: cleanText(c.name || c.nameAr, 80), qty: Math.max(1, Number(c.qty) || 1), price: c.price == null ? null : Number(c.price) })).filter((c) => c.name)
    : [];
  const extras = Array.isArray(l.extras)
    ? l.extras.map((e) => (typeof e === 'string' ? { name: cleanText(e, 80), price: null } : { name: cleanText(e.name || e.nameAr, 80), price: e.price == null ? null : Number(e.price) })).filter((e) => e.name)
    : [];
  const unit = l.price != null ? Number(l.price) : (l.unitPrice != null ? Number(l.unitPrice) : null);
  return {
    itemId: cleanText(l.itemId || l.id, 80),
    name: cleanText(l.name || l.nameAr || l.title, 120) || 'صنف',
    variant: cleanText(l.variant || l.size || l.meatLabel, 60),
    opt: cleanText(l.opt || l.choice, 60),
    extras,
    combo,
    comboKind: comboKindOf(l.comboKind || l.comboType),
    meal: !!l.meal,
    notes: cleanText(l.notes || l.note, 300),
    qty,
    price: unit != null && isFinite(unit) ? unit : null,
    lineTotal: l.lineTotal != null ? Number(l.lineTotal) : (unit != null ? unit * qty : null)
  };
}

function buildOrder(raw, meta) {
  const lines = (Array.isArray(raw.lines) ? raw.lines : Array.isArray(raw.items) ? raw.items : []).map(normalizeLine);
  if (!lines.length) throw new Error('الأوردر مفيهوش أصناف');

  const itemsTotal = raw.subtotal != null ? Number(raw.subtotal) : lines.reduce((s, l) => s + (l.lineTotal || 0), 0);
  /* الدليفري بيتجمع لوحده في التقفيلات، والمبيعات = الأصناف بس */
  /* المنطقة هي اللي بتحدد الدليفري. لو مفيش منطقة (طلب قديم) بنرجع لرقم الإعدادات. */
  const zone = findZone(raw.zoneId || raw.zone || (raw.customer && raw.customer.zone));
  const dvRaw = zone ? zone.fee : (raw.deliveryFee != null ? raw.deliveryFee : (raw.delivery != null ? raw.delivery : deliveryFee()));
  const delivery = Math.max(0, Math.min(500, Number(dvRaw) || 0));
  /* الكوبون: بيقلل سعر الأصناف بس، الدليفري زي ما هو */
  const cp = raw.coupon ? checkCoupon(raw.coupon, itemsTotal) : null;
  const discount = cp && cp.ok ? cp.discount : 0;
  const itemsNet = Math.max(0, itemsTotal - discount);
  const total = itemsNet + delivery;
  const cust = raw.customer || {};
  const phone = normPhone(cust.phone || raw.phone);
  const acc = phone ? customers.find(phone) : null;
  const addr = cleanText(cust.address || cust.addr || raw.address, 300);
  if (acc) {
    acc.addresses = acc.addresses || [];
    if (addr) addUnique(acc.addresses, addr);
    customers.save();
  }

  const now = new Date();
  state.seq += 1;
  const seq = nextSeq();
  markDayStarted('order');
  const payRaw = cleanText(raw.payment || raw.paymentMethod || '', 60);
  /* بيقبل الاسم العربي أو المفتاح الإنجليزي (cash / instapay / vodafone) وبيخزن النص العربي */
  const payId = PAY_LABEL_FROM_TEXT[payRaw] || (PAY_METHODS[payRaw] ? payRaw : '');
  const payText = payId ? PAY_METHODS[payId] : payRaw;
  return {
    id: 'ord-' + now.getTime().toString(36) + '-' + state.seq,
    seq,
    number: seq,
    dayKey: bizDayKey(now),
    createdAt: now.toISOString(),
    receivedAt: now.toISOString(),
    source: meta.source || 'site',
    orderType: cleanText(raw.orderType || raw.type || 'app', 30) || 'app',
    customer: {
      name: cleanText(cust.name || raw.name, 120) || (acc ? acc.name : ''),
      phone,
      address: addr,
      notes: cleanText(cust.notes || raw.notes, 300),
      zone: zone ? zone.name : '',
      lat: Number(cust.lat) || null,
      lng: Number(cust.lng) || null
    },
    zone: zone ? { id: zone.id, name: zone.name, fee: zone.fee } : null,
    coupon: cp && cp.ok ? cp.code : '',
    discount: discount,
    /* رقم الحساب لو العميل مسجّل أو باعت توكنه — التقفيلات والعملاء بيتجمعوا على الرقم */
    customerId: acc ? phone : '',
    lines,
    itemsTotal: isFinite(itemsNet) ? itemsNet : 0,
    itemsBeforeDiscount: isFinite(itemsTotal) ? itemsTotal : 0,
    discount,
    delivery,
    subtotal: isFinite(itemsTotal) ? itemsTotal : 0,
    total: isFinite(total) ? total : 0,
    /* الدفع بقى بيتحدد بعد ما الأوردر يتسجل (شاشة طريقة الدفع في التطبيق).
       فاضي = العميل لسه ما اختارش، والكاشير بيشوف «لسه ما اختارش». */
    payment: payText,
    paymentMethod: payId,
    paymentSet: !!payId,
    paymentAt: null,
    paymentProof: null,
    paid: false,
    paidAt: null,
    paidBy: '',
    paidSource: '',
    trial: !!raw.trialMode,
    status: 'pending',
    decidedAt: null,
    readyAt: null,
    decidedBy: '',
    rejectReason: '',
    /* مسار التسليم: جاهز ← في الطريق (دليفري بس) ← اتسلّم. سؤال «وصل؟» بعد ١٠ دقايق من الطلوع. */
    outAt: null,
    outBy: '',
    arrivalDueAt: null,
    arrivalAskedAt: null,
    arrivalAnswer: null,
    arrivalAnsweredAt: null,
    deliveredAt: null,
    deliveredBy: ''
  };
}

function demoOrder() {
  return {
    source: 'demo',
    orderType: 'delivery',
    trialMode: true,
    customer: { name: 'محمد أحمد', phone: '01012345678', address: '', notes: 'الجرس بايظ، كلمني' },
    lines: [
      {
        name: 'أورينتال تشيكن', variant: 'Rgular', qty: 1, price: 195,
        combo: [{ name: 'بيج كولا', qty: 2, price: 10 }, { name: 'بطاطس جبنة', qty: 1, price: 55 }],
        extras: [{ name: 'جبنة زيادة' }],
        notes: 'من غير مخلل'
      },
      { name: 'راب مسحب', variant: 'راب', qty: 2, price: 125, combo: [{ name: 'بطاطس عادي', qty: 1, price: 30 }] },
      { name: 'بيج كولا', qty: 1, price: 25 }
    ],
    payment: 'الدفع عند الاستلام',
    paymentMethod: 'cash'
  };
}

function listOrders() {
  return state.orders;
}

function findOrder(id) {
  return state.orders.find((o) => o.id === id) || null;
}

function addOrder(order) {
  state.orders.push(order);
}

function ordersForPhone(phone) {
  const wanted = normPhone(phone);
  return state.orders.filter((o) => normPhone(o.customer && o.customer.phone) === wanted);
}

module.exports = {
  loadState,
  save: saveState,
  listOrders,
  findOrder,
  addOrder,
  ordersForPhone,
  stats,
  isVisibleNow,
  isPickupOrder,
  sumOf,
  ST_LIVE,
  ST_COUNTED,
  buildOrder,
  demoOrder
};
