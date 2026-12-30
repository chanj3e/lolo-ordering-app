/* ============================================================================
   lolo-dashboard/app.js
   داشبورد كاشير لولو — استقبال أوردرات الموقع، رنة مستمرة، وطباعة ريسيت حراري.
   ========================================================================== */
(function () {
  'use strict';

  var CFG = window.LOLO_CONFIG || {};
  var MENU = window.LOLO_MENU || { sections: [] };
  var LS = 'lolo.dash.v1';

  /* ----------------------------- settings -------------------------------- */
  var DEFAULTS = {
    paper: 58,          // 58 مم افتراضي (عرض الطباعة الفعلي 48 مم) | 80 مم
    autoPrint: true,
    sound: true,
    volume: 0.8,
    cashier: '',
    server: '',
    passHash: '',
    token: ''
  };
  var S = loadSettings();

  function loadSettings() {
    var o = {};
    for (var k in DEFAULTS) o[k] = DEFAULTS[k];
    try {
      var raw = JSON.parse(localStorage.getItem(LS) || 'null');
      if (raw) for (var j in raw) if (raw[j] !== undefined) o[j] = raw[j];
    } catch (e) {}
    return o;
  }
  function saveSettings() {
    try { localStorage.setItem(LS, JSON.stringify(S)); } catch (e) {}
  }

  /* ------------------------------ state ---------------------------------- */
  var ST = {
    orders: {},        // id -> order
    orderIds: [],      // ترتيب
    stats: { received: 0, accepted: 0, rejected: 0, pending: 0, sales: 0 },
    receiving: false,   // الداشبورد دي شغالة ومستعدة ترن (محلي)
    open: null,         // حالة الاستقبال على السيرفر: true=المطعم بيستقبل، false=مقفول، null=لسه مش عارف
    busyRecv: false,    // بنكلّم السيرفر لتغيير الحالة
    connected: false,
    ringingId: null,
    lastAccepted: null,
    tab: 'orders',                                  // orders | closes | customers | menu
    day: { dayKey: null, startedAt: null, clearedAt: null, seq: 0, dayStartHour: 11, dayEndHour: 4 },
    settings: { deliveryFee: 0 },
    closes: { rows: [], totals: null, counts: null, from: '', to: '' },
    cust: { list: [], accounts: 0, q: '' },
    zones: [],
    coupons: [],
    menu: { sections: {}, items: {}, updatedAt: null },  // المنيو المقفول من تاب المنيو
    menuOpen: {},                                   // أي قسم مفتوح في التاب
  };

  /* ------------------------------ utils ---------------------------------- */
  function $(id) { return document.getElementById(id); }
  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }
  function money(n) {
    if (n == null || !isFinite(n)) return '—';
    return String(Math.round(n * 100) / 100);
  }
  function pad2(n) { return n < 10 ? '0' + n : String(n); }
  var MONTHS = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];

  function clockTime(d) {
    var h = d.getHours(), m = pad2(d.getMinutes());
    var h12 = h % 12; if (h12 === 0) h12 = 12;
    return h12 + ':' + m + (h < 12 ? ' ص' : ' م');
  }
  function stamp(d) {
    return d.getDate() + ' ' + MONTHS[d.getMonth()] + ' ' + d.getFullYear() + ' · ' + clockTime(d);
  }
  function dateOnly(d) { return d.getDate() + ' ' + MONTHS[d.getMonth()] + ' ' + d.getFullYear(); }
  function shortTime(iso) {
    var d = new Date(iso);
    if (isNaN(d)) return '';
    return clockTime(d);
  }
  function minutesAgo(iso) {
    var d = new Date(iso);
    if (isNaN(d)) return '';
    var mins = Math.round((Date.now() - d.getTime()) / 60000);
    if (mins < 1) return 'دلوقتي';
    if (mins === 1) return 'من دقيقة';
    if (mins < 60) return 'من ' + mins + ' دقيقة';
    return 'من ' + Math.floor(mins / 60) + ' ساعة';
  }
  function clearToasts() {
    var ts = document.querySelectorAll('.toast');
    for (var i = 0; i < ts.length; i++) ts[i].remove();
  }
  function toast(msg, isErr) {
    var t = el('div', 'toast' + (isErr ? ' err' : ''), msg);
    document.body.appendChild(t);
    requestAnimationFrame(function () { t.classList.add('show'); });
    setTimeout(function () {
      t.classList.remove('show');
      setTimeout(function () { t.remove(); }, 250);
    }, isErr ? 5200 : 2600);
  }

  /* --------------------------- menu lookup -------------------------------- */
  /* المنيو مستخدم هنا كمرجع: لو الأوردر وصل ناقص اسم أو سعر، بنجيبه من نفس
     بيانات الموقع (window.LOLO_MENU). ولو السعر اللي في الأوردر مختلف عن المنيو
     بنعلّم على السطر ونقول للكاشير. */
  var MENU_BY_ID = {};
  var MENU_BY_NAME = {};
  (function indexMenu() {
    (MENU.sections || []).forEach(function (sec) {
      (sec.items || []).forEach(function (it) {
        MENU_BY_ID[it.id] = it;
        var k = normKey(it.nameAr);
        if (k && !MENU_BY_NAME[k]) MENU_BY_NAME[k] = it;
      });
    });
  })();
  function normKey(s) {
    return String(s || '').replace(/[\u0640\s\u00a0]+/g, '').replace(/[أإآ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه').toLowerCase();
  }
  function menuPrice(it, variantLabel) {
    if (!it || !it.variants) return null;
    var v = null;
    if (variantLabel) {
      var want = normKey(variantLabel);
      for (var i = 0; i < it.variants.length; i++) if (normKey(it.variants[i].label) === want) { v = it.variants[i]; break; }
    }
    if (!v) v = it.variants[0];
    return v && v.price != null ? v.price : null;
  }

  /* ------------------------- order normalization -------------------------- */
  /* بيقبل شكل الأوردر اللي الموقع بيبعته (lines / items) وأي أسماء قريبة. */
  function normOrder(o) {
    var lines = (o.lines || o.items || []).map(normLine);
    var subtotal = (o.itemsTotal != null) ? Number(o.itemsTotal)
      : (o.subtotal != null) ? Number(o.subtotal)
      : lines.reduce(function (s, l) { return s + (l.lineTotal || 0); }, 0);
    var delivery = Number(o.delivery != null ? o.delivery : o.deliveryFee) || 0;
    var total = subtotal + delivery;
    var cust = o.customer || {};
    return {
      id: o.id || ('tmp-' + Math.random().toString(36).slice(2)),
      seq: o.seq != null ? o.seq : (o.number != null ? o.number : null),
      number: o.number != null ? o.number : (o.seq != null ? o.seq : null),
      dayKey: o.dayKey || '',
      createdAt: o.createdAt || new Date().toISOString(),
      source: o.source || 'site',
      trial: !!o.trial || o.source === 'demo',
      orderType: o.orderType || o.type || 'app',
      customer: {
        name: cust.name || o.name || '',
        phone: cust.phone || o.phone || '',
        address: cust.address || cust.addr || o.address || '',
        notes: cust.notes || o.notes || ''
      },
      lines: lines,
      itemsTotal: isFinite(subtotal) ? subtotal : 0,
      itemsBeforeDiscount: (o.itemsBeforeDiscount != null)
        ? Number(o.itemsBeforeDiscount)
        : (isFinite(subtotal) ? subtotal + (Number(o.discount) || 0) : 0),
      discount: Number(o.discount) || 0,
      delivery: delivery,
      subtotal: isFinite(subtotal) ? subtotal : 0,
      total: isFinite(total) ? total : 0,
      payment: o.payment || '',
      paymentMethod: o.paymentMethod || '',
      paymentSet: o.paymentSet != null ? !!o.paymentSet : !!(o.payment && String(o.payment).trim()),
      paymentProof: o.paymentProof || null,
      paid: !!o.paid,
      paidAt: o.paidAt || null,
      paidBy: o.paidBy || '',
      paidSource: o.paidSource || '',
      status: o.status || 'pending',
      decidedAt: o.decidedAt || null,
      readyAt: o.readyAt || null,
      outAt: o.outAt || null,
      deliveredAt: o.deliveredAt || null,
      arrivalDueAt: o.arrivalDueAt || null,
      arrivalAskedAt: o.arrivalAskedAt || null,
      arrivalAnswer: o.arrivalAnswer || null,
      rejectReason: o.rejectReason || ''
    };
  }

  var PAY_AR = { cash: 'الدفع عند الاستلام', instapay: 'انستا باي', vodafone: 'فودافون كاش' };
  function payText(o) {
    if (o.payment) return o.payment;
    if (o.paymentMethod && PAY_AR[o.paymentMethod]) return PAY_AR[o.paymentMethod];
    return 'لسه ما اختارش';
  }
  function payKnown(o) { return !!(o.payment || (o.paymentMethod && PAY_AR[o.paymentMethod]) || o.paymentSet); }
  /* تحويل (انستا باي / فودافون كاش): الفلوس مش متأكدة غير لما الكاشير يأكد بنفسه */
  function isTransfer(o) { return o.paymentMethod === 'instapay' || o.paymentMethod === 'vodafone'; }
  function readyBlocked(o) { return isTransfer(o) && !o.paid; }
  function payStateText(o) {
    if (o.paid) return 'مدفوع';
    if (isTransfer(o)) return 'مستني تأكيد الدفع';
    return 'مستني الدفع';
  }
  /* صورة التحويل محمية: بتيجي بمفتاح الأوردر (أو بتوكن الداشبورد لو كان الطلب بـ header) */
  function proofUrl(o) {
    var p = o.paymentProof || {};
    var q = [];
    if (p.at) q.push('v=' + String(Date.parse(p.at) || ''));
    if (p.key) q.push('key=' + encodeURIComponent(p.key));
    return (apiBase() || '') + '/api/proof/' + encodeURIComponent(o.id) + (q.length ? '?' + q.join('&') : '');
  }
  function proofDownloadUrl(o) {
    return proofUrl(o) + (proofUrl(o).indexOf('?') >= 0 ? '&' : '?') + 'download=1';
  }

  /* نوع الكومبو على السطر: '' = كومبو عادي، 'drink' = معاه مشروب، 'fries' = معاه بطاطس.
     السيرفر بيوحّده، وبنوحّده هنا كمان عشان أي أوردر قديم محفوظ بالشكل القديم
     ('offerDrink'/'offerFries') يطلع بالعنوان الصح. */
  function comboKindOf(v) {
    var k = String(v == null ? '' : v).trim().toLowerCase().replace(/[\s_-]+/g, '');
    if (k === 'drink' || k === 'offerdrink') return 'drink';
    if (k === 'fries' || k === 'offerfries') return 'fries';
    return '';
  }

  function normLine(l) {
    var qty = Math.max(1, Number(l.qty) || 1);
    var item = l.itemId ? MENU_BY_ID[l.itemId] : MENU_BY_NAME[normKey(l.name || l.nameAr)];
    var name = l.name || l.nameAr || (item ? item.nameAr : 'صنف');
    var variant = l.variant || l.size || l.meatLabel || '';
    var combo = (l.combo || []).map(function (c) {
      return { name: c.nameAr || c.name || '', qty: Math.max(1, Number(c.qty) || 1), price: c.price == null ? null : Number(c.price) };
    }).filter(function (c) { return c.name; });
    var extras = (l.extras || []).map(function (e) {
      return typeof e === 'string' ? { name: e, price: null } : { name: e.nameAr || e.name || '', price: e.price == null ? null : Number(e.price) };
    }).filter(function (e) { return e.name; });
    var unit = l.price != null ? Number(l.price) : (l.unitPrice != null ? Number(l.unitPrice) : null);
    var ref = menuPrice(item, variant);
    var warn = '';
    if (unit == null && ref != null) { unit = ref; warn = 'السعر من المنيو'; }
    if (unit != null && ref != null && !combo.length && !extras.length && !l.meal && Math.abs(unit - ref) > 0.5) {
      warn = 'السعر في الأوردر ' + unit + ' والمنيو ' + ref;
    }
    return {
      name: name,
      variant: variant,
      opt: l.opt || l.choice || '',
      extras: extras,
      combo: combo,
      comboKind: comboKindOf(l.comboKind),
      meal: !!l.meal,
      notes: l.notes || l.note || '',
      qty: qty,
      price: unit,
      lineTotal: l.lineTotal != null ? Number(l.lineTotal) : (unit != null ? unit * qty : null),
      warn: warn
    };
  }

  /* ------------------------------ API ------------------------------------ */
  function apiBase() {
    var s = String(S.server || '').trim();
    if (!s) return '';
    return s.replace(/\/+$/, '');
  }
  function api(path, opts) {
    var url = apiBase() + path;
    var o = opts || {};
    o.headers = o.headers || {};
    if (o.body) o.headers['Content-Type'] = 'application/json';
    if (S.token) o.headers['X-Lolo-Token'] = S.token;
    return fetch(url, o).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) {
        if (!r.ok) {
          var err = new Error(j.error || ('HTTP ' + r.status));
          err.code = j.code || '';
          err.status = r.status;
          throw err;
        }
        return j;
      });
    });
  }

  var es = null;
  function connect() {
    if (es) { try { es.close(); } catch (e) {} es = null; }
    var url = (apiBase() || location.origin) + '/api/stream' + (S.token ? '?token=' + encodeURIComponent(S.token) : '');
    setConn(false, 'بوصّل بالسيرفر…');
    try {
      es = new EventSource(url);
    } catch (e) {
      setConn(false, 'السيرفر مش متاح');
      return;
    }
    es.addEventListener('hello', function (ev) {
      var d = JSON.parse(ev.data);
      setConn(true, 'متصل بالسيرفر');
      mergeOrders(d.orders || []);
      if (d.stats) ST.stats = d.stats;
      if (typeof d.receiving === 'boolean') applyRecvState(d.receiving, true);
      if (d.menuState) applyMenuStateFromServer(d.menuState);
      if (d.day) ST.day = d.day;
      if (d.settings) applySettings(d.settings);
      render();
      maybeRing();
    });
    es.addEventListener('menu', function (ev) {
      var d = JSON.parse(ev.data);
      if (d) applyMenuStateFromServer(d);
    });
    es.addEventListener('day', function (ev) {
      var d = JSON.parse(ev.data);
      if (d) applyDay(d);
    });
    es.addEventListener('settings', function (ev) {
      var d = JSON.parse(ev.data);
      if (d) applySettings(d);
    });
    es.addEventListener('recv', function (ev) {
      var d = JSON.parse(ev.data);
      if (d && typeof d.receiving === 'boolean') applyRecvState(d.receiving);
    });
    es.addEventListener('order', function (ev) {
      var raw = JSON.parse(ev.data);
      var o = normOrder(raw);
      ST.orders[o.id] = o;
      if (ST.orderIds.indexOf(o.id) < 0) ST.orderIds.push(o.id);
      if (ST.receiving) flashTitle(o);
      render();
      maybeRing();
    });
    es.addEventListener('update', function (ev) {
      var raw = JSON.parse(ev.data);
      var o = normOrder(raw);
      ST.orders[o.id] = o;
      render();
      maybeRing();
    });
    es.addEventListener('stats', function (ev) {
      ST.stats = JSON.parse(ev.data);
      renderStats();
    });
    es.onerror = function () {
      setConn(false, 'الاتصال بالسيرفر وقع — بحاول تاني');
    };
  }

  function mergeOrders(list) {
    list.forEach(function (raw) {
      var o = normOrder(raw);
      ST.orders[o.id] = o;
      if (ST.orderIds.indexOf(o.id) < 0) ST.orderIds.push(o.id);
    });
    ST.orderIds.sort(function (a, b) {
      var A = ST.orders[a], B = ST.orders[b];
      return new Date(A.createdAt) - new Date(B.createdAt);
    });
  }

  function setConn(ok, text) {
    ST.connected = ok;
    var p = $('pillConn');
    p.className = 'pill ' + (ok ? 'on' : 'warn');
    $('pillConnTx').textContent = text;
  }

  /* ------------------------------- ring ---------------------------------- */
  var actx = null, ringTimer = null, ringTick = 0;

  function initAudio() {
    if (actx) return actx;
    var AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    actx = new AC();
    return actx;
  }
  function unlockAudio() {
    var a = initAudio();
    if (!a) return;
    if (a.state === 'suspended') a.resume();
    // نغمة قصيرة صامتة عشان كروم يفتح الصوت بعد لمسة المستخدم
    try {
      var b = a.createBuffer(1, 1, 22050);
      var src = a.createBufferSource();
      src.buffer = b; src.connect(a.destination); src.start(0);
    } catch (e) {}
  }
  function tone(freq, start, dur, gain, type) {
    var a = actx;
    if (!a) return;
    var o = a.createOscillator();
    var g = a.createGain();
    o.type = type || 'triangle';
    o.frequency.setValueAtTime(freq, start);
    g.gain.setValueAtTime(0.0001, start);
    g.gain.exponentialRampToValueAtTime(Math.max(0.0002, gain), start + 0.012);
    g.gain.exponentialRampToValueAtTime(0.0001, start + dur);
    o.connect(g); g.connect(a.destination);
    o.start(start); o.stop(start + dur + 0.02);
  }
  /* رنة جرس: ٣ نقرات + نغمة أعلى، بتتكرر لحد ما الكاشير يقرر */
  function ringCycle() {
    if (!actx || !S.sound) return;
    if (actx.state === 'suspended') actx.resume();
    var v = Math.max(0, Math.min(1, Number(S.volume))) * 0.55;
    var t = actx.currentTime + 0.02;
    ringTick++;
    var base = (ringTick % 4 === 0) ? 1174.66 : 1046.5; // تنويع خفيف عشان ما يبقاش مزعج
    tone(base, t, 0.13, v, 'triangle');
    tone(base * 1.5, t, 0.13, v * 0.55, 'sine');
    tone(base, t + 0.19, 0.13, v, 'triangle');
    tone(base * 1.5, t + 0.19, 0.13, v * 0.55, 'sine');
    tone(base, t + 0.38, 0.17, v, 'triangle');
    tone(base * 1.5, t + 0.38, 0.17, v * 0.55, 'sine');
  }
  function startRing() {
    if (ringTimer) return;
    if (!S.sound) return;
    unlockAudio();
    ringCycle();
    ringTimer = setInterval(ringCycle, 1500);
  }
  function stopRing() {
    if (ringTimer) { clearInterval(ringTimer); ringTimer = null; }
  }

  var titleTimer = null, titleOrig = document.title;
  function flashTitle(order) {
    if (titleTimer) return;
    var on = false;
    titleTimer = setInterval(function () {
      on = !on;
      document.title = on ? '● أوردر جديد #' + (order.number || '') : titleOrig;
    }, 700);
  }
  function stopFlashTitle() {
    if (titleTimer) { clearInterval(titleTimer); titleTimer = null; }
    document.title = titleOrig;
  }

  /* --------------------------- ring scheduling ---------------------------- */
  function pendingOrders() {
    return ST.orderIds.map(function (id) { return ST.orders[id]; })
      .filter(function (o) { return o && o.status === 'pending'; })
      .sort(function (a, b) { return new Date(a.createdAt) - new Date(b.createdAt); });
  }

  function maybeRing() {
    var p = pendingOrders();
    if (!ST.receiving || !p.length) {
      ST.ringingId = null;
      stopRing();
      stopFlashTitle();
      renderRing();
      return;
    }
    if (!ST.ringingId || !ST.orders[ST.ringingId] || ST.orders[ST.ringingId].status !== 'pending') {
      ST.ringingId = p[0].id;
    }
    startRing();
    flashTitle(ST.orders[ST.ringingId]);
    // الإعدادات ما تسترش على أوردر بيرن
    var dr = $('drawer');
    if (dr && dr.classList.contains('open')) dr.classList.remove('open');
    renderRing();
  }


  /* ============================== rendering =============================== */
  var TYPE_AR = { app: 'من التطبيق', delivery: 'من التطبيق', site: 'من الموقع', pickup: 'استلام من الفرع', takeaway: 'تيك أواي', hall: 'صالة' };

  function render() { renderStats(); renderLists(); renderRing(); }

  /* ---------------------- يوم العمل: الظاهر والمخفي ---------------------- */
  /* الأوردر بيظهر في شاشة النهاردة لو: نفس يوم العمل (١١ ص – ٤ ص) وبعد آخر تصفية.
     اللي قبل التصفية مش بيتمسح — بيتشاف من تاب التقفيلات. */
  function bizDayKey(d) {
    var x = d ? new Date(d) : new Date();
    if (isNaN(x.getTime())) return '';
    var y = new Date(x.getTime());
    var endH = Number(ST.day.dayEndHour);
    if (isNaN(endH)) endH = 4;
    if (y.getHours() < endH) y.setDate(y.getDate() - 1);
    return y.getFullYear() + '-' + pad2(y.getMonth() + 1) + '-' + pad2(y.getDate());
  }

  function isVisibleNow(o) {
    if (!o) return false;
    if (bizDayKey(o.createdAt) !== (ST.day.dayKey || bizDayKey())) return false;
    if (!ST.day.clearedAt) return true;
    if (new Date(o.createdAt).getTime() > Date.parse(ST.day.clearedAt)) return true;
    /* اللي لسه شغال مبيختفيش بالتصفية — زي السيرفر بالظبط */
    return ST_LIVE.indexOf(o.status) >= 0;
  }

  function visibleOrders() {
    return ST.orderIds.map(function (id) { return ST.orders[id]; }).filter(isVisibleNow);
  }

  function applyDay(d) {
    if (!d) return;
    ST.day = {
      dayKey: d.dayKey || ST.day.dayKey,
      startedAt: d.startedAt || null,
      clearedAt: d.clearedAt || null,
      seq: d.seq || 0,
      dayStartHour: d.dayStartHour != null ? d.dayStartHour : 11,
      dayEndHour: d.dayEndHour != null ? d.dayEndHour : 4
    };
    render();
  }

  function applySettings(st) {
    if (!st) return;
    ST.settings = { deliveryFee: Number(st.deliveryFee) || 0 };
    if ($('inpDelivery')) $('inpDelivery').value = ST.settings.deliveryFee || '';
  }

  function renderStats() {
    var vis = visibleOrders();
    var real = vis.filter(function (o) { return !o.trial; });
    var p = vis.filter(function (o) { return o.status === 'pending'; });
    var prep = 0, ready = 0, rej = 0, items = 0, deliv = 0, total = 0, recv = 0;
    real.forEach(function (o) {
      recv++;
      if (ST_COUNTED.indexOf(o.status) >= 0) {
        if (o.status === 'accepted') prep++;
        if (o.status === 'ready' || o.status === 'out_for_delivery') ready++;
        items += o.itemsTotal || 0;
        deliv += o.delivery || 0;
        total += o.total || 0;
      }
      if (o.status === 'rejected') rej++;
    });
    $('stOrders').textContent = recv;
    $('stSales').textContent = money(items);
    $('stPending').textContent = p.length;
    $('sdRecv').textContent = recv;
    if ($('sdPrep')) $('sdPrep').textContent = prep;
    if ($('sdReady')) $('sdReady').textContent = ready;
    $('sdRej').textContent = rej;
    $('sdSales').innerHTML = moneyHtml(items);
    $('cntPending').textContent = p.length;

    if ($('tRecv')) {
      $('tRecv').textContent = recv;
      $('tAcc').textContent = prep + ready;
      $('tRej').textContent = rej;
      $('tPend').textContent = p.length;
      $('tItems').textContent = money(items) + ' ج.م';
      $('tDeliv').textContent = money(deliv) + ' ج.م';
      $('tTotal').textContent = money(total) + ' ج.م';
      var lbl = 'يوم ' + dateOnly(new Date(ST.day.dayKey ? ST.day.dayKey + 'T12:00:00' : Date.now()));
      if (ST.day.startedAt) lbl += ' · بداية الخدمة ' + shortTime(ST.day.startedAt);
      if (ST.day.clearedAt) lbl += ' · اتصفّت ' + shortTime(ST.day.clearedAt);
      $('tDayLabel').textContent = lbl;
      var note = 'العدّاد الحالي: ' + (ST.day.seq || 0) + ' أوردر';
      if (ST.day.clearedAt) note += ' · الأوردرات اللي قبل التصفية موجودة في التقفيلات';
      if (ST.settings.deliveryFee) note += ' · الدليفري ' + money(ST.settings.deliveryFee) + ' ج.م للأوردر';
      else note += ' · الدليفري مش متحدد (الإعدادات)';
      $('tNote').textContent = note;
    }
  }

  function orderTypeAr(o) { return TYPE_AR[o.orderType] || 'أوردر'; }

  /* استلام من الفرع / تيك أواي / صالة: مفيش دليفري ومفيش «في الطريق» */
  var PICKUP_TYPES = ['pickup', 'takeaway', 'hall'];
  function isPickupOrder(o) {
    return PICKUP_TYPES.indexOf(String((o && o.orderType) || '').toLowerCase()) >= 0;
  }
  var ST_LIVE = ['pending', 'accepted', 'ready', 'out_for_delivery'];
  var ST_COUNTED = ['accepted', 'ready', 'out_for_delivery', 'delivered'];

  function renderLists() {
    var all = visibleOrders();
    var byTime = function (a, b) { return new Date(a.createdAt) - new Date(b.createdAt); };

    var pend = all.filter(function (o) { return o.status === 'pending'; }).sort(byTime);
    var prep = all.filter(function (o) { return o.status === 'accepted'; })
      .sort(function (a, b) { return new Date(a.decidedAt || a.createdAt) - new Date(b.decidedAt || b.createdAt); });
    var done = all.filter(function (o) { return o.status === 'ready' || o.status === 'out_for_delivery' || o.status === 'delivered' || o.status === 'rejected'; })
      .sort(function (a, b) { return new Date(b.deliveredAt || b.outAt || b.readyAt || b.decidedAt || b.createdAt) - new Date(a.deliveredAt || a.outAt || a.readyAt || a.decidedAt || a.createdAt); });

    fillList('listPending', pend, 'pending',
      ST.receiving ? 'مفيش أوردر مستني قرار دلوقتي. أول أوردر يجي هيرنّ هنا.' : 'الاستقبال مقفول — اضغط "ابدأ استقبال الأوردرات".');
    fillList('listPrep', prep, 'prep', 'مفيش أوردر في التحضير.');
    fillList('listDone', done, 'done', 'لسه مفيش أوردر خلص ولا اتقبل النهاردة.');

    if ($('cntPending')) $('cntPending').textContent = pend.length;
    if ($('cntPrep')) $('cntPrep').textContent = prep.length;
    if ($('cntDone')) $('cntDone').textContent = done.length;
  }

  function fillList(id, orders, mode, emptyText) {
    var box = $(id);
    if (!box) return;
    box.innerHTML = '';
    if (!orders.length) { box.appendChild(el('div', 'empty', emptyText)); return; }
    orders.slice(0, 40).forEach(function (o) { box.appendChild(orderCard(o, mode)); });
  }

  function orderCard(o, mode) {
    var c = el('div', 'card' + (mode === 'pending' ? ' new' : '') + (mode === 'prep' ? ' is-prep' : '') + (o.paid ? ' is-paid' : ''));
    var no = el('div', 'no');
    no.appendChild(el('b', 'num', '#' + (o.number || '—')));
    no.appendChild(el('span', null, shortTime(o.createdAt)));
    c.appendChild(no);

    var who = el('div', 'who');
    who.appendChild(el('b', null, (o.customer.name || 'بدون اسم') + (o.customer.phone ? ' · ' + o.customer.phone : '')));
    var bits = [orderTypeAr(o), o.lines.length + ' صنف', shortTime(o.createdAt)];
    if (!o.customer.address) bits.push('⚠ مفيش عنوان');
    who.appendChild(el('span', null, bits.filter(Boolean).join(' · ')));
    c.appendChild(who);

    if (o.trial) c.appendChild(el('span', 'chip demo', 'تجريبي'));
    if (o.status === 'pending') c.appendChild(el('span', 'chip pending', 'مستني قرار'));
    if (o.status === 'accepted') c.appendChild(el('span', 'chip accepted', 'قيد التحضير'));
    if (o.status === 'ready') c.appendChild(el('span', 'chip ready', 'جاهز'));
    if (o.status === 'out_for_delivery') c.appendChild(el('span', 'chip out', 'في الطريق للعميل'));
    if (o.status === 'delivered') c.appendChild(el('span', 'chip done', 'اتسلّم'));
    if (o.arrivalAnswer === 'yes') c.appendChild(el('span', 'chip arrived', 'العميل: وصل ✓'));
    if (o.arrivalAnswer === 'no') c.appendChild(el('span', 'chip notarrived', 'العميل: لسه مجاش ⚠'));
    if (o.status === 'rejected') c.appendChild(el('span', 'chip rejected', 'اترفض'));

    /* الدفع: الطريقة اللي العميل اختارها + حالة الفلوس (مش حالة الصورة) */
    c.appendChild(el('span', 'chip pay ' + (payKnown(o) ? (o.paymentMethod || 'cash') : 'unset'), payText(o)));
    if (o.paid) c.appendChild(el('span', 'chip paid', 'مدفوع ✓'));
    else if (isTransfer(o)) c.appendChild(el('span', 'chip waitpay', 'مستني تأكيد الدفع'));
    else c.appendChild(el('span', 'chip unpaid', 'مستني الدفع'));
    if (isTransfer(o)) {
      c.appendChild(el('span', 'chip proofstate ' + (o.paymentProof ? 'ok' : 'none'),
        o.paymentProof ? 'صورة العميل ✓' : 'مفيش صورة'));
    }
    if (o.paymentProof) c.appendChild(proofCell(o));

    var amt = el('div', 'amt');
    amt.innerHTML = '<span class="num">' + money(o.total) + '</span> <small>ج.م</small>';
    c.appendChild(amt);

    if (!o.paid && o.status !== 'rejected') {
      var mark = el('button', 'pay-mark' + (isTransfer(o) ? ' confirm' : ''),
        isTransfer(o) ? 'أكد استلام المبلغ' : 'تم الدفع');
      mark.title = isTransfer(o)
        ? 'راجع حسابك/المحفظة، ولما تلاقي المبلغ وصل اضغط هنا — قبل كده مش هينفع تحوّل الأوردر جاهز'
        : 'علّم الأوردر مدفوع (كاش استلمته بيدك)';
      mark.addEventListener('click', function (e) { e.stopPropagation(); markPaid(o); });
      c.appendChild(mark);
    }

    if (mode === 'pending') {
      c.addEventListener('click', function () {
        ST.ringingId = o.id;
        startRing();
        renderRing();
      });
    } else if (mode === 'prep') {
      var blocked = readyBlocked(o);
      var ready = el('button', 'btn ready-btn' + (blocked ? ' is-locked' : ''), blocked ? 'جاهز — بعد تأكيد الدفع' : 'جاهز ✓');
      if (blocked) ready.title = 'لازم تأكد استلام المبلغ الأول';
      ready.addEventListener('click', function (e) {
        e.stopPropagation();
        if (blocked) {
          toast('أكد استلام المبلغ الأول — أوردر ' + (o.payment || '') + ' مش متأكد', true);
          return;
        }
        markReady(o);
      });
      c.appendChild(ready);
      c.addEventListener('click', function () { printReceipt(o); });
    } else if (o.status === 'ready' && !isPickupOrder(o)) {
      /* دليفري: الخطوة اللي بعد «جاهز» = طلع مع الدليفري */
      var outBtn = el('button', 'btn out-btn', 'في الطريق للعميل');
      outBtn.addEventListener('click', function (e) { e.stopPropagation(); markOut(o); });
      c.appendChild(outBtn);
      var pr = el('button', 'btn', 'طباعة');
      pr.style.width = 'auto';
      pr.style.padding = '8px 14px';
      pr.addEventListener('click', function (e) { e.stopPropagation(); printReceipt(o); });
      c.appendChild(pr);
      c.addEventListener('click', function () { printReceipt(o); });
    } else if (o.status === 'ready' && isPickupOrder(o)) {
      var picked = el('button', 'btn out-btn', 'تم الاستلام');
      picked.addEventListener('click', function (e) { e.stopPropagation(); markDelivered(o); });
      c.appendChild(picked);
      c.addEventListener('click', function () { printReceipt(o); });
    } else if (o.status === 'out_for_delivery') {
      var dlv = el('button', 'btn out-btn', 'تم التسليم');
      dlv.addEventListener('click', function (e) { e.stopPropagation(); markDelivered(o); });
      c.appendChild(dlv);
      var pr2 = el('button', 'btn', 'طباعة');
      pr2.style.width = 'auto';
      pr2.style.padding = '8px 14px';
      pr2.addEventListener('click', function (e) { e.stopPropagation(); printReceipt(o); });
      c.appendChild(pr2);
      c.addEventListener('click', function () { printReceipt(o); });
    } else {
      var b = el('button', 'btn', 'طباعة');
      b.style.width = 'auto';
      b.style.padding = '8px 14px';
      b.addEventListener('click', function (e) { e.stopPropagation(); printReceipt(o); });
      c.appendChild(b);
      c.addEventListener('click', function () { printReceipt(o); });
    }
    return c;
  }

  /* ------------------------------ الدفع ---------------------------------- */
  function proofCell(o) {
    var box = el('div', 'proof-cell');
    var thumb = document.createElement('img');
    thumb.className = 'proof-thumb';
    thumb.src = proofUrl(o);
    thumb.alt = 'صورة التحويل';
    thumb.title = 'افتح صورة التحويل';
    thumb.addEventListener('click', function (e) { e.stopPropagation(); openProof(o); });
    box.appendChild(thumb);
    var dl = document.createElement('a');
    dl.className = 'proof-dl';
    dl.href = proofDownloadUrl(o);
    dl.setAttribute('download', (o.paymentProof && o.paymentProof.name) || 'proof.jpg');
    dl.title = 'تنزيل صورة التحويل';
    dl.innerHTML = '&#8681;';
    dl.addEventListener('click', function (e) { e.stopPropagation(); });
    box.appendChild(dl);
    return box;
  }

  function openProof(o) {
    var root = $('modalRoot');
    root.innerHTML = '';
    var wrap = el('div', 'modal');
    var card = el('div', 'modal-card proof-card');
    card.appendChild(el('h3', null, 'صورة التحويل — أوردر #' + (o.number || '')));
    card.appendChild(el('p', null, 'دي صورة رفعها العميل. مش تأكيد إن الفلوس وصلت — راجع حسابك أو محفظتك، وبعدين اضغط «أكد استلام المبلغ» على الكارت.'));
    var im = document.createElement('img');
    im.className = 'proof-full';
    im.src = proofUrl(o);
    im.alt = 'صورة التحويل';
    card.appendChild(im);
    var acts = el('div', 'proof-acts');
    var dl = document.createElement('a');
    dl.className = 'btn primary';
    dl.href = proofDownloadUrl(o);
    dl.setAttribute('download', (o.paymentProof && o.paymentProof.name) || 'proof.jpg');
    dl.textContent = 'تنزيل الصورة';
    acts.appendChild(dl);
    var close = el('button', 'btn', 'قفل');
    close.addEventListener('click', function () { root.innerHTML = ''; });
    acts.appendChild(close);
    card.appendChild(acts);
    wrap.appendChild(card);
    wrap.addEventListener('click', function (e) { if (e.target === wrap) root.innerHTML = ''; });
    root.appendChild(wrap);
  }

  function markPaid(o) {
    if (!o) return;
    api('/api/orders/' + encodeURIComponent(o.id) + '/paid', {
      method: 'POST',
      body: JSON.stringify({ paid: true, cashier: S.cashier || '' })
    }).then(function (j) {
      var upd = j && j.order ? normOrder(j.order) : null;
      o.paid = true;
      o.paidAt = (upd && upd.paidAt) || new Date().toISOString();
      o.paidBy = (upd && upd.paidBy) || S.cashier || '';
      o.paidSource = 'manual';
      render();
      toast(isTransfer(o) ? 'اتأكد استلام المبلغ — أوردر #' + (o.number || '') : 'اتسجل مدفوع — أوردر #' + (o.number || ''));
    }).catch(function (e) { toast('مش قادر أسجل الدفع: ' + e.message, true); });
  }

  /* ---------------------------- ring overlay ------------------------------ */
  function renderRing() {
    var root = $('ringRoot');
    var o = ST.ringingId ? ST.orders[ST.ringingId] : null;
    if (!o || o.status !== 'pending' || !ST.receiving) { root.innerHTML = ''; return; }
    root.innerHTML = '';
    root.appendChild(ringOverlay(o));
  }

  function ringOverlay(o) {
    var wrap = el('div', 'ring');
    var card = el('div', 'ring-card');

    var top = el('div', 'ring-top');
    var bell = el('div', 'bell');
    bell.innerHTML = '<svg viewBox="0 0 24 24" width="1em" height="1em" fill="currentColor" aria-hidden="true"><path d="M12 1.8a2.2 2.2 0 0 0-2.2 2.2v.7A6.2 6.2 0 0 0 5.8 10.6v3.6L3.9 17.3v1.2h16.2v-1.2l-1.9-3.1v-3.6a6.2 6.2 0 0 0-4-5.9V4A2.2 2.2 0 0 0 12 1.8Zm0 20.4a3.2 3.2 0 0 0 3.2-3.2H8.8A3.2 3.2 0 0 0 12 22.2Z"/></svg>';
    top.appendChild(bell);
    var tw = el('div');
    tw.appendChild(el('h2', null, 'أوردر جديد #' + (o.number || '—') + (o.trial ? ' · تجريبي' : '')));
    tw.appendChild(el('div', 'meta', orderTypeAr(o) + ' · ' + shortTime(o.createdAt) + ' · ' + minutesAgo(o.createdAt)));
    top.appendChild(tw);
    card.appendChild(top);

    var body = el('div', 'ring-body');

    var cust = el('div', 'cust');
    cust.appendChild(kvDiv('الاسم', o.customer.name || '—'));
    cust.appendChild(kvDiv('الموبايل', o.customer.phone || '—', true));
    cust.appendChild(kvDiv('الدفع', payText(o) + ' · ' + payStateText(o) + (o.paid ? ' ✓' : '')));
    if (o.customer.address) cust.appendChild(kvDiv('العنوان', o.customer.address, false, true));
    else cust.appendChild(kvDiv('العنوان', '⚠ مفيش عنوان في الأوردر', false, true));
    if (o.customer.notes) cust.appendChild(kvDiv('ملاحظات العميل', o.customer.notes, false, true));
    if (o.paymentProof) {
      var pr = el('div', 'ring-proof');
      var pim = document.createElement('img');
      pim.className = 'proof-thumb big';
      pim.src = proofUrl(o);
      pim.alt = 'صورة التحويل';
      pim.title = 'افتح صورة التحويل';
      pim.addEventListener('click', function (e) { e.stopPropagation(); openProof(o); });
      pr.appendChild(pim);
      pr.appendChild(el('span', null, 'صورة التحويل (رفعها العميل — مش تأكيد دفع)'));
      var pdl = document.createElement('a');
      pdl.className = 'proof-dl wide';
      pdl.href = proofDownloadUrl(o);
      pdl.setAttribute('download', (o.paymentProof && o.paymentProof.name) || 'proof.jpg');
      pdl.textContent = 'تنزيل';
      pdl.addEventListener('click', function (e) { e.stopPropagation(); });
      pr.appendChild(pdl);
      cust.appendChild(pr);
    }
    body.appendChild(cust);

    var lines = el('div', 'lines');
    o.lines.forEach(function (l) {
      var row = el('div', 'line');
      row.appendChild(el('div', 'q', l.qty + '×'));
      var nm = el('div', 'nm');
      var vShow = variantShown(l.name, l.variant);
      nm.appendChild(el('b', null, l.name + (vShow ? ' — ' + vShow : '') + (l.opt ? ' · ' + l.opt : '')));
      var subs = [];
      if (l.extras.length) subs.push('إضافات: ' + l.extras.map(function (x) { return x.name; }).join(' · '));
      if (l.meal) subs.push('وجبة');
      if (subs.length) nm.appendChild(el('div', 'sub', subs.join('  ·  ')));
      comboKids(l).forEach(function (k) {
        var kid = el('div', 'kid');
        kid.appendChild(el('span', 'kq', k.qty + ' ×'));
        kid.appendChild(el('span', 'kn', k.name));
        nm.appendChild(kid);
      });
      if (l.notes) nm.appendChild(el('div', 'note', 'ملاحظة: ' + l.notes));
      if (l.warn) nm.appendChild(el('div', 'note', '⚠ ' + l.warn));
      row.appendChild(nm);
      row.appendChild(el('div', 'pr num', money(l.lineTotal != null ? l.lineTotal : (l.price || 0) * l.qty)));
      lines.appendChild(row);
    });
    body.appendChild(lines);

    var sums = el('div', 'sums ring-sums');
    sums.appendChild(sumRow('عدد الأصناف', String(o.lines.reduce(function (s, l) { return s + l.qty; }, 0))));
    var tot = el('div', 'row total');
    tot.appendChild(el('span', null, 'الإجمالي'));
    var totB = el('b');
    totB.innerHTML = moneyHtml(o.total);
    tot.appendChild(totB);
    sums.appendChild(tot);

    card.appendChild(body);
    card.appendChild(sums);

    var acts = el('div', 'ring-actions');
    var acc = el('button', 'big accept', '✓ قبول' + (S.autoPrint ? ' وطبع' : ''));
    acc.addEventListener('click', function () { decide(o, 'accept'); });
    var rej = el('button', 'big reject', '✕ رفض');
    rej.addEventListener('click', function () { askReject(o); });
    acts.appendChild(acc);
    acts.appendChild(rej);
    card.appendChild(acts);

    var hint = el('div', 'hint', 'الرنة مستمرة لحد ما تقرر · Enter = قبول · Esc = رفض');
    var hw = el('div');
    hw.style.padding = '0 20px 14px';
    hw.appendChild(hint);
    card.appendChild(hw);

    wrap.appendChild(card);
    return wrap;
  }

  function kvDiv(label, value, ltr, full) {
    var d = el('div', full ? 'full' : '');
    d.appendChild(el('span', null, label));
    var b = el('b', ltr ? 'num' : null, value);
    d.appendChild(b);
    return d;
  }
  function moneyHtml(n) { return '<span class="num">' + money(n) + '</span> ج.م'; }
  function sumRow(label, html) {
    var r = el('div', 'row');
    r.appendChild(el('span', null, label));
    var b = el('b');
    b.innerHTML = html;
    r.appendChild(b);
    return r;
  }

  /* ------------------------------ decisions ------------------------------- */
  var REJECT_REASONS = ['خلص من المطعم', 'العميل مش بيرد', 'الأوردر مكرر', 'العميل طلب إلغاء', 'مشكلة في الطلب'];

  function askReject(o) {
    var root = $('modalRoot');
    root.innerHTML = '';
    var wrap = el('div', 'modal');
    var card = el('div', 'modal-card');
    card.appendChild(el('h3', null, 'رفض أوردر #' + (o.number || '')));
    card.appendChild(el('p', null, 'اختار السبب — بيتسجل مع الأوردر للمراجعة.'));
    var box = el('div', 'reasons');
    REJECT_REASONS.forEach(function (r) {
      var b = el('button', 'reason', r);
      b.addEventListener('click', function () { root.innerHTML = ''; decide(o, 'reject', r); });
      box.appendChild(b);
    });
    card.appendChild(box);
    var cancel = el('button', 'btn', 'رجوع');
    cancel.addEventListener('click', function () { root.innerHTML = ''; });
    card.appendChild(cancel);
    wrap.appendChild(card);
    root.appendChild(wrap);
  }

  function decide(o, action, reason) {
    var btns = document.querySelectorAll('.ring-actions .big');
    for (var i = 0; i < btns.length; i++) btns[i].disabled = true;
    api('/api/orders/' + encodeURIComponent(o.id) + '/' + action, {
      method: 'POST',
      body: JSON.stringify({ cashier: S.cashier || '', reason: reason || '' })
    }).then(function () {
      o.status = action === 'accept' ? 'accepted' : 'rejected';
      o.decidedAt = new Date().toISOString();
      o.rejectReason = reason || '';
      ST.ringingId = null;
      stopRing();
      stopFlashTitle();
      render();
      maybeRing();
      if (action === 'accept') {
        ST.lastAccepted = o;
        toast('اتقبل أوردر #' + (o.number || '') + ' — قيد التحضير');
        if (S.autoPrint) setTimeout(function () { printReceipt(o); }, 120);
      } else {
        toast('اترفض أوردر #' + (o.number || '') + (reason ? ' — ' + reason : ''));
      }
    }).catch(function (e) {
      for (var j = 0; j < btns.length; j++) btns[j].disabled = false;
      toast('مش قادر أسجل القرار: ' + e.message, true);
    });
  }

  function markReady(o) {
    if (!o) return;
    api('/api/orders/' + encodeURIComponent(o.id) + '/ready', {
      method: 'POST',
      body: JSON.stringify({ cashier: S.cashier || '' })
    }).then(function () {
      o.status = 'ready';
      o.readyAt = new Date().toISOString();
      render();
      toast('أوردر #' + (o.number || '') + ' جاهز — العميل هيعرف من صفحة الأوردر');
    }).catch(function (e) {
      toast(e && e.code === 'PAYMENT_UNCONFIRMED'
        ? 'لازم تأكد استلام المبلغ الأول — الأوردر ' + (o.payment || '') + ' ولسه مش متأكد'
        : 'مش قادر أعلّم الأوردر جاهز: ' + e.message, true);
    });
  }

  function markOut(o) {
    if (!o) return;
    api('/api/orders/' + encodeURIComponent(o.id) + '/out', {
      method: 'POST',
      body: JSON.stringify({ cashier: S.cashier || '' })
    }).then(function () {
      o.status = 'out_for_delivery';
      o.outAt = new Date().toISOString();
      o.arrivalDueAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();
      render();
      toast('أوردر #' + (o.number || '') + ' في الطريق — العميل هيوصله إشعار، وبعد ١٠ دقايق هنسأله وصل؟');
    }).catch(function (e) {
      toast(e && e.code === 'NOT_DELIVERY'
        ? 'الأوردر ده استلام من الفرع — مفيش دليفري'
        : 'مش قادر أعلّم الأوردر في الطريق: ' + e.message, true);
    });
  }

  function markDelivered(o) {
    if (!o) return;
    api('/api/orders/' + encodeURIComponent(o.id) + '/delivered', {
      method: 'POST',
      body: JSON.stringify({ cashier: S.cashier || '' })
    }).then(function () {
      o.status = 'delivered';
      o.deliveredAt = new Date().toISOString();
      render();
      toast('أوردر #' + (o.number || '') + ' اتسلّم');
    }).catch(function (e) {
      toast('مش قادر أعلّم الأوردر اتسلّم: ' + e.message, true);
    });
  }

  /* ============================== receipt ================================= */
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  /* الحجم/النوع بيتطبع مرة واحدة بس: لو فاضي، أو لو الكلام ده أصلاً جوه اسم الصنف
     (زي "مسحـب (راب)" وفاريانت "راب")، مش بنكرره. */
  /* كل اختيار في الكومبو — سواء الكومبو المدفوع أو الزيادة «معاه مشروب / معاه بطاطس» —
     بيطلع سطر لوحدها تحت الصنف، بالكمية الأول ومن غير سعر: «1 × بيج كولا».
     الصنف الأب شايل الاسم والمقاس والسعر الكامل، فالمطبخ يقرأ التيكت كقايمة تحضير:
     الصنف، وتحته بالظبط اللي بييجي معاه. */
  function comboKids(l) {
    return (l.combo || []).map(function (c) {
      return { qty: Math.max(1, Number(c.qty) || 1), name: c.name };
    }).filter(function (c) { return c.name; });
  }

  function variantShown(name, variant) {
    if (!variant) return '';
    var n = normKey(name), v = normKey(variant);
    if (!v) return '';
    if (n.indexOf(v) >= 0) return '';
    return variant;
  }

  function restaurantPhone() {
    var p = String(CFG.phone || '').trim();
    if (p) return p;
    var w = String(CFG.whatsappNumber || '').trim();
    return w ? '0' + w.replace(/^20/, '') : '';
  }

  function receiptCss(w) {
    /* ورق ٥٨ مم = ٣٨٤ نقطة = ٤٨ مم طباعة فعلية، وورق ٨٠ مم = ٥٧٦ نقطة = ٧٢ مم.
       فالمحتوى بيتحط في العرض المطبوع بس، والباقي هوامش، عشان الطابعة ما تقصّش حرف. */
    var printable = w === 58 ? 48 : 72;
    var side = w === 58 ? 5 : 4;
    var fs = w === 58 ? 2.45 : 2.95;
    var brandFs = w === 58 ? 7 : 8.4;
    return ''
      + '*{box-sizing:border-box}'
      + 'html,body{margin:0;padding:0;background:#fff;color:#000}'
      + 'body{width:' + printable + 'mm;margin:0 ' + side + 'mm;padding:1mm 0 ' + (side + 1) + 'mm;'
      + 'font-family:Tahoma,"Segoe UI",Arial,sans-serif;font-size:' + fs + 'mm;line-height:1.4;'
      + '-webkit-font-smoothing:antialiased;overflow-wrap:anywhere}'
      + '.brand{text-align:center;font-size:' + brandFs + 'mm;font-weight:800;letter-spacing:.5px;line-height:1.1}'
      + '.addr{text-align:center;font-size:' + (fs * 0.82) + 'mm;margin-top:1mm}'
      + '.trial{border:0.4mm solid #000;text-align:center;font-weight:800;padding:1mm;margin:2mm 0;font-size:' + (fs * 0.92) + 'mm}'
      + '.hr{border-top:0.3mm dashed #000;margin:1.8mm 0}'
      + '.row{display:flex;justify-content:space-between;align-items:flex-start;gap:2mm}'
      + '.row .m{white-space:nowrap;font-variant-numeric:tabular-nums;font-weight:700;flex:0 0 auto}'
      + '.row .g{flex:1;min-width:0;word-wrap:break-word;overflow-wrap:anywhere}'
      + '.big{font-size:' + (fs * 1.08) + 'mm;font-weight:800}'
      + '.small{font-size:' + (fs * 0.86) + 'mm}'
      + '.kv{margin:0.7mm 0;font-size:' + (fs * 0.95) + 'mm}'
      + '.kv .k{font-weight:700}'
      + '.it{margin:1.6mm 0;page-break-inside:avoid;break-inside:avoid}'
      + '.it .nm{font-weight:700}'
      + '.sub{font-size:' + (fs * 0.88) + 'mm;margin-top:0.5mm;padding-inline-start:2mm;word-wrap:break-word}'
      + '.note{font-size:' + (fs * 0.88) + 'mm;margin-top:0.5mm;padding-inline-start:2mm;font-weight:700;word-wrap:break-word}'
      + '.kid{display:flex;align-items:baseline;gap:1.2mm;margin-top:0.8mm;padding-inline-start:3mm;'
      + 'font-size:' + (fs * 0.96) + 'mm;font-weight:700;line-height:1.3}'
      + '.kid .kq{flex:0 0 auto;white-space:nowrap;font-weight:800}'
      + '.kid .kn{flex:1;min-width:0;word-wrap:break-word;overflow-wrap:anywhere}'
      + '.tot{font-size:' + (fs * 1.3) + 'mm;font-weight:800;margin-top:1.2mm;padding-top:1.2mm;border-top:0.3mm solid #000}'
      + '.foot{text-align:center;margin-top:2.5mm;font-size:' + (fs * 0.88) + 'mm;line-height:1.6}'
      + '.barcode{text-align:center;letter-spacing:0.6mm;font-size:' + (fs * 1.4) + 'mm;font-weight:700;margin-top:1.5mm}'
      + '.nowrap{white-space:nowrap}';
  }

  function receiptHtml(o, size) {
    var w = Number(size) === 58 ? 58 : 80;
    var d = new Date(o.createdAt);
    var lines = o.lines.map(function (l) {
      var sub = [];
      var vShow = variantShown(l.name, l.variant);
      if (l.opt) sub.push(l.opt);
      if (l.meal) sub.push('وجبة');
      if (l.extras.length) sub.push('إضافات: ' + l.extras.map(function (x) { return x.name + (x.qty > 1 ? ' ×' + x.qty : ''); }).join(' · '));
      var h = '<div class="it">'
        + '<div class="row"><div class="g nm">' + esc(l.qty + ' × ' + l.name + (vShow ? ' — ' + vShow : '')) + '</div>'
        + '<div class="m">' + money(l.lineTotal != null ? l.lineTotal : (l.price || 0) * l.qty) + '</div></div>';
      if (sub.length) h += '<div class="sub">' + esc(sub.join(' · ')) + '</div>';
      comboKids(l).forEach(function (k) {
        h += '<div class="kid"><span class="kq">' + esc(k.qty + ' ×') + '</span>'
          + '<span class="kn">' + esc(k.name) + '</span></div>';
      });
      if (l.notes) h += '<div class="note">ملاحظة: ' + esc(l.notes) + '</div>';
      return h + '</div>';
    }).join('');

    var kv = function (k, v) {
      if (!v) return '';
      return '<div class="kv"><span class="k">' + esc(k) + ':</span> ' + esc(v) + '</div>';
    };

    var h = '<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8">'
      + '<title>ريسيت #' + esc(o.number) + '</title>'
      + '<style id="pg">@page{size:' + w + 'mm 150mm;margin:0}</style>'
      + '<style>' + receiptCss(w) + '</style></head><body>'
      + '<div class="brand">' + esc(CFG.restaurantName || 'لولو') + '</div>'
      + '<div class="addr">' + esc(CFG.address || '') + '</div>'
      + (o.trial ? '<div class="trial">أوردر تجريبي — TEST</div>' : '')
      + '<div class="hr"></div>'
      + '<div class="row big"><div class="g">أوردر #' + esc(o.number || '—') + '</div><div class="m">' + esc(orderTypeAr(o)) + '</div></div>'
      + '<div class="row small"><div class="g">' + esc(stamp(d)) + '</div><div class="m">' + (S.cashier ? 'كاشير: ' + esc(S.cashier) : '') + '</div></div>'
      + '<div class="hr"></div>'
      + kv('الاسم', o.customer.name)
      + kv('الموبايل', o.customer.phone)
      + kv('العنوان', o.customer.address)
      + kv('ملاحظات', o.customer.notes)
      + '<div class="hr"></div>'
      + lines
      + '<div class="hr"></div>'
      + (o.discount ? '<div class="row"><div class="g">خصم' + (o.coupon ? ' (' + esc(o.coupon) + ')' : '') + '</div><div class="m">-' + money(o.discount) + ' ج.م</div></div>' : '')
      + (o.delivery ? '<div class="row"><div class="g">الدليفري' + (o.customer && o.customer.zone ? ' — ' + esc(o.customer.zone) : '') + '</div><div class="m">' + money(o.delivery) + ' ج.م</div></div>' : '')
      + '<div class="row tot"><div class="g">الإجمالي</div><div class="m">' + money(o.total) + ' ج.م</div></div>'
      + '<div class="hr"></div>'
      + kv('الدفع', payText(o))
      + kv('صورة التحويل', isTransfer(o) ? (o.paymentProof ? 'رفعها العميل (مش تأكيد)' : 'مفيش') : '')
      + kv('حالة الدفع', payStateText(o))
      + '<div class="foot">شكرًا لطلبك من ' + esc(CFG.restaurantName || 'لولو') + '<br>'
      + esc(restaurantPhone()) + '</div>'
      + '</body></html>';
    return h;
  }

  function buildReceiptDoc(o, size) {
    var f = $('printFrame');
    var doc = f.contentWindow.document;
    doc.open();
    doc.write(receiptHtml(o, size));
    doc.close();
    // قياس الطول الحقيقي بعد التخطيط، وتظبيط ارتفاع الصفحة عليه عشان مفيش سطر يتقطع
    void doc.body.offsetHeight;
    // نقيس ارتفاع المحتوى نفسه (مش ارتفاع الـ iframe) عشان الصفحة تطلع على قد الريسيت بالظبط
    var hpx = doc.body.getBoundingClientRect().height;
    var mm = Math.ceil(hpx * 25.4 / 96) + 2;
    var pg = doc.getElementById('pg');
    if (pg) pg.textContent = '@page{size:' + (Number(size) === 58 ? 58 : 80) + 'mm ' + mm + 'mm;margin:0}';
    void doc.body.offsetHeight;
    return { doc: doc, heightMm: mm };
  }

  function printReceipt(o, sizeOverride) {
    if (!o) return;
    var size = sizeOverride || S.paper;
    try {
      buildReceiptDoc(o, size);
      var f = $('printFrame');
      setTimeout(function () {
        try {
          f.contentWindow.focus();
          f.contentWindow.print();
        } catch (e) {
          toast('الطباعة اتوقفت: ' + e.message, true);
        }
      }, 80);
    } catch (e) {
      toast('مش قادر أجهّز الريسيت: ' + e.message, true);
    }
  }

  function testReceipt() {
    var demo = normOrder({
      number: 0, trial: true, orderType: 'delivery', createdAt: new Date().toISOString(),
      customer: { name: 'أوردر تجريبي', phone: '01000000000', address: 'تجربة طباعة — مش أوردر حقيقي', notes: 'لو الريسيت طلع مظبوط يبقى الطباعة تمام' },
      lines: [
        { name: 'أورينتال تشيكن', variant: 'Rgular', qty: 1, price: 195, combo: [{ name: 'بيج كولا', qty: 2 }, { name: 'بطاطس جبنة', qty: 1 }], extras: [{ name: 'جبنة زيادة' }], notes: 'من غير مخلل' },
        { name: 'راب مسحب', variant: 'راب', qty: 2, price: 125 },
        { name: 'بطاطس ميكس تشيز', qty: 1, price: 70 },
        { name: 'بطاطس', qty: 1, price: 40, comboKind: 'drink', combo: [{ name: 'بيج كولا', qty: 1 }], notes: 'ملح زيادة' }
      ],
      total: 555
    });
    demo.number = 'TEST';
    printReceipt(demo);
  }

  /* ============================== settings UI ============================= */
  function syncSettingsUI() {
    var seg = $('segPaper').querySelectorAll('button');
    for (var i = 0; i < seg.length; i++) {
      seg[i].classList.toggle('on', Number(seg[i].getAttribute('data-v')) === Number(S.paper));
    }
    $('tgAutoPrint').classList.toggle('on', !!S.autoPrint);
    $('tgSound').classList.toggle('on', !!S.sound);
    $('rngVol').value = Math.round(Number(S.volume) * 100);
    $('inpCashier').value = S.cashier || '';
    $('inpServer').value = S.server || '';
    if ($('inpToken')) $('inpToken').value = S.token || '';
  }

  function bindSettings() {
    $('btnSettings').addEventListener('click', function () { $('drawer').classList.add('open'); });
    $('btnCloseDrawer').addEventListener('click', function () { $('drawer').classList.remove('open'); });

    var seg = $('segPaper').querySelectorAll('button');
    for (var i = 0; i < seg.length; i++) {
      seg[i].addEventListener('click', function () {
        S.paper = Number(this.getAttribute('data-v'));
        saveSettings(); syncSettingsUI();
      });
    }
    $('tgAutoPrint').addEventListener('click', function () {
      S.autoPrint = !S.autoPrint; saveSettings(); syncSettingsUI(); renderRing();
    });
    $('tgSound').addEventListener('click', function () {
      S.sound = !S.sound; saveSettings(); syncSettingsUI();
      if (!S.sound) stopRing(); else maybeRing();
    });
    $('rngVol').addEventListener('input', function () {
      S.volume = Number(this.value) / 100; saveSettings();
    });
    $('rngVol').addEventListener('change', function () { if (S.sound) { startRing(); } });

    if ($('btnSetPass')) $('btnSetPass').addEventListener('click', function () {
      var pw = ($('inpPass') || {}).value || '';
      if (pw.length < 3) { toast('الباسورد قصير — ٣ حروف على الأقل', true); return; }
      S.passHash = hashPass(pw);
      saveSettings();
      setUnlocked(true);
      if ($('inpPass')) $('inpPass').value = '';
      toast('الباسورد اتسجل على الجهاز');
    });
    if ($('btnClearPass')) $('btnClearPass').addEventListener('click', function () {
      S.passHash = '';
      saveSettings();
      setUnlocked(true);
      if ($('inpPass')) $('inpPass').value = '';
    applyLockState();
      toast('اتشال الباسورد — الداشبورد بتفتح على طول');
    });

    $('btnSaveSettings').addEventListener('click', function () {
      var prevServer = S.server;
      S.cashier = $('inpCashier').value.trim();
      S.server = $('inpServer').value.trim();
      if ($('inpToken')) S.token = $('inpToken').value.trim();
      saveSettings();
      $('drawer').classList.remove('open');
      if (prevServer !== S.server) { connect(); }
      toast('اتحفظ');
    });
    $('btnResetSettings').addEventListener('click', function () {
      var wasServer = S.server;
      S = loadSettingsDefault();
      saveSettings(); syncSettingsUI();
      if (wasServer !== S.server) connect();
      toast('رجع للافتراضي');
    });
  }
  function loadSettingsDefault() {
    var o = {};
    for (var k in DEFAULTS) o[k] = DEFAULTS[k];
    return o;
  }

  /* ============================== تاب المنيو ============================== */
  /* الكاشير بيوقف قسم أو صنف من هنا. الحالة بتتحفظ على السيرفر (data/menu-state.json)
     والتطبيق بيسأل عليها كل ٢٠ ثانية، فالتغيير بيوصل العميل على طول. */
  function setTab(tab) {
    ST.tab = (tab === 'menu' || tab === 'closes' || tab === 'customers' || tab === 'zones' || tab === 'coupons') ? tab : 'orders';
    var tabs = document.querySelectorAll('#dashTabs .dtab');
    for (var i = 0; i < tabs.length; i++) {
      tabs[i].classList.toggle('on', tabs[i].getAttribute('data-tab') === ST.tab);
    }
    syncTabVisibility();
    if (ST.tab === 'menu') { renderMenuTab(); fetchMenuState(); loadMenuEdits(); }
    if (ST.tab === 'closes') { if (!$('clFrom').value) quickRange('today'); else loadCloses($('clFrom').value, $('clTo').value); }
    if (ST.tab === 'customers') { loadCustomers(); loadCodes(); }
    if (ST.tab === 'zones') loadZonesTab();
    if (ST.tab === 'coupons') loadCoupons();
  }

  function syncTabVisibility() {
    var mb = $('menuBoard');
    if (!mb) return;
    var boards = { menu: 'menuBoard', closes: 'closesBoard', customers: 'custBoard', zones: 'zonesBoard', coupons: 'couponsBoard' };
    if (isLocked()) {
      ['menuBoard', 'closesBoard', 'custBoard', 'zonesBoard', 'couponsBoard', 'board', 'gate'].forEach(function (id) { if ($(id)) $(id).hidden = true; });
      return;
    }
    var on = ST.tab;
    Object.keys(boards).forEach(function (k) {
      var node = $(boards[k]);
      if (node) node.hidden = (on !== k);
    });
    if (on === 'orders') {
      $('gate').hidden = !!ST.receiving;
      $('board').hidden = !ST.receiving;
    } else {
      $('gate').hidden = true;
      $('board').hidden = true;
    }
  }

  function applyMenuStateFromServer(st) {
    if (!st) return;
    ST.menu = {
      sections: st.sections || {},
      items: st.items || {},
      updatedAt: st.updatedAt || null
    };
    if (ST.tab === 'menu') renderMenuTab();
  }

  function fetchMenuState() {
    api('/api/menu-state').then(function (j) { applyMenuStateFromServer(j); }).catch(function () {});
  }

  /* ------------------- تعديلات المنيو (أسعار + أصناف جديدة) --------------- */
  /* نفس التعديلات اللي التطبيق بياخدها من /api/menu — بنطبقها على MENU هنا
     عشان تاب المنيو يوري الأسعار الحقيقية والأصناف اللي اتضافت. */
  function applyMenuEdits(o) {
    if (!o) return false;
    var changed = false;
    var prices = o.prices || {};
    (MENU.sections || []).forEach(function (sec) {
      (sec.items || []).forEach(function (it) {
        (it.variants || []).forEach(function (v) {
          var k = it.id + '|' + (v.label || '');
          if (prices[k] != null && Number(prices[k]) !== Number(v.price)) {
            v.price = Number(prices[k]);
            changed = true;
          }
        });
      });
    });
    var keep = {};
    (o.items || []).forEach(function (ci) { keep[ci.id] = true; });
    (MENU.sections || []).forEach(function (sec) {
      var before = (sec.items || []).length;
      sec.items = (sec.items || []).filter(function (it) { return !it.custom || keep[it.id]; });
      if (sec.items.length !== before) changed = true;
    });
    (o.items || []).forEach(function (ci) {
      var sec = (MENU.sections || []).filter(function (x) { return x.id === ci.sectionId; })[0];
      if (!sec) return;
      sec.items = sec.items || [];
      var found = null;
      for (var i = 0; i < sec.items.length; i++) if (sec.items[i].id === ci.id) found = sec.items[i];
      if (!found) {
        found = {
          id: ci.id,
          nameAr: ci.nameAr,
          nameEn: ci.nameEn || '',
          desc: ci.desc || '',
          badges: [],
          custom: true,
          photo: ci.photo || '',
          variants: [{ label: '', price: Number(ci.price) || 0, photo: ci.photo || '' }]
        };
        sec.items.push(found);
        changed = true;
      } else {
        /* السعر مبيتلمسش هنا — التعديل بييجي من قايمة الأسعار فوق */
        found.nameAr = ci.nameAr;
        found.nameEn = ci.nameEn || '';
        found.desc = ci.desc || '';
        if (ci.photo) { found.photo = ci.photo; found.variants[0].photo = ci.photo; }
      }
      MENU_BY_ID[ci.id] = found;
      var nk = normKey(ci.nameAr);
      if (nk && !MENU_BY_NAME[nk]) MENU_BY_NAME[nk] = found;
    });
    return changed;
  }

  function loadMenuEdits() {
    return api('/api/menu').then(function (j) {
      if (applyMenuEdits(j) && ST.tab === 'menu') renderMenuTab();
      return j;
    }).catch(function () { return null; });
  }

  function saveMenuPrice(itemId, label, value) {
    var price = Number(value);
    if (!isFinite(price) || price < 0) { toast('اكتب سعر صح', true); return; }
    api('/api/menu/price', {
      method: 'POST',
      body: JSON.stringify({ itemId: itemId, label: label, price: price, by: S.cashier || 'dashboard' })
    }).then(function (j) {
      applyMenuEdits(j.edits);
      renderMenuTab();
      toast('السعر اتحدّث — التطبيق هياخده على طول');
    }).catch(function (e) {
      toast('مش قادر أحفظ السعر — ' + ((e && e.message) || 'السيرفر مش متاح'), true);
      loadMenuEdits();
    });
  }

  function menuMinPrice(it) {
    var v = it.variants || [];
    var m = Infinity;
    for (var i = 0; i < v.length; i++) if (typeof v[i].price === 'number') m = Math.min(m, v[i].price);
    return isFinite(m) ? money(m) : '—';
  }

  function renderMenuTab() {
    var list = $('menuList');
    if (!list) return;
    var q = normKey(($('menuSearch') || {}).value || '');
    var html = '';
    var total = 0, offItems = 0, offSec = 0;

    (MENU.sections || []).forEach(function (sec) {
      var items = sec.items || [];
      total += items.length;
      var secOff = !!ST.menu.sections[sec.id];
      if (secOff) offSec++;
      var secOffCount = items.filter(function (it) { return ST.menu.items[it.id]; }).length;
      offItems += secOffCount;

      var secHit = !q || normKey((sec.headingAr || '') + ' ' + (sec.headingEn || '')).indexOf(q) !== -1;
      var visible = items.filter(function (it) {
        if (secHit) return true;
        return normKey((it.nameAr || '') + ' ' + (it.nameEn || '')).indexOf(q) !== -1;
      });
      if (q && !visible.length) return;

      var open = !!ST.menuOpen[sec.id] || (!!q && visible.length > 0);
      html += '<div class="msec' + (secOff ? ' sec-off' : '') + (open ? ' open' : '') + '" data-sec="' + sec.id + '">';
      html += '<div class="msec-head" data-act="expand">';
      html += '<span class="mchev">▸</span>';
      html += '<span class="nm">' + esc(sec.headingAr || sec.headingEn) + '</span>';
      html += '<span class="meta">' + (secOff ? 'القسم مقفول · ' : '') + items.length + ' صنف' + (secOffCount ? ' · ' + secOffCount + ' مقفول' : '') + '</span>';
      html += '<span class="toggle' + (secOff ? '' : ' on') + '" data-act="sec" data-id="' + sec.id + '" role="switch" aria-checked="' + (secOff ? 'false' : 'true') + '"></span>';
      html += '</div>';
      if (open) {
        html += '<div class="mitems">';
        visible.forEach(function (it) {
          var off = !!ST.menu.items[it.id];
          var vs = (it.variants && it.variants.length) ? it.variants : [{ label: '', price: it.price || 0 }];
          var cells = vs.map(function (v) {
            return '<span class="pcell"><label>' + esc(v.label || 'السعر') + '</label>' +
              '<input type="number" min="0" step="1" inputmode="numeric" data-price="1" data-item="' + esc(it.id) +
              '" data-label="' + esc(v.label || '') + '" value="' + (Number(v.price) || 0) + '">' +
              '<span class="cur">ج.م</span></span>';
          }).join('');
          html += '<div class="mitem' + (off ? ' item-off' : '') + '">' +
            '<span class="nm">' + esc(it.nameAr || it.nameEn) + (it.custom ? '<em class="tag-new">جديد</em>' : '') + '</span>' +
            '<span class="prices">' + cells + '</span>' +
            (it.custom ? '<button class="midelete" type="button" data-act="del" data-id="' + esc(it.id) + '">مسح</button>' : '') +
            '<span class="toggle' + (off ? '' : ' on') + '" data-act="item" data-id="' + it.id + '" role="switch" aria-checked="' + (off ? 'false' : 'true') + '"></span>' +
            '</div>';
        });
        html += '</div>';
        html += '<div class="madd"><button type="button" class="add-item" data-act="add" data-sec="' + sec.id + '">＋ ضيف صنف في ' + esc(sec.headingAr || sec.headingEn) + '</button></div>';
      }
      html += '</div>';
    });

    list.innerHTML = html || '<div class="mlist-empty">مفيش نتايج للبحث ده</div>';
    if ($('menuCount')) $('menuCount').textContent = total + ' صنف';
    if ($('mOffSec')) $('mOffSec').textContent = offSec;
    if ($('mOffItems')) $('mOffItems').textContent = offItems;
  }

  /* تبديل فوري على الشاشة، ولو السيرفر رفض نرجّع الحالة زي ما كانت */
  function setMenuOff(kind, id, off) {
    var bucket = kind === 'section' ? ST.menu.sections : ST.menu.items;
    var was = !!bucket[id];
    if (off) bucket[id] = true; else delete bucket[id];
    renderMenuTab();
    api('/api/menu-state', {
      method: 'POST',
      body: JSON.stringify({ kind: kind, id: id, off: off, by: S.cashier || 'dashboard' })
    }).then(function (j) {
      applyMenuStateFromServer(j);
      toast(off
        ? (kind === 'section' ? 'القسم اتقفل — اختفى من التطبيق' : 'الصنف اتقفل — بقى «غير متاح» في التطبيق')
        : (kind === 'section' ? 'القسم رجع للعميل' : 'الصنف رجع متاح'));
    }).catch(function (e) {
      if (was) bucket[id] = true; else delete bucket[id];
      renderMenuTab();
      toast('مش قادر أحفظ التغيير — ' + ((e && e.message) || 'السيرفر مش متاح'), true);
    });
  }

  /* ------------------------- إضافة صنف جديد ------------------------------ */
  function openAddItem(sectionId) {
    var secs = MENU.sections || [];
    var opts = secs.map(function (s) {
      return '<option value="' + esc(s.id) + '"' + (s.id === sectionId ? ' selected' : '') + '>' + esc(s.headingAr || s.headingEn) + '</option>';
    }).join('');
    var html = '<h3 style="margin:0 0 4px">صنف جديد</h3>' +
      '<p class="od-meta" style="margin:0 0 14px">هيظهر في التطبيق على طول بعد الحفظ.</p>' +
      '<div class="addform">' +
      '<label>اسم الصنف<input id="aiName" type="text" placeholder="مثال: برجر لولو سبايسي"></label>' +
      '<label>الاسم بالإنجليزي (اختياري)<input id="aiNameEn" type="text" placeholder="Lolo Spicy Burger" dir="ltr"></label>' +
      '<label>القسم<select id="aiSec">' + opts + '</select></label>' +
      '<label>السعر (ج.م)<input id="aiPrice" type="number" min="1" step="1" inputmode="numeric" placeholder="120"></label>' +
      '<label>وصف قصير (اختياري)<input id="aiDesc" type="text" placeholder="بان - برجر - جبنة"></label>' +
      '<label>صورة الصنف <small class="od-meta" style="font-weight:400">(JPG أو PNG — أقل من ٣ ميجا)</small><input id="aiPhoto" type="file" accept="image/*"></label>' +
      '<div class="aiprev" id="aiPrev" hidden><img alt=""></div>' +
      '<div class="form-error" id="aiErr" hidden></div>' +
      '<div class="ai-acts"><button type="button" class="btn primary" id="aiSave">حفظ الصنف</button>' +
      '<button type="button" class="btn" id="aiCancel">إلغاء</button></div>' +
      '</div>';
    var root = openModal(html);
    var file = root.querySelector('#aiPhoto');
    var prev = root.querySelector('#aiPrev');
    var img = prev.querySelector('img');
    file.addEventListener('change', function () {
      var f = file.files && file.files[0];
      if (!f) { prev.hidden = true; return; }
      var fr = new FileReader();
      fr.onload = function () { img.src = String(fr.result); prev.hidden = false; };
      fr.readAsDataURL(f);
    });
    root.querySelector('#aiCancel').addEventListener('click', function () { root.innerHTML = ''; });
    root.querySelector('#aiSave').addEventListener('click', function () {
      var err = root.querySelector('#aiErr');
      var name = root.querySelector('#aiName').value.trim();
      var price = Number(root.querySelector('#aiPrice').value);
      if (!name) { err.hidden = false; err.textContent = 'اكتب اسم الصنف'; return; }
      if (!isFinite(price) || price <= 0) { err.hidden = false; err.textContent = 'اكتب سعر صح'; return; }
      var btn = root.querySelector('#aiSave');
      btn.disabled = true;
      btn.textContent = 'بيتحفظ…';
      var f = file.files && file.files[0];
      var send = function (photoData) {
        api('/api/menu/item', {
          method: 'POST',
          body: JSON.stringify({
            sectionId: root.querySelector('#aiSec').value,
            nameAr: name,
            nameEn: root.querySelector('#aiNameEn').value.trim(),
            desc: root.querySelector('#aiDesc').value.trim(),
            price: price,
            photoData: photoData || '',
            by: S.cashier || 'dashboard'
          })
        }).then(function (j) {
          applyMenuEdits(j.edits);
          ST.menuOpen[root.querySelector('#aiSec').value] = true;
          root.innerHTML = '';
          renderMenuTab();
          toast('الصنف اتضاف — التطبيق هيوريه على طول');
        }).catch(function (e) {
          btn.disabled = false;
          btn.textContent = 'حفظ الصنف';
          err.hidden = false;
          err.textContent = (e && e.message) || 'مش قادر أحفظ الصنف';
        });
      };
      if (!f) return send('');
      if (f.size > 3 * 1024 * 1024) { err.hidden = false; err.textContent = 'الصورة كبيرة أوي — خليها أقل من ٣ ميجا'; btn.disabled = false; btn.textContent = 'حفظ الصنف'; return; }
      var fr = new FileReader();
      fr.onload = function () { send(String(fr.result)); };
      fr.onerror = function () { err.hidden = false; err.textContent = 'مش قادر أقرا الصورة'; btn.disabled = false; btn.textContent = 'حفظ الصنف'; };
      fr.readAsDataURL(f);
    });
  }

  function deleteCustomItem(id) {
    var it = MENU_BY_ID[id];
    var name = it ? (it.nameAr || it.nameEn) : id;
    if (!window.confirm('تشيل «' + name + '» من المنيو؟')) return;
    api('/api/menu/item/' + encodeURIComponent(id), { method: 'DELETE', body: JSON.stringify({ by: S.cashier || 'dashboard' }) })
      .then(function (j) {
        (MENU.sections || []).forEach(function (sec) {
          sec.items = (sec.items || []).filter(function (x) { return x.id !== id; });
        });
        delete MENU_BY_ID[id];
        renderMenuTab();
        toast('الصنف اتشال');
      })
      .catch(function (e) { toast('مش قادر أشيل الصنف — ' + ((e && e.message) || 'السيرفر مش متاح'), true); });
  }

  function bindMenuTab() {
    var tabs = document.querySelectorAll('#dashTabs .dtab');
    for (var i = 0; i < tabs.length; i++) {
      tabs[i].addEventListener('click', function () { setTab(this.getAttribute('data-tab')); });
    }
    var list = $('menuList');
    if (list) list.addEventListener('change', function (ev) {
      var inp = ev.target.closest('input[data-price]');
      if (!inp) return;
      saveMenuPrice(inp.getAttribute('data-item'), inp.getAttribute('data-label'), inp.value);
    });
    if (list) list.addEventListener('keydown', function (ev) {
      if (ev.key !== 'Enter') return;
      var inp = ev.target.closest('input[data-price]');
      if (!inp) return;
      ev.preventDefault();
      inp.blur();
    });
    if (list) list.addEventListener('click', function (ev) {
      var t = ev.target.closest('[data-act]');
      if (!t) return;
      var act = t.getAttribute('data-act');
      if (act === 'add') {
        ev.stopPropagation();
        openAddItem(t.getAttribute('data-sec'));
        return;
      }
      if (act === 'del') {
        ev.stopPropagation();
        deleteCustomItem(t.getAttribute('data-id'));
        return;
      }
      if (act === 'sec' || act === 'item') {
        ev.stopPropagation();
        var on = t.classList.contains('on');
        setMenuOff(act === 'sec' ? 'section' : 'item', t.getAttribute('data-id'), on);
        return;
      }
      var head = ev.target.closest('.msec-head');
      if (head) {
        var secId = head.parentNode.getAttribute('data-sec');
        ST.menuOpen[secId] = !ST.menuOpen[secId];
        renderMenuTab();
      }
    });
    var search = $('menuSearch');
    if (search) search.addEventListener('input', function () { renderMenuTab(); });
    var reload = $('btnMenuReload');
    if (reload) reload.addEventListener('click', function () { fetchMenuState(); toast('اتحدّث من السيرفر'); });
  }

  /* ============================== start gate ============================== */
  function startReceiving() {
    unlockAudio();
    ST.receiving = true;
    /* بداية الخدمة = اللحظة دي (العد بيبدأ منها) */
    api('/api/day/start', { method: 'POST', body: JSON.stringify({ by: S.cashier || 'dashboard' }) })
      .then(function (j) { if (j && j.day) applyDay(j.day); })
      .catch(function () {});
    $('gate').hidden = true;
    $('board').hidden = false;
    syncTabVisibility();
    setRecvUI();
    connect();
    refreshRecv();
    if (ST.open === false) {
      toast('الخدمة مقفولة للعملاء — اضغط «تشغيل الاستقبال» عشان الاب يقبل أوردرات', true);
    }
    maybeRing();
  }

  /* بتجيب حالة الاستقبال من السيرفر (لو SSE لسه موصلش).
     /api/receiving مفتوح للتطبيق، فبيشتغل حتى مع تفعيل التوكن. */
  function refreshRecv() {
    fetch((apiBase() || '') + '/api/receiving', { cache: 'no-store' })
      .then(function (r) { return r.json(); })
      .then(function (d) {
        if (d && typeof d.receiving === 'boolean') applyRecvState(d.receiving, true);
      })
      .catch(function () {});
  }

  /* الشريط (pill) بيوري حالة السيرفر الحقيقية — يعني هل العملاء بيعرفوا يطلبوا دلوقتي.
     ST.receiving المحلي مالوش علاقة: ده بس إن الشاشة دي مفتوحة وبترن. */
  function setRecvUI() {
    var p = $('pillRecv');
    var tx = $('pillRecvTx');
    var b = $('btnToggleRecv');
    if (ST.open === null) {
      p.className = 'pill warn';
      tx.textContent = 'حالة الاستقبال…';
    } else {
      p.className = 'pill ' + (ST.open ? 'on' : 'off');
      tx.textContent = ST.open ? 'الاستقبال شغال' : 'الاستقبال مقفول — الأوردرات واقفة';
    }
    b.textContent = ST.busyRecv ? 'بغيّر الحالة…' : (ST.open ? 'إيقاف الاستقبال' : 'تشغيل الاستقبال');
    b.className = 'btn ' + (ST.open ? 'warn' : 'primary');
    b.disabled = !!ST.busyRecv;
    b.style.opacity = ST.busyRecv ? '.6' : '';
  }

  /* بتتنده لما نعرف حالة السيرفر (من /api/state أو من SSE) */
  function applyRecvState(open, quiet) {
    var was = ST.open;
    ST.open = !!open;
    setRecvUI();
    if (was !== null && was !== ST.open && !quiet) {
      if (ST.open) toast('الاستقبال اتشغّل — الاب بقى بيقبل أوردرات');
      else toast('الاستقبال اتقفل — الاب هيوري للعملاء إن الخدمة مش متاحة');
    }
    if (!ST.open) {
      stopRing(); stopFlashTitle(); ST.ringingId = null;
      renderRing();
    }
  }

  function setReceivingOnServer(open) {
    if (ST.busyRecv) return;
    ST.busyRecv = true;
    setRecvUI();
    api('/api/receiving', { method: 'POST', body: JSON.stringify({ receiving: open, by: S.cashier || 'dashboard' }) })
      .then(function (r) {
        ST.busyRecv = false;
        applyRecvState(!!r.receiving);
        if (r.receiving) maybeRing();
      })
      .catch(function (e) {
        ST.busyRecv = false;
        setRecvUI();
        toast('مش قادر أغيّر حالة الاستقبال على السيرفر: ' + e.message, true);
      });
  }

  /* ================================ clock ================================= */
  function tickClock() {
    var d = new Date();
    $('clk').textContent = clockTime(d).replace(' ص', '').replace(' م', '');
    $('clkDate').textContent = dateOnly(d);
  }

  /* ============================== lock screen ============================= */
  /* قفل شاشة بباسورد محفوظ على الجهاز. ده قفل شاشة مش تشفير: بيمنع حد يفتح
     الداشبورد ويشوف الأوردرات أو يقبل/يرفض، مش بيحمي الجهاز نفسه. */
  function hashPass(pw) {
    var s = 'lolo-dash-v1|' + String(pw);
    var h1 = 0x811c9dc5 >>> 0, h2 = 0x1b873593 >>> 0;
    for (var i = 0; i < s.length; i++) {
      var c = s.charCodeAt(i);
      h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
      h2 = (Math.imul(h2 ^ c, 0x85ebca6b) + i + 7) >>> 0;
    }
    return ('0000000' + h1.toString(16)).slice(-8) + ('0000000' + h2.toString(16)).slice(-8);
  }
  /* الداشبورد بيفتح بالباسورد: بنبعته للسيرفر، وهو بيرجّع التوكن اللي بيمشي
     على كل طلبات الـ API. التوكن مش متخزّن في الملفات، فمحدش يقدر يقرا داتا
     العملاء من غير الباسورد. */
  function storedToken() {
    try { return sessionStorage.getItem(LS + '.token') || ''; } catch (e) { return ''; }
  }
  function setToken(t) {
    S.token = t || '';
    try {
      if (t) sessionStorage.setItem(LS + '.token', t);
      else sessionStorage.removeItem(LS + '.token');
    } catch (e) {}
  }
  function isLocked() { return !(S.token || storedToken()); }
  function setUnlocked(on) { if (!on) setToken(''); }
  function applyLockState() {
    var locked = isLocked();
    var lock = $('lock');
    if (lock) lock.hidden = !locked;
    if (locked) {
      $('gate').hidden = true;
      $('board').hidden = true;
      var inp = $('lockPass');
      if (inp) { inp.value = ''; setTimeout(function () { try { inp.focus(); } catch (e) {} }, 60); }
      var err = $('lockErr'); if (err) err.textContent = '';
    } else if ($('board')) {
      // مفتوحة: التاب النشط هو اللي بيحدد إيه اللي يظهر
      syncTabVisibility();
    }
  }
  function tryUnlock(pw) {
    var err = $('lockErr');
    if (err) err.textContent = '';
    fetch((apiBase() || '') + '/api/unlock', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: String(pw || '') })
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) {
        if (!r.ok || !j.ok) {
          if (err) err.textContent = (j && j.message) || 'الباسورد غلط';
          return;
        }
        setToken(j.token);
        applyLockState();
        connect();
        loadState();
      });
    }).catch(function () {
      if (err) err.textContent = 'السيرفر مش شغال — شغّل server.js';
    });
  }
  function lockNow() {
    if (!S.token) { toast('الشاشة مقفولة خلاص', true); return; }
    clearToasts();
    setUnlocked(false);
    ST.receiving = false;
    stopRing(); stopFlashTitle(); ST.ringingId = null;
    setRecvUI();
    $('board').hidden = true;
    $('gate').hidden = true;
    render();
    applyLockState();
  }
  function bindLock() {
    var form = $('lockForm');
    if (form) form.addEventListener('submit', function (e) {
      e.preventDefault();
      var pw = ($('lockPass') || {}).value || '';
      if (tryUnlock(pw)) { if ($('lockPass')) $('lockPass').value = ''; return; }
      var err = $('lockErr');
      if (err) err.textContent = 'الباسورد غلط. جرب تاني.';
      if ($('lockPass')) { $('lockPass').value = ''; $('lockPass').focus(); }
    });
    var bl = $('btnLock');
    if (bl) bl.addEventListener('click', lockNow);
  }

  /* ====================== شاشة النهاردة: التصفية ======================== */
  function clearDay() {
    var ok = window.confirm('تصفية شاشة النهاردة؟\n\nالأوردرات مش هتتمسح — هتتشال من الشاشة بس وتفضل موجودة في التقفيلات، والعد يبدأ من ١ من جديد.');
    if (!ok) return;
    api('/api/day/clear', { method: 'POST', body: JSON.stringify({ by: S.cashier || 'dashboard' }) })
      .then(function (j) {
        if (j && j.day) applyDay(j.day);
        render();
        toast('اتصفّت — العد رجع من ١ والأوردرات القديمة في التقفيلات');
      })
      .catch(function (e) { toast('مش قادر أصفّي: ' + e.message, true); });
  }

  /* =========================== التقفيلات ================================= */
  function fmtDay(d) { return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()); }

  function quickRange(q) {
    var today = new Date();
    var from = new Date(today.getFullYear(), today.getMonth(), today.getDate());
    var to = new Date(from.getTime());
    if (q === '5') from.setDate(from.getDate() - 4);
    else if (q === 'month') from = new Date(today.getFullYear(), today.getMonth(), 1);
    else if (q === 'year') from = new Date(today.getFullYear(), 0, 1);
    else if (q === 'all') from = new Date(2020, 0, 1);
    $('clFrom').value = fmtDay(from);
    $('clTo').value = fmtDay(to);
    var chips = document.querySelectorAll('.qchip');
    for (var i = 0; i < chips.length; i++) chips[i].classList.toggle('on', chips[i].getAttribute('data-q') === q);
    loadCloses(fmtDay(from), fmtDay(to));
  }

  function loadCloses(from, to) {
    ST.closes.from = from;
    ST.closes.to = to;
    $('clList').innerHTML = '<div class="mlist-empty">بجيب الأوردرات…</div>';
    api('/api/closes?from=' + encodeURIComponent(from) + '&to=' + encodeURIComponent(to))
      .then(function (j) {
        ST.closes.rows = j.rows || [];
        ST.closes.totals = j.totals || { items: 0, delivery: 0, total: 0, count: 0 };
        ST.closes.counts = j.counts || {};
        renderCloses();
      })
      .catch(function (e) {
        $('clList').innerHTML = '<div class="mlist-empty">مش قادر أجيب التقفيل: ' + esc(e.message) + '</div>';
      });
  }

  function statusChip(st) {
    if (st === 'accepted') return '<span class="st ok">مستلم</span>';
    if (st === 'ready') return '<span class="st ok">جاهز</span>';
    if (st === 'out_for_delivery') return '<span class="st ok">في الطريق</span>';
    if (st === 'delivered') return '<span class="st ok">اتسلّم</span>';
    if (st === 'rejected') return '<span class="st no">مرفوض</span>';
    return '<span class="st wait">معلّق</span>';
  }

  function renderCloses() {
    var rows = ST.closes.rows || [];
    var box = $('clList');
    $('clCount').textContent = rows.length + ' أوردر';
    if (!rows.length) {
      box.innerHTML = '<div class="mlist-empty">مفيش أوردرات في المدى ده.</div>';
    } else {
      var html = '<table class="cl-table"><thead><tr>' +
        '<th>الأوردر</th><th>اليوم</th><th>الوقت</th><th>الحالة</th>' +
        '<th>سعر الأوردر</th><th>الدليفري</th><th>المجموع</th></tr></thead><tbody>';
      rows.forEach(function (r) {
        var dt = new Date(r.createdAt);
        html += '<tr class="cl-row' + (r.status === 'rejected' ? ' rej' : '') + '" data-id="' + esc(r.id) + '">' +
          '<td class="n">#' + esc(String(r.seq || r.number || '')) + '</td>' +
          '<td>' + esc(r.dayKey || '') + '</td>' +
          '<td class="num">' + clockTime(dt) + '</td>' +
          '<td>' + statusChip(r.status) + '</td>' +
          '<td class="money">' + money(r.itemsTotal) + '</td>' +
          '<td class="money">' + money(r.delivery) + '</td>' +
          '<td class="money"><b>' + money(r.total) + '</b>' + (r.discount ? '<div class="od-meta" style="font-size:10.5px">خصم ' + money(r.discount) + '</div>' : '') + '</td>' +
          '</tr>';
      });
      html += '</tbody></table>';
      box.innerHTML = html;
    }
    var t = ST.closes.totals || { items: 0, delivery: 0, total: 0 };
    $('clTotals').innerHTML =
      '<div><span>مجموع الأوردرات (من غير دليفري)</span><b>' + money(t.items) + ' ج.م</b></div>' +
      '<div><span>مجموع الدليفري</span><b>' + money(t.delivery) + ' ج.م</b></div>' +
      '<div class="grand"><span>المجموع الكلي</span><b>' + money(t.total) + ' ج.م</b></div>';
    if ($('clDiscounts')) {
      var disc = (ST.closes.totals && ST.closes.totals.discounts) || 0;
      $('clDiscounts').textContent = money(disc) + ' ج.م';
    }
    var c = ST.closes.counts || {};
    if ($('clRecv')) {
      $('clRecv').textContent = c.received || 0;
      $('clAcc').textContent = (c.accepted || 0) + (c.ready || 0) + (c.out || 0) + (c.delivered || 0);
      $('clRej').textContent = c.rejected || 0;
      $('clPend').textContent = c.pending || 0;
    }
  }

  /* ============================ العملاء ================================== */
  function loadCustomers() {
    $('cuList').innerHTML = '<div class="mlist-empty">بجيب العملاء…</div>';
    api('/api/customers')
      .then(function (j) {
        ST.cust.list = j.customers || [];
        ST.cust.accounts = j.accounts || 0;
        renderCustomers();
      })
      .catch(function (e) {
        $('cuList').innerHTML = '<div class="mlist-empty">مش قادر أجيب العملاء: ' + esc(e.message) + '</div>';
      });
  }

  function renderCustomers() {
    var q = String(ST.cust.q || '').trim().toLowerCase();
    var list = (ST.cust.list || []).filter(function (c) {
      if (!q) return true;
      var hay = (c.phone + ' ' + (c.names || []).join(' ') + ' ' + (c.accountName || '')).toLowerCase();
      return hay.indexOf(q) >= 0;
    });
    $('cuCount').textContent = list.length + ' عميل';
    if ($('cuTotal')) $('cuTotal').textContent = (ST.cust.list || []).length;
    if ($('cuAcc')) $('cuAcc').textContent = ST.cust.accounts || 0;
    var box = $('cuList');
    if (!list.length) {
      box.innerHTML = '<div class="mlist-empty">مفيش عملاء بالاسم ده.</div>';
      return;
    }
    var html = '';
    list.forEach(function (c, i) {
      var nm = (c.names && c.names[0]) || c.accountName || 'بدون اسم';
      var extra = (c.names && c.names.length > 1) ? ' +' + (c.names.length - 1) : '';
      var addr = (c.addresses && c.addresses[0]) || '';
      html += '<div class="cu-row" data-i="' + i + '">' +
        '<div class="cu-nm"><b>' + esc(nm) + extra + (c.registered ? ' <span class="badge-reg">حساب</span>' : '') + '</b>' +
        '<span>' + esc(c.phone) + (addr ? ' · ' + esc(addr) : '') + '</span></div>' +
        '<div class="cu-kpi"><b>' + (c.count || 0) + '</b><span>أوردر</span></div>' +
        '<div class="cu-kpi"><b>' + money(c.spent || 0) + '</b><span>صرف</span></div>' +
        '<div class="cu-kpi"><b>' + (c.lastAt ? shortDate(c.lastAt) : '—') + '</b><span>آخر أوردر</span></div>' +
        '</div>';
    });
    box.innerHTML = html;
    box.setAttribute('data-list', JSON.stringify(list.map(function (c) { return c.phone; })));
  }

  function shortDate(iso) {
    var d = new Date(iso);
    if (isNaN(d.getTime())) return '—';
    return d.getDate() + ' ' + MONTHS[d.getMonth()];
  }

  /* ------------------------- نافذة (مودال) عامة -------------------------- */
  function openModal(html) {
    var root = $('modalRoot');
    root.innerHTML = '<div class="modal-wrap"><div class="modal-card"><button class="modal-x" type="button" aria-label="قفل">×</button>' + html + '</div></div>';
    var wrap = root.querySelector('.modal-wrap');
    var close = function () { root.innerHTML = ''; };
    wrap.addEventListener('click', function (e) { if (e.target === wrap) close(); });
    root.querySelector('.modal-x').addEventListener('click', close);
    return root;
  }

  function showCustomer(phone) {
    var c = (ST.cust.list || []).filter(function (x) { return x.phone === phone; })[0];
    if (!c) return;
    var nm = (c.names && c.names[0]) || c.accountName || 'بدون اسم';
    var html = '<div class="od-head"><b style="font-size:17px">' + esc(nm) + '</b>' +
      (c.registered ? '<span class="badge-reg">عنده حساب</span>' : '') + '</div>' +
      '<div class="od-meta num" style="margin-bottom:6px">' + esc(c.phone) + '</div>' +
      ((c.names && c.names.length > 1) ? '<div class="od-meta">أسماء تانية: ' + esc(c.names.slice(1).join(' · ')) + '</div>' : '') +
      ((c.addresses && c.addresses.length) ? '<div class="od-meta">العناوين: ' + esc(c.addresses.join(' · ')) + '</div>' : '') +
      '<div class="od-meta" style="margin:8px 0 12px">' + (c.count || 0) + ' أوردر · صرف ' + money(c.spent || 0) + ' ج.م</div>';
    if (!c.orders || !c.orders.length) {
      html += '<div class="mlist-empty">لسه مفيش أوردرات.</div>';
    } else {
      html += '<table class="cl-table"><thead><tr><th>الأوردر</th><th>التاريخ</th><th>الحالة</th><th>المجموع</th></tr></thead><tbody>';
      c.orders.forEach(function (o) {
        var d = new Date(o.createdAt);
        html += '<tr class="cl-row' + (o.status === 'rejected' ? ' rej' : '') + '" data-open="' + esc(o.id) + '">' +
          '<td class="n">#' + esc(String(o.number || '')) + '</td>' +
          '<td>' + d.getDate() + ' ' + MONTHS[d.getMonth()] + ' · ' + clockTime(d) + '</td>' +
          '<td>' + statusChip(o.status) + '</td>' +
          '<td class="money">' + money(o.total) + '</td></tr>';
      });
      html += '</tbody></table>';
    }
    var root = openModal(html);
    root.querySelectorAll('[data-open]').forEach(function (tr) {
      tr.addEventListener('click', function () { showOrderDetail(tr.getAttribute('data-open')); });
    });
  }

  function showOrderDetail(id) {
    api('/api/orders/' + encodeURIComponent(id) + '/full')
      .then(function (o) {
        var d = new Date(o.createdAt);
        var html = '<div class="od-head"><b style="font-size:17px">أوردر #' + esc(String(o.seq || o.number || '')) + '</b>' +
          statusChip(o.status) + '<span class="od-meta">' + d.getDate() + ' ' + MONTHS[d.getMonth()] + ' ' + d.getFullYear() + ' · ' + clockTime(d) + '</span></div>';
        html += '<div class="od-meta">' + esc((o.customer && o.customer.name) || '') + ' · <span class="num">' + esc((o.customer && o.customer.phone) || '') + '</span></div>';
        if (o.customer && o.customer.address) html += '<div class="od-meta">' + esc(o.customer.address) + '</div>';
        if (o.customer && o.customer.notes) html += '<div class="od-meta">ملاحظات: ' + esc(o.customer.notes) + '</div>';
        html += '<div style="margin:14px 0 6px">';
        (o.lines || []).forEach(function (l) {
          var t = l.name + (l.variant ? ' — ' + l.variant : '') + (l.opt ? ' · ' + l.opt : '');
          html += '<div class="od-item"><span>' + l.qty + ' × ' + esc(t) + '</span><b class="num">' + money(l.lineTotal != null ? l.lineTotal : (l.price || 0) * l.qty) + '</b></div>';
          (l.combo || []).forEach(function (k) {
            html += '<div class="od-item" style="padding-inline-start:18px;opacity:.85"><span>' + k.qty + ' × ' + esc(k.name) + '</span><span></span></div>';
          });
          if (l.notes) html += '<div class="od-item" style="padding-inline-start:18px;opacity:.75"><span>ملاحظة: ' + esc(l.notes) + '</span><span></span></div>';
        });
        html += '</div>';
        var before = o.itemsBeforeDiscount != null ? o.itemsBeforeDiscount : ((o.itemsTotal != null ? o.itemsTotal : o.subtotal) + (o.discount || 0));
        html += '<div class="od-item"><span>إجمالي الأصناف</span><b class="num">' + money(before) + '</b></div>' +
          (o.discount ? '<div class="od-item"><span>خصم' + (o.coupon ? ' (' + esc(o.coupon) + ')' : '') + '</span><b class="num">-' + money(o.discount) + '</b></div>' : '') +
          '<div class="od-item"><span>الدليفري</span><b class="num">' + money(o.delivery || 0) + '</b></div>' +
          '<div class="od-item" style="border-bottom:0"><span><b>المجموع</b></span><b class="num" style="color:var(--orange)">' + money(o.total) + '</b></div>';
        html += '<div class="od-meta" style="margin-top:10px">الدفع: ' + esc(payText(normOrder(o))) + (o.paid ? ' · مدفوع' : '') + '</div>';
        openModal(html);
      })
      .catch(function (e) { toast('مش قادر أفتح الأوردر: ' + e.message, true); });
  }

  /* =========================== مناطق التوصيل ============================= */
  function loadZonesTab() {
    api('/api/zones').then(function (j) {
      ST.zones = (j.zones || []).slice();
      renderZonesTab();
    }).catch(function (e) { toast('مش قادر أجيب المناطق: ' + e.message, true); });
  }

  function renderZonesTab() {
    var box = $('znList');
    if (!box) return;
    var list = ST.zones || [];
    $('znCount').textContent = list.length + ' منطقة';
    $('znTotal').textContent = list.length;
    var fees = list.map(function (z) { return Number(z.fee) || 0; });
    $('znMin').textContent = fees.length ? Math.min.apply(null, fees) : 0;
    $('znMax').textContent = fees.length ? Math.max.apply(null, fees) : 0;
    if (!list.length) { box.innerHTML = '<div class="mlist-empty">مفيش مناطق — ضيف واحدة من تحت.</div>'; return; }
    var html = '';
    list.forEach(function (z, i) {
      html += '<div class="zn-row" data-i="' + i + '">' +
        '<span class="nm">' + esc(z.name) + '</span>' +
        '<input type="number" min="0" max="300" value="' + (Number(z.fee) || 0) + '" data-fee="' + i + '">' +
        '<span class="od-meta">ج.م</span>' +
        '<button class="del" type="button" data-zn-del="' + i + '">امسح</button></div>';
    });
    box.innerHTML = html;
  }

  function saveZonesTab() {
    var list = (ST.zones || []).map(function (z) { return { id: z.id, name: z.name, fee: Number(z.fee) || 0 }; });
    api('/api/zones', { method: 'POST', body: JSON.stringify({ zones: list, by: S.cashier || 'dashboard' }) })
      .then(function (j) { ST.zones = j.zones || []; renderZonesTab(); toast('المناطق اتحدثت'); })
      .catch(function (e) { toast('مش قادر أحفظ: ' + e.message, true); });
  }

  /* ============================== العروض ================================= */
  function loadCoupons() {
    api('/api/coupons').then(function (j) {
      ST.coupons = j.coupons || [];
      renderCoupons();
    }).catch(function (e) { toast('مش قادر أجيب العروض: ' + e.message, true); });
  }

  function renderCoupons() {
    var box = $('cpList');
    if (!box) return;
    var list = ST.coupons || [];
    $('cpCount').textContent = list.length + ' عرض';
    if (!list.length) { box.innerHTML = '<div class="mlist-empty">مفيش عروض — ضيف كود من فوق.</div>'; return; }
    var html = '';
    list.forEach(function (c) {
      var val = c.type === 'percent' ? c.value + '%' : money(c.value) + ' ج.م';
      var meta = val + (c.min ? ' · أقل أوردر ' + money(c.min) : '') + (c.expiresAt ? ' · لحد ' + c.expiresAt : '') +
        (c.limit ? ' · ' + (c.used || 0) + '/' + c.limit : '') + (c.active === false ? ' · متوقف' : '');
      html += '<div class="cp-row"><span class="code">' + esc(c.code) + '</span>' +
        '<span class="meta">' + esc(meta) + '</span>' +
        '<button class="del" type="button" data-cp-del="' + esc(c.code) + '">امسح</button></div>';
    });
    box.innerHTML = html;
  }

  function addCoupon() {
    var code = ($('cpCode').value || '').trim();
    var type = $('cpType').value;
    var value = Number($('cpValue').value) || 0;
    if (code.length < 3) { toast('الكود قصير', true); return; }
    if (value <= 0) { toast('اكتب قيمة الخصم', true); return; }
    api('/api/coupons', {
      method: 'POST',
      body: JSON.stringify({
        code: code, type: type, value: value,
        min: Number($('cpMin').value) || 0,
        expiresAt: $('cpExp').value || null
      })
    }).then(function (j) {
      ST.coupons = j.coupons || [];
      renderCoupons();
      $('cpCode').value = ''; $('cpValue').value = ''; $('cpMin').value = ''; $('cpExp').value = '';
      toast('العرض اتضاف');
    }).catch(function (e) { toast('مش قادر أضيف: ' + e.message, true); });
  }

  /* ----------------------------- أكواد العملاء --------------------------- */
  function loadCodes() {
    api('/api/codes').then(function (j) {
      var box = $('codesList');
      var panel = $('codesPanel');
      var list = j.codes || [];
      if (panel) panel.hidden = !list.length;
      if (!box) return;
      box.innerHTML = list.map(function (c) {
        return '<div class="code-line"><span class="cc">' + esc(c.code) + '</span>' +
          '<span class="ph">' + esc(c.phone) + ' · ' + (c.type === 'reset' ? 'استرجاع' : 'تحقق') + '</span></div>';
      }).join('');
    }).catch(function () {});
  }

  /* ----------------------------- bindings ------------------------------- */
  function bindDay() {
    if ($('btnClearDay')) $('btnClearDay').addEventListener('click', clearDay);
    if ($('btnClLoad')) $('btnClLoad').addEventListener('click', function () {
      var from = $('clFrom').value || fmtDay(new Date());
      var to = $('clTo').value || from;
      loadCloses(from, to);
    });
    var chips = document.querySelectorAll('.qchip');
    for (var i = 0; i < chips.length; i++) {
      chips[i].addEventListener('click', function () { quickRange(this.getAttribute('data-q')); });
    }
    if ($('clList')) $('clList').addEventListener('click', function (e) {
      var tr = e.target.closest ? e.target.closest('.cl-row') : null;
      if (tr) showOrderDetail(tr.getAttribute('data-id'));
    });
    if ($('cuSearch')) $('cuSearch').addEventListener('input', function () {
      ST.cust.q = this.value;
      renderCustomers();
    });
    if ($('cuList')) $('cuList').addEventListener('click', function (e) {
      var row = e.target.closest ? e.target.closest('.cu-row') : null;
      if (!row) return;
      var list = JSON.parse($('cuList').getAttribute('data-list') || '[]');
      var phone = list[Number(row.getAttribute('data-i'))];
      if (phone) showCustomer(phone);
    });
    if ($('btnZnSave')) $('btnZnSave').addEventListener('click', saveZonesTab);
    if ($('znList')) $('znList').addEventListener('input', function (e) {
      var i = e.target.getAttribute && e.target.getAttribute('data-fee');
      if (i == null) return;
      ST.zones[Number(i)].fee = Math.max(0, Math.min(300, Number(e.target.value) || 0));
    });
    if ($('znList')) $('znList').addEventListener('click', function (e) {
      var d = e.target.getAttribute && e.target.getAttribute('data-zn-del');
      if (d == null) return;
      ST.zones.splice(Number(d), 1);
      renderZonesTab();
    });
    if ($('btnZnAdd')) $('btnZnAdd').addEventListener('click', function () {
      var nm = ($('znName').value || '').trim();
      if (nm.length < 2) { toast('اكتب اسم المنطقة', true); return; }
      ST.zones = ST.zones || [];
      ST.zones.push({ id: 'z' + Date.now().toString(36), name: nm, fee: Number($('znFee').value) || 0 });
      $('znName').value = ''; $('znFee').value = '';
      renderZonesTab();
    });
    if ($('btnCpAdd')) $('btnCpAdd').addEventListener('click', addCoupon);
    if ($('cpList')) $('cpList').addEventListener('click', function (e) {
      var code = e.target.getAttribute && e.target.getAttribute('data-cp-del');
      if (!code) return;
      api('/api/coupons', { method: 'POST', body: JSON.stringify({ del: code }) })
        .then(function (j) { ST.coupons = j.coupons || []; renderCoupons(); toast('العرض اتمسح'); })
        .catch(function (err) { toast('مش قادر أمسح: ' + err.message, true); });
    });
    if ($('inpDelivery') && $('btnSaveSettings')) {
      $('btnSaveSettings').addEventListener('click', function () {
        var v = Number($('inpDelivery').value) || 0;
        api('/api/settings', { method: 'POST', body: JSON.stringify({ deliveryFee: v }) })
          .then(function (j) { applySettings(j); toast('رسوم الدليفري: ' + money(j.deliveryFee) + ' ج.م'); })
          .catch(function (e) { toast('مش قادر أحفظ رسوم الدليفري: ' + e.message, true); });
      });
    }
  }

  /* ================================ init ================================== */
  function loadState() {
    return api('/api/state').then(function (d) {
      mergeOrders(d.orders || []);
      if (d.stats) ST.stats = d.stats;
      if (typeof d.receiving === 'boolean') applyRecvState(d.receiving, true);
      if (d.menuState) applyMenuStateFromServer(d.menuState);
      if (d.day) ST.day = d.day;
      if (d.settings) applySettings(d.settings);
      render();
    }).catch(function (e) {
      if (e && e.status === 401) { setToken(''); applyLockState(); }
      else setConn(false, 'السيرفر مش شغال — شغّل server.js');
    });
  }

  function init() {
    S.token = S.token || storedToken();
    syncSettingsUI();
    bindSettings();
    bindLock();
    bindMenuTab();
    bindDay();
    setRecvUI();
    tickClock();
    setInterval(tickClock, 1000);
    setInterval(function () { if (ST.receiving) renderLists(); }, 30000);

    $('btnStart').addEventListener('click', startReceiving);

    $('btnToggleRecv').addEventListener('click', function () {
      setReceivingOnServer(!(ST.open === true));
    });

    $('btnDemo').addEventListener('click', function () {
      api('/api/demo-order', { method: 'POST', body: '{}' })
        .then(function (r) { toast('أوردر تجريبي #' + r.number + ' جاي'); })
        .catch(function (e) { toast('السيرفر مش متاح: ' + e.message, true); });
    });

    $('btnTestPrint').addEventListener('click', testReceipt);

    document.addEventListener('keydown', function (e) {
      var o = ST.ringingId ? ST.orders[ST.ringingId] : null;
      if (!o || o.status !== 'pending' || !ST.receiving) return;
      var tag = (e.target && e.target.tagName) || '';
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;
      if (e.key === 'Enter') { e.preventDefault(); decide(o, 'accept'); }
      else if (e.key === 'Escape') { e.preventDefault(); askReject(o); }
    });

    document.addEventListener('visibilitychange', function () {
      if (!document.hidden && actx && actx.state === 'suspended') actx.resume();
    });

    applyLockState();

    // لو الصفحة اتفتحت والسيرفر شغال، نعرض الحالة حتى قبل ما يبدأ الاستقبال
    // (/api/state محمي بالتوكن — بنمرره من api() زي باقي طلبات الداشبورد)
    if (!isLocked()) {
      loadState();
      connect();
    } else {
      applyLockState();
    }
  }

  /* hooks للاختبار الآلي (مش بيأثر على الاستخدام العادي) */
  window.__loloDash = window.__loloDash || {};
  window.__loloDash.receiptHtml = receiptHtml;
  window.__loloDash.buildReceiptDoc = buildReceiptDoc;
  window.__loloDash.printReceipt = printReceipt;
  window.__loloDash.decide = decide;
  window.__loloDash.markReady = markReady;
  window.__loloDash.hashPass = hashPass;
  window.__loloDash.tryUnlock = tryUnlock;
  window.__loloDash.lockNow = lockNow;
  window.__loloDash.startReceiving = startReceiving;
  window.__loloDash.applyRecvState = applyRecvState;
  window.__loloDash.setReceivingOnServer = setReceivingOnServer;
  window.__loloDash.normOrder = normOrder;
  window.__loloDash.setTab = setTab;
  window.__loloDash.clearDay = clearDay;
  window.__loloDash.loadCloses = loadCloses;
  window.__loloDash.renderCloses = renderCloses;
  window.__loloDash.loadCustomers = loadCustomers;
  window.__loloDash.showOrderDetail = showOrderDetail;
  window.__loloDash.markOut = markOut;
  window.__loloDash.markDelivered = markDelivered;
  window.__loloDash.isPickupOrder = isPickupOrder;
  window.__loloDash.showCustomer = showCustomer;
  window.__loloDash.applyDay = applyDay;
  window.__loloDash.applySettings = applySettings;
  window.__loloDash.visibleOrders = visibleOrders;
  window.__loloDash.loadZonesTab = loadZonesTab;
  window.__loloDash.loadCoupons = loadCoupons;
  window.__loloDash.addCoupon = addCoupon;
  window.__loloDash.loadCodes = loadCodes;
  window.__loloDash.setMenuOff = setMenuOff;
  window.__loloDash.renderMenuTab = renderMenuTab;
  window.__loloDash.applyMenuEdits = applyMenuEdits;
  window.__loloDash.loadMenuEdits = loadMenuEdits;
  window.__loloDash.openAddItem = openAddItem;
  window.__loloDash.MENU = function () { return MENU; };
  window.__loloDash.S = function () { return S; };
  window.__loloDash.ST = ST;

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
