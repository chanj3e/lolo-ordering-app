'use strict';

/* Placing an order, following it, and every dashboard decision on it. */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { json, readBody } = require('../http');
const { isOpenHours, CLOSED_HOURS_MESSAGE } = require('../time');
const { CLOSED_MESSAGE, PAY_METHODS, PROOF_DIR, MAX_PROOF_BYTES } = require('../config');
const { isOn } = require('../receiving');
const { findOrder, addOrder, save, stats, buildOrder, demoOrder, isPickupOrder } = require('../orders');
const { ARRIVAL_ASK_MS } = require('../arrival');
const { broadcast } = require('../events');
const { notifyOrder } = require('../push');
const { imageInfo } = require('../images');
const { cleanText } = require('../text');
const { token, tokenOk } = require('../security');
const log = require('../log');

async function handle(ctx) {
  const { req, res, u } = ctx;
  const p = u.pathname;
  const method = ctx.method;

  /* ---------- site posts an order ---------- */
  if (p === '/api/orders' && method === 'POST') {
    const raw = await readBody(req).catch(() => ({}));
    if (!isOpenHours()) {
      return json(res, 409, {
        ok: false,
        error: 'outside_hours',
        code: 'OUTSIDE_HOURS',
        reason: 'hours',
        receiving: isOn(),
        message: CLOSED_HOURS_MESSAGE,
        serverTime: new Date().toISOString()
      });
    }
    if (!isOn()) {
      return json(res, 409, {
        ok: false,
        error: 'receiving_off',
        code: 'RECEIVING_OFF',
        reason: 'closed',
        receiving: false,
        message: CLOSED_MESSAGE,
        serverTime: new Date().toISOString()
      });
    }
    let order;
    try { order = buildOrder(raw, { source: 'site' }); } catch (e) { return json(res, 400, { error: e.message }); }
    addOrder(order);
    save();
    broadcast('order', order);
    broadcast('stats', stats());
    log.info('أوردر جديد #' + order.number + ' — ' + order.total + ' ج.م');
    return json(res, 201, { ok: true, id: order.id, number: order.number, statusUrl: '/api/orders/' + order.id, statusPage: '/order-status.html?id=' + order.id });
  }

  /* ---------- demo order (زرار في الداشبورد للتجربة) ---------- */
  if (p === '/api/demo-order' && method === 'POST') {
    if (!tokenOk(req)) return json(res, 401, { error: 'token' });
    const order = buildOrder(demoOrder(), { source: 'demo' });
    addOrder(order);
    save();
    broadcast('order', order);
    broadcast('stats', stats());
    return json(res, 201, { ok: true, id: order.id, number: order.number });
  }

  /* ---------- الأوردر كامل (للداشبورد: التقفيلات والعملاء) ---------- */
  const mf = p.match(/^\/api\/orders\/([^/]+)\/full$/);
  if (mf && method === 'GET') {
    if (!tokenOk(req)) return json(res, 401, { error: 'token' });
    const order = findOrder(mf[1]);
    if (!order) return json(res, 404, { error: 'الأوردر مش موجود' });
    return json(res, 200, order);
  }

  /* ---------- customer status (بيقرأه العميل من التطبيق/الصفحة) ---------- */
  const ms = p.match(/^\/api\/orders\/([^/]+)$/);
  if (ms && method === 'GET') {
    const order = findOrder(ms[1]);
    if (!order) return json(res, 404, { error: 'الأوردر مش موجود' });
    return json(res, 200, {
      id: order.id,
      number: order.number,
      status: order.status,
      createdAt: order.createdAt,
      orderType: order.orderType || 'app',
      pickup: isPickupOrder(order),
      decidedAt: order.decidedAt,
      readyAt: order.readyAt,
      outAt: order.outAt || null,
      deliveredAt: order.deliveredAt || null,
      arrivalDueAt: order.arrivalDueAt || null,
      arrivalAskedAt: order.arrivalAskedAt || null,
      arrivalAnswer: order.arrivalAnswer || null,
      payment: order.payment || '',
      paymentMethod: order.paymentMethod || '',
      paymentSet: !!order.paymentSet,
      /* مفيش اسم الملف ولا مفتاح الصورة هنا: الرد ده عام (أي حد معاه رقم الأوردر).
         الصورة نفسها بتتقرا بمفتاحها من /api/proof/:id?key=… أو بتوكن الداشبورد. */
      paymentProof: order.paymentProof
        ? { at: order.paymentProof.at || null, w: order.paymentProof.w || 0, h: order.paymentProof.h || 0 }
        : null,
      paid: !!order.paid,
      /* الأصناف والإجمالي: العميل يشوف طلب إيه بالظبط من صفحة المتابعة.
         itemsBeforeDiscount = مجموع الأصناف قبل الخصم، itemsTotal = بعده.
         العرض: قبل الخصم − الخصم + الدليفري = الإجمالي. */
      itemsBeforeDiscount: Number(order.itemsBeforeDiscount != null ? order.itemsBeforeDiscount : (Number(order.itemsTotal != null ? order.itemsTotal : order.subtotal) || 0) + (Number(order.discount) || 0)) || 0,
      itemsTotal: Number(order.itemsTotal != null ? order.itemsTotal : order.subtotal) || 0,
      delivery: Number(order.delivery) || 0,
      discount: Number(order.discount) || 0,
      total: Number(order.total) || 0,
      zone: (order.zone && order.zone.name) || '',
      lines: (order.lines || []).map((l) => ({
        name: l.name,
        variant: l.variant || '',
        opt: l.opt || '',
        qty: Number(l.qty) || 1,
        lineTotal: Number(l.lineTotal) || 0,
        combo: (l.combo || []).map((c) => ({ name: c.name, qty: Number(c.qty) || 1 }))
      }))
    });
  }

  /* ---------- العميل اختار طريقة الدفع (بعد ما الأوردر اتسجل) ---------- */
  const mpay = p.match(/^\/api\/orders\/([^/]+)\/payment$/);
  if (mpay && method === 'POST') {
    const order = findOrder(mpay[1]);
    if (!order) return json(res, 404, { error: 'الأوردر مش موجود' });
    if (order.status === 'rejected') return json(res, 409, { error: 'الأوردر مرفوض', code: 'ORDER_REJECTED' });
    const body = await readBody(req).catch(() => ({}));
    const key = cleanText(body.method || body.paymentMethod, 20);
    if (!PAY_METHODS[key]) return json(res, 400, { error: 'طريقة الدفع مش معروفة', code: 'BAD_PAYMENT' });
    order.paymentMethod = key;
    order.payment = PAY_METHODS[key];
    order.paymentSet = true;
    order.paymentAt = new Date().toISOString();
    save();
    broadcast('update', order);
    log.info('أوردر #' + order.number + ' دفع: ' + order.payment);
    /* الرد عام (أي حد معاه رقم الأوردر) — بيرجع حالة الدفع بس، مش بيانات العميل */
    return json(res, 200, {
      ok: true,
      id: order.id,
      number: order.number,
      status: order.status,
      payment: order.payment || '',
      paymentMethod: order.paymentMethod || '',
      paymentSet: !!order.paymentSet
    });
  }

  /* ---------- صورة التحويل (انستا باي / فودافون كاش) ---------- */
  const mproof = p.match(/^\/api\/orders\/([^/]+)\/proof$/);
  if (mproof && method === 'POST') {
    const order = findOrder(mproof[1]);
    if (!order) return json(res, 404, { error: 'الأوردر مش موجود' });
    if (order.status === 'rejected') return json(res, 409, { error: 'الأوردر مرفوض', code: 'ORDER_REJECTED' });
    const body = await readBody(req, 6 * 1024 * 1024).catch(() => null);
    if (!body) return json(res, 413, { error: 'الصورة كبيرة أوي', code: 'PROOF_TOO_BIG' });
    const mm = /^data:image\/[a-z0-9.+-]+;base64,([A-Za-z0-9+/=\s]+)$/i.exec(String(body.dataUrl || ''));
    if (!mm) return json(res, 400, { error: 'ارفع صورة من الكاميرا أو الاستوديو — الملف ده مش صورة', code: 'NOT_IMAGE' });
    const buf = Buffer.from(mm[1].replace(/\s+/g, ''), 'base64');
    if (!buf.length) return json(res, 400, { error: 'الصورة فاضية — جرّب صورة تانية', code: 'BAD_PROOF' });
    if (buf.length > MAX_PROOF_BYTES) return json(res, 413, { error: 'الصورة كبيرة أوي — جرّب صورة أصغر', code: 'PROOF_TOO_BIG' });
    const info = imageInfo(buf);
    if (!info) return json(res, 400, { error: 'ارفع صورة من الكاميرا أو الاستوديو — الملف ده مش صورة', code: 'NOT_IMAGE' });
    if (info.w && info.h && (info.w < 120 || info.h < 120)) {
      return json(res, 400, { error: 'الصورة صغيرة أوي — صوّر الشاشة تاني وأوضح', code: 'PROOF_TOO_SMALL' });
    }
    if (info.w && info.h && info.w * info.h > 40000000) {
      return json(res, 413, { error: 'أبعاد الصورة كبيرة أوي', code: 'PROOF_TOO_BIG' });
    }
    const mime = info.mime;
    const ext = mime === 'image/png' ? '.png' : mime === 'image/webp' ? '.webp' : '.jpg';
    const file = order.id + ext;
    try {
      fs.mkdirSync(PROOF_DIR, { recursive: true });
      fs.writeFileSync(path.join(PROOF_DIR, file), buf);
      /* لو كان فيه صورة قديمة بامتداد تاني، نشيلها */
      ['.jpg', '.png', '.webp'].filter((x) => x !== ext).forEach((x) => {
        const old = path.join(PROOF_DIR, order.id + x);
        if (fs.existsSync(old)) { try { fs.unlinkSync(old); } catch {} }
      });
    } catch (e) {
      return json(res, 500, { error: 'مش قادر أحفظ الصورة: ' + e.message });
    }
    const orig = cleanText(body.name, 120) || ('transfer' + ext);
    /* الصورة دليل رفعه العميل — مش تأكيد دفع. الأوردر بيفضل «مستني تأكيد الدفع»
       لحد ما الكاشير يراجع حسابه ويأكد بنفسه. */
    /* مفتاح عشوائي للصورة: من غيره محدش يقدر يقرا صورة تحويل العميل حتى لو عرف رقم الأوردر */
    order.paymentProof = {
      file, mime, bytes: buf.length, name: orig, w: info.w || 0, h: info.h || 0,
      at: new Date().toISOString(),
      key: crypto.randomBytes(16).toString('hex')
    };
    save();
    broadcast('update', order);
    log.info('أوردر #' + order.number + ' اترفعت صورة تحويل (' + Math.round(buf.length / 1024) + ' ك.ب)');
    /* بيرجع الصورة اللي اترفعت دلوقتي (بمفتاحها) — مش بيانات العميل */
    return json(res, 200, { ok: true, id: order.id, proof: order.paymentProof });
  }

  /* ---------- قراءة/تنزيل الصورة ---------- */
  const gproof = p.match(/^\/api\/proof\/([^/]+)$/);
  if (gproof && method === 'GET') {
    const order = findOrder(gproof[1]);
    if (!order || !order.paymentProof || !order.paymentProof.file) return json(res, 404, { error: 'مفيش صورة تحويل على الأوردر ده' });
    /* صورة التحويل بيانات عميل: بتتقرا بتوكن الداشبورد أو بمفتاح الأوردر بس */
    const givenTok = req.headers['x-lolo-token'] || u.searchParams.get('token') || '';
    const proofKey = order.paymentProof.key || '';
    const givenKey = u.searchParams.get('key') || '';
    const tokOk = !!token() && givenTok === token();
    const keyOk = !!proofKey && givenKey === proofKey;
    if (!tokOk && !keyOk) return json(res, 401, { error: 'token' });
    const full = path.join(PROOF_DIR, path.basename(order.paymentProof.file));
    if (!fs.existsSync(full)) return json(res, 404, { error: 'ملف الصورة مش موجود على الجهاز' });
    const stt = fs.statSync(full);
    const dl = u.searchParams.get('download') === '1';
    const name = order.paymentProof.name || path.basename(full);
    const ascii = (name.replace(/[^\x20-\x7E]/g, '_').replace(/["\\\r\n]/g, '') || ('proof' + path.extname(full)));
    res.writeHead(200, {
      'Content-Type': order.paymentProof.mime || 'image/jpeg',
      'Content-Length': stt.size,
      'Cache-Control': 'no-store',
      'Content-Disposition': (dl ? 'attachment' : 'inline') + '; filename="' + ascii + '"; filename*=UTF-8\'\'' + encodeURIComponent(name)
    });
    return fs.createReadStream(full).pipe(res);
  }

  /* ---------- الكاشير علّم الأوردر مدفوع بيده ---------- */
  const mpaid = p.match(/^\/api\/orders\/([^/]+)\/paid$/);
  if (mpaid && method === 'POST') {
    if (!tokenOk(req)) return json(res, 401, { error: 'token' });
    const order = findOrder(mpaid[1]);
    if (!order) return json(res, 404, { error: 'الأوردر مش موجود' });
    const body = await readBody(req).catch(() => ({}));
    const want = body.paid === undefined ? true : !!body.paid;
    order.paid = want;
    order.paidAt = want ? new Date().toISOString() : null;
    order.paidBy = want ? cleanText(body.cashier, 60) : '';
    order.paidSource = want ? 'cashier' : '';
    save();
    broadcast('update', order);
    return json(res, 200, { ok: true, order });
  }

  /* ---------- العميل رد على سؤال «وصل أوردرك؟» ---------- */
  const marr = p.match(/^\/api\/orders\/([^/]+)\/arrived$/);
  if (marr && method === 'POST') {
    const order = findOrder(marr[1]);
    if (!order) return json(res, 404, { error: 'الأوردر مش موجود' });
    if (order.status !== 'out_for_delivery' && order.status !== 'delivered') {
      return json(res, 409, { error: 'الأوردر مش في الطريق', status: order.status });
    }
    const body = await readBody(req).catch(() => ({}));
    const yes = body.arrived === undefined ? true : !!body.arrived;
    order.arrivalAnswer = yes ? 'yes' : 'no';
    order.arrivalAnsweredAt = new Date().toISOString();
    if (yes && order.status !== 'delivered') {
      order.status = 'delivered';
      order.deliveredAt = order.arrivalAnsweredAt;
      order.deliveredBy = 'العميل';
    }
    save();
    broadcast('update', order);
    broadcast('stats', stats());
    log.info('العميل رد على أوردر #' + order.number + ': ' + order.arrivalAnswer);
    return json(res, 200, { ok: true, status: order.status, arrivalAnswer: order.arrivalAnswer });
  }

  /* ---------- accept / reject / ready / out / delivered ---------- */
  const m = p.match(/^\/api\/orders\/([^/]+)\/(accept|reject|ready|out|delivered)$/);
  if (m && method === 'POST') {
    if (!tokenOk(req)) return json(res, 401, { error: 'token' });
    const order = findOrder(m[1]);
    if (!order) return json(res, 404, { error: 'الأوردر مش موجود' });
    const body = await readBody(req).catch(() => ({}));
    const action = m[2];

    if (action === 'ready') {
      if (order.status !== 'accepted') return json(res, 409, { error: 'الأوردر مش في التحضير', status: order.status });
      /* انستا باي / فودافون كاش: مفيش تسليم قبل ما الكاشير يأكد إن الفلوس وصلت */
      if ((order.paymentMethod === 'instapay' || order.paymentMethod === 'vodafone') && !order.paid) {
        return json(res, 409, {
          ok: false,
          error: 'لازم تأكد استلام المبلغ الأول — الأوردر دفع ' + (PAY_METHODS[order.paymentMethod] || '') + ' ولسه مش متأكد',
          code: 'PAYMENT_UNCONFIRMED',
          payment: order.payment,
          paymentMethod: order.paymentMethod
        });
      }
      order.status = 'ready';
      order.readyAt = new Date().toISOString();
      order.readyBy = cleanText(body.cashier, 60);
      save();
      broadcast('update', order);
      /* استلام من الفرع: «جاهز للاستلام». دليفري: «جاهز»، وبعدها خطوة «في الطريق». */
      if (isPickupOrder(order)) {
        notifyOrder(order, 'أوردرك جاهز للاستلام — لولو', 'أوردر #' + (order.seq || order.number) + ' جاهز في الفرع. تعالى استلمه من الكاشير.').catch(() => {});
      } else {
        notifyOrder(order, 'أوردرك جاهز — لولو', 'أوردر #' + (order.seq || order.number) + ' اتجهّز وحطيناه مع الدليفري.').catch(() => {});
      }
      broadcast('stats', stats());
      log.info('أوردر #' + order.number + ' جاهز');
      return json(res, 200, { ok: true, order });
    }

    /* الأوردر طلع مع الدليفري — دليفري بس */
    if (action === 'out') {
      if (order.status !== 'ready') return json(res, 409, { error: 'الأوردر مش جاهز لسه', status: order.status });
      if (isPickupOrder(order)) return json(res, 409, { error: 'الأوردر استلام من الفرع — مفيش دليفري', code: 'NOT_DELIVERY' });
      order.status = 'out_for_delivery';
      order.outAt = new Date().toISOString();
      order.outBy = cleanText(body.cashier, 60);
      order.arrivalDueAt = new Date(Date.now() + ARRIVAL_ASK_MS).toISOString();
      order.arrivalAskedAt = null;
      order.arrivalAnswer = null;
      order.arrivalAnsweredAt = null;
      save();
      broadcast('update', order);
      notifyOrder(order, 'أوردرك في الطريق إليك — لولو', 'أوردر #' + (order.seq || order.number) + ' طلع مع الدليفري، هيوصلك في أقرب وقت.').catch(() => {});
      broadcast('stats', stats());
      log.info('أوردر #' + order.number + ' في الطريق');
      return json(res, 200, { ok: true, order });
    }

    /* اتسلّم: الكاشير علّمه (استلام من الفرع) أو العميل أكد الوصول */
    if (action === 'delivered') {
      if (order.status !== 'ready' && order.status !== 'out_for_delivery') {
        return json(res, 409, { error: 'الأوردر مش في حالة تسمح بالتسليم', status: order.status });
      }
      order.status = 'delivered';
      order.deliveredAt = new Date().toISOString();
      order.deliveredBy = cleanText(body.cashier, 60);
      save();
      broadcast('update', order);
      broadcast('stats', stats());
      log.info('أوردر #' + order.number + ' اتسلّم');
      return json(res, 200, { ok: true, order });
    }

    if (order.status !== 'pending') return json(res, 409, { error: 'الأوردر اتقرر خلاص', status: order.status });
    order.status = action === 'accept' ? 'accepted' : 'rejected';
    order.decidedAt = new Date().toISOString();
    order.decidedBy = cleanText(body.cashier, 60);
    order.rejectReason = action === 'reject' ? cleanText(body.reason, 120) : '';
    save();
    broadcast('update', order);
    notifyOrder(order,
      action === 'accept' ? 'المطعم قبِل أوردرك — لولو' : 'الأوردر اتلغى — لولو',
      action === 'accept'
        ? 'أوردر #' + (order.seq || order.number) + ' دخل المطبخ وبيتجهّز.'
        : 'أوردر #' + (order.seq || order.number) + ' مش هنقدر ننفّذه.' + (order.rejectReason ? ' (' + order.rejectReason + ')' : '')
    ).catch(() => {});
    broadcast('stats', stats());
    return json(res, 200, { ok: true, order });
  }

  return false;
}

module.exports = { handle };
