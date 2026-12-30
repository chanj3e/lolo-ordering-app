/* ==========================================================================
   تطبيق لولو — منطق الشاشات والسلة والأوردر
   ========================================================================== */
(function () {
  "use strict";

  var DATA = window.LOLO_MENU || { sections: [] };
  var CFG = window.LOLO_CONFIG || {};
  var $ = function (id) { return document.getElementById(id); };
  var SECTIONS = DATA.sections || [];

  var LS_CART = "lolo.cart.v1";
  var LS_ORDERS = "lolo.orders.v1";
  var LS_CUST = "lolo.customer.v1";
  var LS_ACCT = "lolo.account.v1";
  var LS_FAVS = "lolo.favs.v1";

  var S = {
    view: "menu",
    cart: [],
    orders: [],
    activeSection: null,
    poll: null,
    avail: null,
    off: { sections: {}, items: {}, updatedAt: null },   // المنيو المقفول من الداشبورد
    q: "",
    closed: false,        // المطعم قافل استقبال الأوردرات دلوقتي
    currentOrder: null,
    sheet: null,
    deliveryFee: 0,       // رسوم الدليفري (بتیجي من السيرفر: /api/config)
    zones: [],            // مناطق التوصيل وأسعارها (من الداشبورد)
    zone: null,           // المنطقة المختارة في الشيك أوت
    coupon: null,         // {code, discount}
    hoursOpen: true,
    hoursText: "",
    closedMessage: "",
    favourites: [],       // أصناف مفضلة (لوكال للضيف، وسيرفر للحساب)
    favOnly: false,       // فلتر «المفضلة» في المنيو
    acct: null,           // {token, phone, name} لو العميل عامل حساب
    serverOrders: null,   // أوردرات الحساب من السيرفر
    acctTab: "login"
  };

  /* ------------------------------ helpers ------------------------------ */
  function money(n) { return String(Math.round(n)) + " ج.م"; }
  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c];
    });
  }
  function digits(s) { return String(s || "").replace(/\D+/g, ""); }
  /* بحث عربي مرن: يشيل التطويل والتشكيل ويوحّد الألف والياء والتاء المربوطة،
     عشان «مسحب» تلاقي «مسحـب» و«تشيزي» تلاقي «تشيـزي». */
  function normAr(s) {
    return String(s == null ? "" : s)
      .replace(/[\u0640\u064B-\u065F\u0670\u06D6-\u06ED]/g, "")
      .replace(/[\u0623\u0625\u0622\u0671]/g, "\u0627")
      .replace(/\u0649/g, "\u064A")
      .replace(/\u0629/g, "\u0647")
      .replace(/\u0624/g, "\u0648")
      .replace(/\u0626/g, "\u064A")
      .toLowerCase();
  }
  function store(key, val) {
    try { localStorage.setItem(key, JSON.stringify(val)); } catch (e) {}
  }
  function load(key, fallback) {
    try {
      var raw = localStorage.getItem(key);
      if (!raw) return fallback;
      var v = JSON.parse(raw);
      return v == null ? fallback : v;
    } catch (e) { return fallback; }
  }
  function toast(msg) {
    var t = $("toast");
    t.textContent = msg;
    t.classList.add("is-on");
    clearTimeout(t._h);
    t._h = setTimeout(function () { t.classList.remove("is-on"); }, 2100);
  }

  /* --------------------------- خدمة مقفولة ------------------------------ */
  /* المطعم بيقفل الاستقبال من الداشبورد. التطبيق بيسأل السيرفر على الحالة
     أول ما يفتح وكل شوية، فبيوري «الخدمة مشغولة دلوقتي» ويمنع الطلب،
     ولما الاستقبال يرجع بيفتح لوحده من غير ما العميل يعمل حاجة. */
  function setOpenState(open, opts) {
    var wasClosed = S.closed;
    S.closed = !open;
    var bar = $("closedBar");
    if (bar) {
      bar.hidden = !S.closed;
      if (S.closed) {
        /* النص بييجي من السيرفر: «مقفول بره ساعات العمل» أو «الخدمة مشغولة» */
        var head = bar.querySelector("b");
        var sub = bar.querySelector("span");
        var msg = closedMsg();
        if (head) head.textContent = S.hoursOpen === false ? "المطعم مقفول دلوقتي" : "الخدمة مشغولة دلوقتي";
        if (sub) sub.textContent = (S.hoursOpen === false ? msg.replace(/^[^—]*—\s*/, "") : msg);
      }
      var h = S.closed ? (bar.offsetHeight || 0) : 0;
      document.documentElement.style.setProperty("--closed-h", h + "px");
    }
    document.body.classList.toggle("is-closed", S.closed);
    paintSheetClosed();
    if (S.view === "cart") renderCart();
    if (S.view === "checkout") renderCheckout();
    if (!(opts && opts.initial) && wasClosed !== S.closed) {
      toast(S.closed ? "المطعم وقف استقبال الأوردرات دلوقتي" : "الاستقبال رجع — تقدر تطلب تاني");
    }
  }

  function checkAvailability() {
    var headers = {};
    if (CFG.dashboardToken) headers["X-Lolo-Token"] = CFG.dashboardToken;
    fetch(apiUrl(CFG.receivingPath || "/api/receiving"), { headers: headers, cache: "no-store" })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (j) {
        if (!j) return;
        if (j.message) S.closedMessage = j.message;
        if (typeof j.hoursOpen === "boolean") S.hoursOpen = j.hoursOpen;
        if (j.hoursText) S.hoursText = j.hoursText;
        var openNow = typeof j.serviceOpen === "boolean" ? j.serviceOpen : j.receiving;
        if (typeof openNow !== "boolean") return;
        setOpenState(openNow);
      })
      .catch(function () { /* النت وقع أو السيرفر مقفول: نسيب آخر حالة زي ما هي */ });
  }

  /* رسوم الدليفري بتیجي من السيرفر (الداشبورد بيحددها) — بنقراها مرة وبنحدّثها مع البث */
  function applySettings(st) {
    if (!st || st.deliveryFee == null) return;
    var v = Number(st.deliveryFee) || 0;
    if (v === S.deliveryFee) return;
    S.deliveryFee = v;
    if (S.view === "cart") renderCart();
    if (S.view === "checkout") renderCheckout();
  }

  function loadConfig() {
    fetch(apiUrl("/api/config"), { cache: "no-store" })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (j) {
        if (!j) return;
        applySettings(j);
        if (typeof j.hoursOpen === "boolean") S.hoursOpen = j.hoursOpen;
        if (j.hoursText) S.hoursText = j.hoursText;
        if (j.closedMessage) S.closedMessage = j.closedMessage;
        if (typeof j.open === "boolean") setOpenState(j.open);
      })
      .catch(function () {});
  }

  function loadFavs() {
    S.favourites = load(LS_FAVS, []);
    if (S.acct && S.acct.favourites && S.acct.favourites.length) S.favourites = S.acct.favourites.slice();
  }

  function isFav(id) { return S.favourites.indexOf(id) !== -1; }

  function toggleFav(id) {
    if (isFav(id)) S.favourites = S.favourites.filter(function (x) { return x !== id; });
    else S.favourites.push(id);
    store(LS_FAVS, S.favourites);
    if (S.acct && S.acct.token) {
      fetch(apiUrl("/api/customer/favourites"), {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + S.acct.token },
        body: JSON.stringify({ favourites: S.favourites })
      }).catch(function () {});
    }
    renderMenu(S.q);
    renderChips();
    toast(isFav(id) ? "اتضاف للمفضلة" : "اتشال من المفضلة");
  }

  function loadZones() {
    fetch(apiUrl("/api/zones"), { cache: "no-store" })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (j) {
        if (!j || !j.zones) return;
        S.zones = j.zones;
        if (S.view === "checkout") renderCheckout();
      })
      .catch(function () {});
  }

  function zoneFee() {
    if (S.zone) return Number(S.zone.fee) || 0;
    return Number(S.deliveryFee) || 0;
  }
  function cartDiscount() {
    if (!S.coupon) return 0;
    return Math.min(cartSubtotal(), Number(S.coupon.discount) || 0);
  }
  function cartTotal() { return Math.max(0, cartSubtotal() - cartDiscount()) + zoneFee(); }

  function startAvailability() {
    checkAvailability();
    if (S.avail) clearInterval(S.avail);
    S.avail = setInterval(checkAvailability, CFG.availabilityPollMs || 20000);
    document.addEventListener("visibilitychange", function () {
      if (!document.hidden) checkAvailability();
    });
    window.addEventListener("online", checkAvailability);
  }

  /* لو الشيت مفتوح والحالة اتغيّرت، نحدّث زرار الإضافة على طول */
  function paintSheetClosed() {
    var b = $("addBtn");
    if (!b) return;
    if (S.closed) {
      b.disabled = true;
      b.textContent = "الخدمة مشغولة دلوقتي";
    } else {
      b.disabled = false;
      b.innerHTML = 'أضف للسلة <span id="addPrice"></span>';
      if (S.sheet && S.sheet.paint) S.sheet.paint();
    }
  }

  function closedMsg() {
    if (S.closedMessage) return S.closedMessage;
    if (!S.hoursOpen) return "المطعم مقفول دلوقتي — بنستقبل أوردرات من ١١ الصبح لـ ٣ الفجر.";
    return "الخدمة مشغولة دلوقتي — المطعم مش بيستقبل أوردرات دلوقتي. جرّب تاني بعد شوية.";
  }

  /* ------------------ تشغيل/إيقاف المنيو من الداشبورد -------------------- */
  /* الكاشير بيقفل قسم أو صنف من تاب «المنيو» في الداشبورد. القسم المقفول
     بيختفي خالص، والصنف المقفول بيفضل ظاهر مكتوب عليه «غير متاح» ومش بيتضاف.
     أي صنف مقفول بيطلع كمان من اختيارات الكومبو والزيادة. */
  var LS_MENU_STATE = "lolo.menuState.v1";

  function secOff(id) { return !!(S.off && S.off.sections && S.off.sections[id]); }
  function itemOff(id) { return !!(S.off && S.off.items && S.off.items[id]); }
  function isOff(sec, it) {
    return secOff((sec && sec.id) || "") || itemOff((it && it.id) || "") || !!(it && it.disabled);
  }

  function applyMenuState(st) {
    var before = JSON.stringify({ s: S.off.sections || {}, i: S.off.items || {} });
    S.off = {
      sections: (st && st.sections) || {},
      items: (st && st.items) || {},
      updatedAt: (st && st.updatedAt) || null
    };
    store(LS_MENU_STATE, S.off);
    var removed = pruneCart();
    if (before !== JSON.stringify({ s: S.off.sections, i: S.off.items })) {
      renderChips();
      renderMenu(S.q);
      if (S.view === "cart") renderCart();
      if (S.sheet && isOff(S.sheet.sec, S.sheet.it)) {
        closeSheet();
        toast("الصنف ده اتوقف دلوقتي");
      }
    }
    if (removed.length) toast("اتشال من السلة: " + removed.join("، ") + " — الصنف اتوقف");
  }

  /* أي حاجة في السلة اتوقف صنفها أو قسمها بتتشال، وأي إضافة كومبو اتوقفت بتتشال
     والسعر بيتحسب تاني */
  function pruneCart() {
    var removed = [];
    var before = S.cart.length;
    S.cart = S.cart.filter(function (l) {
      if (secOff(l.sectionId) || itemOff(l.itemId)) { removed.push(l.name); return false; }
      if (l.combo && l.combo.length) {
        l.combo = l.combo.filter(function (c) { return !(c.itemId && itemOff(c.itemId)); });
        var base = (typeof l.base === "number") ? l.base : l.unit;
        l.unit = base + comboSum(l.combo);
      }
      return true;
    });
    if (S.cart.length !== before) { store(LS_CART, S.cart); paintBadge(); }
    return removed;
  }

  function checkMenuState() {
    var headers = {};
    if (CFG.dashboardToken) headers["X-Lolo-Token"] = CFG.dashboardToken;
    fetch(apiUrl(CFG.menuStatePath || "/api/menu-state"), { headers: headers, cache: "no-store" })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (j) { if (j && (j.sections || j.items)) applyMenuState(j); })
      .catch(function () { /* أوفلاين: نكمل بآخر حالة متخزّنة */ });
  }

  function startMenuState() {
    S.off = load(LS_MENU_STATE, { sections: {}, items: {}, updatedAt: null });
    checkMenuState();
    if (S.menuTimer) clearInterval(S.menuTimer);
    S.menuTimer = setInterval(checkMenuState, CFG.menuStatePollMs || 20000);
    document.addEventListener("visibilitychange", function () {
      if (!document.hidden) checkMenuState();
    });
    window.addEventListener("online", checkMenuState);
    startLive();
  }

  /* اتصال لايف بالسيرفر (/api/menu-stream): بيبعت حالة المنيو والاستقبال بس —
     مفيش أوردرات ولا بيانات عملاء. لو الاتصال اتقطع، الـ EventSource بيرجع لوحده،
     ولو المتصفح مش سامح، البول كل ٢٠ ثانية شغال كخطة بديلة. */
  function startLive() {
    if (!CFG.menuStreamPath || typeof window.EventSource !== "function") return;
    if (S.live) { try { S.live.close(); } catch (e) {} }
    var es;
    try { es = new EventSource(apiUrl(CFG.menuStreamPath)); } catch (e) { return; }
    S.live = es;
    function apply(payload) {
      if (!payload) return;
      if (payload.menuState) applyMenuState(payload.menuState);
      if (payload.menuEdits) { if (applyMenuEdits(payload.menuEdits)) refreshMenuView(); }
      if (payload.settings) applySettings(payload.settings);
      if (typeof payload.receiving === "boolean") setOpenState(payload.receiving);
      else if (payload.receivingState && typeof payload.receivingState.receiving === "boolean") {
        setOpenState(payload.receivingState.receiving);
      }
    }
    es.addEventListener("hello", function (ev) {
      try { apply(JSON.parse(ev.data)); } catch (e) {}
    });
    es.addEventListener("menu", function (ev) {
      try {
        var j = JSON.parse(ev.data);
        applyMenuState(j);
        if (j && j.edits) { if (applyMenuEdits(j.edits)) refreshMenuView(); }
      } catch (e) {}
    });
    es.addEventListener("receiving", function (ev) {
      try {
        var j = JSON.parse(ev.data);
        if (typeof j.receiving === "boolean") setOpenState(j.receiving);
      } catch (e) {}
    });
    es.onmessage = function (ev) { try { apply(JSON.parse(ev.data)); } catch (e) {} };
    es.onerror = function () { /* هيحاول تاني لوحده */ };
  }

  /* ------------------------------ menu data ---------------------------- */
  /* --------- تعديلات المنيو اللي بتيجي من الداشبورد (أسعار وأصناف) --------- */
  /* /api/menu بيرجّع { prices: {"<itemId>|<label>": price}, items: [...] }
     بنطبقها على SECTIONS قبل الرسم، فالكارت وشاشة الصنف والسلة كلهم بيقروا السعر الجديد. */
  function applyMenuEdits(o) {
    if (!o) return false;
    var changed = false;
    var prices = o.prices || {};
    SECTIONS.forEach(function (sec) {
      (sec.items || []).forEach(function (it) {
        (it.variants || []).forEach(function (v) {
          var k = it.id + "|" + (v.label || "");
          if (prices[k] != null && Number(prices[k]) !== Number(v.price)) {
            v.price = Number(prices[k]);
            changed = true;
          }
        });
      });
    });
    /* أصناف كانت مضافة واتشالت من الداشبورد: بتختفي من التطبيق على طول */
    var keep = {};
    (o.items || []).forEach(function (ci) { keep[ci.id] = true; });
    SECTIONS.forEach(function (sec) {
      var before = (sec.items || []).length;
      sec.items = (sec.items || []).filter(function (it) { return !it.custom || keep[it.id]; });
      if (sec.items.length !== before) changed = true;
    });
    (o.items || []).forEach(function (ci) {
      var sec = sectionById(ci.sectionId);
      if (!sec) return;
      sec.items = sec.items || [];
      var found = null;
      for (var i = 0; i < sec.items.length; i++) if (sec.items[i].id === ci.id) found = sec.items[i];
      if (!found) {
        found = {
          id: ci.id,
          nameAr: ci.nameAr,
          nameEn: ci.nameEn || "",
          desc: ci.desc || "",
          badges: [],
          custom: true,
          photo: ci.photo || "",
          variants: [{ label: "", price: Number(ci.price) || 0, photo: ci.photo || "" }]
        };
        sec.items.push(found);
        changed = true;
      } else {
        /* السعر مبيتلمسش هنا — التعديل بييجي من قايمة الأسعار فوق (وإلا كان بيرجّعه) */
        if (found.nameAr !== ci.nameAr) { found.nameAr = ci.nameAr; changed = true; }
        if (found.desc !== (ci.desc || '')) { found.desc = ci.desc || ''; changed = true; }
        if (ci.photo && found.photo !== ci.photo) { found.photo = ci.photo; found.variants[0].photo = ci.photo; changed = true; }
      }
    });
    return changed;
  }

  function refreshMenuView() {
    if (S.sheet) return;               /* في شاشة صنف مفتوحة — منلخبطهاش */
    renderMenu(($("searchInput") || {}).value || "");
  }

  function loadMenuEdits() {
    return fetch(apiUrl("/api/menu")).then(function (r) { return r.json(); }).then(function (j) {
      if (applyMenuEdits(j)) refreshMenuView();
    }).catch(function () { /* من غير نت: المنيو الثابت شغال */ });
  }

  function sectionById(id) {
    for (var i = 0; i < SECTIONS.length; i++) if (SECTIONS[i].id === id) return SECTIONS[i];
    return null;
  }
  function variantsOf(it) {
    return (it.variants && it.variants.length) ? it.variants : [{ label: "", price: it.price || 0, photo: it.photo }];
  }
  function minPrice(it) {
    var v = variantsOf(it);
    var m = Infinity;
    v.forEach(function (x) { if (typeof x.price === "number") m = Math.min(m, x.price); });
    return isFinite(m) ? m : 0;
  }
  /* صنف من غير صورة: بنحط شكل محايد بدل مربع فاضي */
  var NO_PHOTO = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300"><rect width="400" height="300" fill="#f6efe7"/>' +
    '<circle cx="200" cy="132" r="58" fill="#ecdcc9"/><rect x="150" y="186" width="100" height="16" rx="8" fill="#e2cdb5"/>' +
    '<text x="200" y="246" text-anchor="middle" font-family="Tahoma" font-size="20" fill="#c99b6b">\u0644\u0648\u0644\u0648</text></svg>');

  function photoOf(it, vi) {
    var v = variantsOf(it);
    var x = v[vi || 0];
    return (x && x.photo) || it.photo || NO_PHOTO;
  }
  function isChicken(sec, it) {
    var ids = CFG.chickenSectionIds || [];
    if (sec && ids.indexOf(sec.id) !== -1) return true;
    var words = CFG.chickenWords || [];
    /* بنطبّع الاسم قبل المطابقة عشان «زنجـر» و«تشيـزي» يتعاملوا زي «زنجر» و«تشيزي» */
    var hay = normAr((it.nameAr || "") + " " + (it.nameEn || ""));
    for (var i = 0; i < words.length; i++) {
      var w = normAr(words[i]);
      if (w && hay.indexOf(w) !== -1) return true;
    }
    return false;
  }
  /* ------------------------- الكومبو بيظهر فين -------------------------- */
  /* قواعد صاحب المطعم:
     كتكوت / كيدز ميل = مفيش كومبو خالص (أصلاً معاه بطاطس وكولا)
     بطاطس = مفيش كومبو، بنعرض مشروب
     مشروبات = مفيش كومبو، بنعرض بطاطس
     ساندوتشات وأي حاجة تانية = الكومبو زي ما هو */
  function upsellKind(sec, it) {
    var r = CFG.upsellRules || {};
    var secId = (sec && sec.id) || "";
    var hay = normAr((it.nameAr || "") + " " + (it.nameEn || ""));
    function hit(list) {
      for (var i = 0; i < (list || []).length; i++) {
        var w = normAr(list[i]);
        if (w && hay.indexOf(w) !== -1) return true;
      }
      return false;
    }
    /* النوع هنا = اللي بنعرضه، مش نوع الصنف:
       صنف بطاطس → بنعرض مشروب (offerDrink)، صنف مشروب → بنعرض بطاطس (offerFries) */
    if ((r.noneSectionIds || []).indexOf(secId) !== -1 || hit(r.noneWords)) return "none";
    if ((r.friesSectionIds || []).indexOf(secId) !== -1 || hit(r.friesWords)) return "offerDrink";
    if ((r.drinkSectionIds || []).indexOf(secId) !== -1 || hit(r.drinkWords)) return "offerFries";
    return "combo";
  }
  function comboGroup(id) {
    var gs = (CFG.combo && CFG.combo.groups) || [];
    for (var i = 0; i < gs.length; i++) if (gs[i].id === id) return gs[i];
    return null;
  }

  /* نوع الكومبو على السطر: "" = كومبو عادي، "drink" = معاه مشروب، "fries" = معاه بطاطس.
     ده الاسم الوحيد اللي بيتخزن ويتطبع في السلة والريسيت والداشبورد.
     (قبل كده كان بيتخزن "offerDrink"/"offerFries" والسلة بتدور على "drink"/"fries"،
     فكانت العلامة بتطلع «كومبو» على طول.) */
  function comboKindOf(k) {
    var v = String(k == null ? "" : k).trim().toLowerCase().replace(/[\s_-]+/g, "");
    if (v === "drink" || v === "offerdrink") return "drink";
    if (v === "fries" || v === "offerfries") return "fries";
    return "";
  }
  /* كل اختيار في الكومبو (الكومبو المدفوع أو الزيادة «معاه مشروب/معاه بطاطس») بيتعرض
     سطر لوحدها تحت الصنف بالكمية: «1 × بيج كولا» — من غير سعر، نفس شكل الريسيت
     وكارت الكاشير، عشان المطبخ يقرأ الأوردر كقايمة تحضير. */
  function comboKids(l) {
    return (l.combo || []).map(function (c) {
      return { qty: Math.max(1, Number(c.qty) || 1), name: c.name };
    }).filter(function (c) { return c.name; });
  }

  function allItems() {
    var out = [];
    SECTIONS.forEach(function (sec) {
      (sec.items || []).forEach(function (it) { out.push({ sec: sec, it: it }); });
    });
    return out;
  }

  /* ------------------------------ cart --------------------------------- */
  function cartCount() {
    return S.cart.reduce(function (a, l) { return a + l.qty; }, 0);
  }
  function cartSubtotal() {
    return S.cart.reduce(function (a, l) { return a + l.unit * l.qty; }, 0);
  }
  function saveCart() { store(LS_CART, S.cart); paintBadge(); }

  function comboSum(combo) {
    return (combo || []).reduce(function (a, c) { return a + (c.price || 0) * (c.qty || 1); }, 0);
  }
  function lineKey(l) {
    return [l.itemId, l.variant, l.spicy, l.opt,
      (l.combo || []).map(function (c) { return c.id; }).sort().join("+"), l.notes || ""].join("|");
  }
  function addLine(line) {
    var key = lineKey(line);
    for (var i = 0; i < S.cart.length; i++) {
      if (S.cart[i].key === key) { S.cart[i].qty += line.qty; saveCart(); return; }
    }
    line.key = key;
    S.cart.push(line);
    saveCart();
  }
  function bumpLine(key, d) {
    for (var i = 0; i < S.cart.length; i++) {
      if (S.cart[i].key !== key) continue;
      S.cart[i].qty += d;
      if (S.cart[i].qty <= 0) S.cart.splice(i, 1);
      break;
    }
    saveCart();
    renderCart();
  }
  function paintBadge() {
    var b = $("cartBadge");
    var n = cartCount();
    if (n > 0) { b.hidden = false; b.textContent = n > 9 ? "9+" : String(n); }
    else b.hidden = true;
  }

  /* ------------------------------ views -------------------------------- */
  function switchView(name, opts) {
    S.view = name;
    var views = document.querySelectorAll(".view");
    for (var i = 0; i < views.length; i++) views[i].classList.remove("is-active");
    var target = $("view-" + name);
    if (target) {
      // restart the entry animation
      target.classList.remove("is-active");
      void target.offsetWidth;
      target.classList.add("is-active");
    }
    var tabs = document.querySelectorAll(".tab");
    for (var j = 0; j < tabs.length; j++) {
      tabs[j].classList.toggle("is-active", tabs[j].getAttribute("data-view") === name);
    }
    if (!opts || !opts.keepScroll) window.scrollTo({ top: 0, behavior: "instant" in window ? "instant" : "auto" });
    if (name !== "status") stopPoll();
    if (name === "menu") syncChipsToScroll();
    if (name === "cart") renderCart();
    if (name === "orders") renderOrders();
    if (name === "checkout") renderCheckout();
  }

  /* ------------------------------ menu render -------------------------- */
  function renderChips() {
    var box = $("chips");
    box.innerHTML = "";
    if (S.favourites.length) {
      var fb = document.createElement("button");
      fb.type = "button";
      fb.className = "chip fav-chip" + (S.favOnly ? " is-on" : "");
      fb.textContent = "♥ المفضلة";
      fb.addEventListener("click", function () {
        S.favOnly = !S.favOnly;
        renderChips();
        renderMenu(S.q);
      });
      box.appendChild(fb);
    }
    SECTIONS.forEach(function (sec) {
      if (secOff(sec.id)) return;
      var b = document.createElement("button");
      b.type = "button";
      b.className = "chip";
      b.setAttribute("data-sec", sec.id);
      b.textContent = sec.headingAr || sec.headingEn || sec.id;
      b.addEventListener("click", function () { goToSection(sec.id); });
      box.appendChild(b);
    });
    setActiveChip(SECTIONS.length ? SECTIONS[0].id : null);
  }
  function setActiveChip(id) {
    S.activeSection = id;
    var box = $("chips");
    var chips = box.children;
    var on = null;
    for (var i = 0; i < chips.length; i++) {
      var hit = chips[i].getAttribute("data-sec") === id;
      chips[i].classList.toggle("is-on", hit);
      if (hit) on = chips[i];
    }
    /* التاب النشط يفضل ظاهر في شريط التابات (بفرق المسافات، عشان RTL) */
    if (on) {
      var br = box.getBoundingClientRect();
      var r = on.getBoundingClientRect();
      var d = 0;
      if (r.left < br.left) d = r.left - br.left - 16;
      else if (r.right > br.right) d = r.right - br.right + 16;
      if (d) box.scrollBy({ left: d, behavior: "smooth" });
    }
  }

  /* ------------------- التاب والتمرير يفضلوا في نفس الخط ------------------- */
  /* التاب اللي فوق يتبع السكشن اللي العميل واقف عليه، والدوسة على تاب بتنزّل
     للسكشن. عشان الدوسة ما تتخانقش مع التمرير: بعد الدوسة بنمسك التاب المطلوب
     لحد ما السكشن يوصل مكانه، وبعدها التتبع التلقائي بيرجع يشتغل عادي. */
  var chipTap = null;
  var chipRaf = 0;

  function stickyTopPx() {
    var bar = $("appbar");
    var mt = document.querySelector(".menu-top");
    var h = (bar ? bar.getBoundingClientRect().height : 64) + (mt ? mt.getBoundingClientRect().height : 118);
    return h + 8;
  }
  function sectionTopY(secId) {
    var el = document.getElementById("sec-" + secId);
    if (!el) return null;
    return Math.max(0, el.getBoundingClientRect().top + window.scrollY - stickyTopPx());
  }
  function stopChipFix() {
    if (S.chipFix) { clearInterval(S.chipFix); S.chipFix = null; }
  }
  function goToSection(secId) {
    setActiveChip(secId);
    if (!document.getElementById("sec-" + secId)) return;
    chipTap = { id: secId, until: Date.now() + 5000 };
    window.scrollTo({ top: sectionTopY(secId), behavior: "smooth" });
    /* الصور بتتحمّل والصفحة بتطول وهي بتنزل، فالتمرير الناعم بيوصل قصير.
       فبعد ما يهدى، بنقيس ونصحّح فورًا لحد ما السكشن يستقر في مكانه بالظبط. */
    stopChipFix();
    var tries = 0, lastY = -1, idle = 0, good = 0, docH0 = document.documentElement.scrollHeight;
    S.chipFix = setInterval(function () {
      tries++;
      var el = document.getElementById("sec-" + secId);
      if (!el || tries > 40) { stopChipFix(); chipTap = null; return; }
      /* لو الصفحة طالت أو قصرت (صور/خطوط لسه بتحمّل) نبدأ العد من الأول */
      if (document.documentElement.scrollHeight !== docH0) {
        docH0 = document.documentElement.scrollHeight;
        good = 0;
        lastY = -1;
      }
      var y = Math.round(window.scrollY);
      if (y === lastY) idle++; else { idle = 0; lastY = y; }
      if (idle < 2) { good = 0; return; } /* لسه بيتحرك — مانلمسش */
      var off = el.getBoundingClientRect().top - stickyTopPx();
      if (Math.abs(off) <= 24) {
        good++;
        if (good >= 8) { stopChipFix(); chipTap = null; } /* ثابت ~1.2 ثانية = وصلنا */
        return;
      }
      good = 0;
      window.scrollTo({ top: sectionTopY(secId) });
      lastY = -1;
      idle = 0;
    }, 150);
  }
  function syncChipsToScroll() {
    if (S.view !== "menu") return;
    var secs = document.querySelectorAll("#menuBody .sec");
    if (!secs.length) return;
    /* سماحية ٥٦ بكسل: السكشن بيتحسب «الحالي» أول ما يقرّب من خط القراية،
       مش لازم يبقى فوقه بالظبط */
    var bound = stickyTopPx() + 56;

    if (chipTap) {
      var t = document.getElementById("sec-" + chipTap.id);
      var settled = t && Math.abs(t.getBoundingClientRect().top - bound) < 80;
      if (settled || Date.now() > chipTap.until) chipTap = null;
      else return; /* الدوسة لسه بتنزّل — مانغيّرش التاب في النص */
    }

    var current = secs[0].id;
    for (var i = 0; i < secs.length; i++) {
      if (secs[i].getBoundingClientRect().top <= bound) current = secs[i].id;
    }
    if (window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 6) {
      current = secs[secs.length - 1].id;
    }
    var id = current.replace(/^sec-/, "");
    if (id !== S.activeSection) setActiveChip(id);
  }
  function onMenuScroll() {
    if (chipRaf) return;
    chipRaf = requestAnimationFrame(function () { chipRaf = 0; syncChipsToScroll(); });
  }
  function renderMenu(filter) {
    var q = normAr(String(filter || "").trim());
    S.q = filter || "";
    var body = $("menuBody");
    body.innerHTML = "";
    var shown = 0;
    SECTIONS.forEach(function (sec) {
      if (secOff(sec.id)) return;
      var items = (sec.items || []).filter(function (it) {
        if (S.favOnly && !isFav(it.id)) return false;
        if (!q) return true;
        return normAr((it.nameAr || "") + " " + (it.nameEn || "") + " " + (it.desc || "")).indexOf(q) !== -1;
      }).filter(function (it) {
        /* لو hideOffItems مفعّل، الصنف المقفول يختفي بدل ما يتعلّم «غير متاح» */
        return !(isOff(sec, it) && CFG.hideOffItems);
      });
      if (!items.length) return;
      shown += items.length;
      var wrap = document.createElement("section");
      wrap.className = "sec";
      wrap.id = "sec-" + sec.id;
      var head = document.createElement("div");
      head.className = "sec-head";
      head.innerHTML = "<h2>" + esc(sec.headingAr || sec.headingEn) + "</h2><span>" + items.length + " صنف</span>";
      wrap.appendChild(head);
      var grid = document.createElement("div");
      grid.className = "grid";
      items.forEach(function (it) {
        var card = document.createElement("button");
        card.type = "button";
        card.className = "card-item";
        var v = variantsOf(it);
        var off = isOff(sec, it);
        var badge = "";
        var badgeOff = false;
        if (off) { badge = "غير متاح"; badgeOff = true; }
        else if (it.badges && it.badges.length) {
          badge = it.badges.indexOf("spicy") !== -1 ? "حراق" : String(it.badges[0]);
        }
        card.innerHTML =
          '<div class="ph"><img loading="lazy" decoding="async" alt="" src="' + photoOf(it, 0) + '">' +
          '<span class="heart' + (isFav(it.id) ? " on" : "") + '" data-fav="' + esc(it.id) + '" role="button" aria-label="مفضلة">♥</span>' +
          (badge ? '<span class="badge' + (badgeOff ? " off" : "") + '">' + esc(badge) + "</span>" : "") + "</div>" +
          '<div class="body"><h3>' + esc(it.nameAr || it.nameEn) + "</h3>" +
          "<p>" + esc(it.desc || "") + "</p>" +
          '<div class="price"><span>' +
          (v.length > 1 ? "<i>يبدأ من</i> " : "") + "<b>" + money(minPrice(it)) + "</b></span>" +
          '<span class="add-dot">+</span></div></div>';
        var heart = card.querySelector(".heart");
        if (heart) heart.addEventListener("click", function (ev) {
          ev.stopPropagation();
          ev.preventDefault();
          toggleFav(it.id);
        });
        if (off) {
          card.classList.add("is-off");
          card.addEventListener("click", function () { toast("الصنف ده غير متاح دلوقتي"); });
        } else {
          card.addEventListener("click", function () { openSheet(sec, it); });
        }
        grid.appendChild(card);
      });
      wrap.appendChild(grid);
      body.appendChild(wrap);
    });
    if (!shown) {
      var e = document.createElement("div");
      e.className = "empty-state";
      e.innerHTML = "<b>مفيش صنف بالاسم ده</b>جرّب كلمة تانية.";
      body.appendChild(e);
    }
    chipTap = null;
    syncChipsToScroll();
  }

  /* ------------------------------ item sheet --------------------------- */
  function openSheet(sec, it) {
    if (isOff(sec, it)) { toast("الصنف ده غير متاح دلوقتي"); return; }
    var v = variantsOf(it);
    var st = {
      sec: sec, it: it, vi: 0, spicy: "", opt: "", combo: {}, qty: 1, notes: ""
    };
    /* الشاشة بتفتح على أرخص مقاس — نفس السعر اللي على الكارت */
    var cheap = 0, cheapP = Infinity;
    v.forEach(function (x, i) {
      var pr = Number(x.price);
      if (isFinite(pr) && pr < cheapP) { cheapP = pr; cheap = i; }
    });
    st.vi = cheap;
    S.sheet = st;

    var scroll = $("sheetScroll");
    var spicyNeeded = !it.noSpicy && isChicken(sec, it);
    var hasOptions = !!(it.options && it.options.choices && it.options.choices.length);
    var html = "";

    html += '<div class="sheet-hero"><img id="sheetImg" alt="" src="' + photoOf(it, st.vi) + '">' +
      '<button class="sheet-close" type="button" id="sheetClose" aria-label="قفل">✕</button></div>';

    html += '<div class="sheet-body">';
    html += "<h2>" + esc(it.nameAr || it.nameEn) + "</h2>";
    if (it.desc) html += '<p class="desc">' + esc(it.desc) + "</p>";

    if (v.length > 1) {
      html += '<div class="block"><div class="block-title">الحجم <span class="req">اختار واحد</span></div><div class="seg sizes" id="segSize">';
      v.forEach(function (x, i) {
        html += '<button type="button" data-i="' + i + '" class="' + (i === st.vi ? "is-on" : "") + '">' +
          esc(x.label || "عادي") + "<small>" + money(x.price) + "</small></button>";
      });
      html += "</div></div>";
    }

    if (spicyNeeded) {
      html += '<div class="block"><div class="block-title">' + esc(CFG.spicyQuestion || "حراقة ولا عادية؟") +
        ' <span class="req">مطلوب</span></div><div class="spicy" id="spicyBox">';
      (CFG.spicyChoices || ["عادية", "حراقة"]).forEach(function (c, i) {
        html += '<button type="button" data-c="' + esc(c) + '">' + esc(c) +
          "<small>" + (i === 0 ? "من غير شطة" : "شطة زيادة") + "</small></button>";
      });
      html += "</div></div>";
    }

    if (hasOptions) {
      html += '<div class="block"><div class="block-title">' + esc(it.options.label || "اختار") +
        ' <span class="req">مطلوب</span></div><div class="opts" id="optBox">';
      it.options.choices.forEach(function (c) {
        html += '<button type="button" class="opt" data-o="' + esc(c.label) + '">' + esc(c.label) + "</button>";
      });
      html += "</div></div>";
    }

    function optAvailable(o) { return !(o.itemId && itemOff(o.itemId)); }
    function optBtn(g, o) {
      /* nameAr للعرض جوه شاشة الصنف، و printAr للطلب والطبع
         (زي «عادي» اللي بتتطبع «بطاطس عادي» عشان تبقى مفهومة لوحدها) */
      return '<button type="button" class="opt" data-g="' + esc(g.id) + '" data-oid="' + esc(o.id) +
        '" data-name="' + esc(o.nameAr) + '" data-print="' + esc(o.printAr || o.nameAr) +
        '" data-price="' + o.price + '">' +
        esc(o.nameAr) + " <em>+" + money(o.price) + "</em></button>";
    }

    var upsell = upsellKind(sec, it);
    st.upsell = upsell;
    if (upsell === "combo") {
      var groups = ((CFG.combo && CFG.combo.groups) || []).map(function (g) {
        return { id: g.id, nameAr: g.nameAr, options: (g.options || []).filter(optAvailable) };
      }).filter(function (g) { return g.options.length; });
      if (groups.length) {
        html += '<div class="block"><div class="block-title">' + esc(CFG.combo.label || "كومبو") +
          " <small>" + esc(CFG.combo.hint || "اختياري") + "</small></div>";
        groups.forEach(function (g) {
          html += '<div class="combo-group"><div class="glabel">' + esc(g.nameAr) + "</div><div class=\"opts\" data-group=\"" + esc(g.id) + "\">";
          g.options.forEach(function (o) { html += optBtn(g, o); });
          html += "</div></div>";
        });
        html += "</div>";
      }
    } else if (upsell === "offerDrink" || upsell === "offerFries") {
      /* الصنف نفسه بطاطس أو مشروب: مفيش كومبو، بنعرض الناقص بس */
      var ogRaw = comboGroup(upsell === "offerDrink" ? "drink" : "fries");
      var og = ogRaw ? { id: ogRaw.id, nameAr: ogRaw.nameAr, options: (ogRaw.options || []).filter(optAvailable) } : null;
      if (og && og.options.length) {
        html += '<div class="block"><div class="block-title">' +
          (upsell === "offerDrink" ? "تحب مع الطلب مشروب؟" : "تحب مع الطلب بطاطس؟") +
          " <small>اختياري</small></div>" +
          '<div class="combo-group"><div class="opts" data-group="' + esc(og.id) + '">';
        og.options.forEach(function (o) { html += optBtn(og, o); });
        html += "</div></div></div>";
      }
    }

    var notesTitle = it.notesRequired
      ? esc(it.notesLabel || "ملاحظات") + ' <span class="req">مطلوب</span>'
      : 'ملاحظات <small>اختياري</small>';
    html += '<div class="block"><div class="block-title">' + notesTitle + '</div>' +
      '<input class="notes-input" id="itemNotes" type="text" placeholder="' + esc(it.notesHint || "مثال: من غير مخلل") + '" maxlength="120"></div>';
    html += '<div style="height:12px"></div></div>';

    scroll.innerHTML = html;
    scroll.scrollTop = 0;

    var foot = $("sheetFoot");
    foot.innerHTML = '<div class="stepper"><button type="button" id="qMinus" aria-label="أقل">−</button>' +
      '<span id="qVal">1</span><button type="button" id="qPlus" aria-label="أكتر">+</button></div>' +
      '<button class="btn btn-primary" type="button" id="addBtn"' + (S.closed ? " disabled" : "") + ">" +
      (S.closed ? "الخدمة مشغولة دلوقتي" : 'أضف للسلة <span id="addPrice"></span>') + "</button>";

    function unitPrice() {
      var p = variantsOf(st.it)[st.vi].price || 0;
      Object.keys(st.combo).forEach(function (k) { p += st.combo[k].price; });
      return p;
    }
    function paintPrice() {
      var ap = $("addPrice");
      if (ap) ap.textContent = "· " + money(unitPrice() * st.qty);
    }

    // size
    var seg = $("segSize");
    if (seg) {
      seg.addEventListener("click", function (ev) {
        var b = ev.target.closest("button[data-i]");
        if (!b) return;
        st.vi = Number(b.getAttribute("data-i"));
        Array.prototype.forEach.call(seg.children, function (c) { c.classList.toggle("is-on", c === b); });
        $("sheetImg").src = photoOf(st.it, st.vi);
        paintPrice();
      });
    }
    // spicy
    var spicyBox = $("spicyBox");
    if (spicyBox) {
      spicyBox.addEventListener("click", function (ev) {
        var b = ev.target.closest("button[data-c]");
        if (!b) return;
        st.spicy = b.getAttribute("data-c");
        Array.prototype.forEach.call(spicyBox.children, function (c) { c.classList.toggle("is-on", c === b); });
        spicyBox.classList.remove("miss");
      });
    }
    // item options (kids drink)
    var optBox = $("optBox");
    if (optBox) {
      optBox.addEventListener("click", function (ev) {
        var b = ev.target.closest("button[data-o]");
        if (!b) return;
        st.opt = b.getAttribute("data-o");
        Array.prototype.forEach.call(optBox.children, function (c) { c.classList.toggle("is-on", c === b); });
      });
    }
    // qty
    $("qMinus").addEventListener("click", function () {
      st.qty = Math.max(1, st.qty - 1); $("qVal").textContent = st.qty; paintPrice();
    });
    $("qPlus").addEventListener("click", function () {
      st.qty = Math.min(20, st.qty + 1); $("qVal").textContent = st.qty; paintPrice();
    });
    // add
    $("addBtn").addEventListener("click", function () {
      if (S.closed) {
        toast("الخدمة مشغولة دلوقتي — مش بنقبل أوردرات دلوقتي");
        return;
      }
      if (spicyNeeded && !st.spicy) {
        spicyBox.classList.add("miss");
        toast("اختار حراقة ولا عادية الأول");
        spicyBox.scrollIntoView({ block: "center", behavior: "smooth" });
        return;
      }
      if (hasOptions && !st.opt) {
        toast("اختار " + (it.options.label || "الاختيار"));
        optBox.scrollIntoView({ block: "center", behavior: "smooth" });
        return;
      }
      var noteVal = ($("itemNotes") && $("itemNotes").value.trim()) || "";
      if (it.notesRequired && !noteVal) {
        toast(it.notesLabel || "اكتب التفاصيل الأول");
        var nf = $("itemNotes");
        if (nf) nf.focus();
        return;
      }
      var combo = Object.keys(st.combo).map(function (k) { return st.combo[k]; });
      var unit = unitPrice();
      addLine({
        itemId: st.it.id,
        sectionId: st.sec.id,
        name: st.it.nameAr || st.it.nameEn,
        variant: variantsOf(st.it)[st.vi].label || "",
        spicy: st.spicy,
        opt: st.opt,
        combo: combo,
        comboKind: comboKindOf(st.upsell),
        notes: noteVal,
        qty: st.qty,
        base: variantsOf(st.it)[st.vi].price || 0,
        unit: unit,
        photo: photoOf(st.it, st.vi)
      });
      closeSheet();
      toast("اتضاف للسلة");
    });

    st.paint = paintPrice;
    S.sheet = st;
    paintPrice();
    var root = $("sheetRoot");
    root.classList.add("is-open");
    root.setAttribute("aria-hidden", "false");
    document.body.style.overflow = "hidden";
  }

  function closeSheet() {
    var root = $("sheetRoot");
    root.classList.remove("is-open");
    root.setAttribute("aria-hidden", "true");
    document.body.style.overflow = "";
    S.sheet = null;
  }

  /* ------------------------------ cart render -------------------------- */
  function renderCart() {
    var body = $("cartBody");
    if (!S.cart.length) {
      body.innerHTML = '<div class="empty-state"><b>السلة فاضية</b>اختار من المنيو وابدأ أوردرك.</div>';
      return;
    }
    var html = "";
    S.cart.forEach(function (l) {
      var opts = [];
      if (l.variant) opts.push(esc(l.variant));
      if (l.spicy) opts.push("<b>" + esc(l.spicy) + "</b>");
      if (l.opt) opts.push(esc(l.opt));
      var kids = comboKids(l).map(function (k) {
        return '<div class="combo-kid"><b>' + k.qty + " ×</b> " + esc(k.name) + "</div>";
      }).join("");
      html += '<div class="cart-line" data-key="' + esc(l.key) + '">' +
        '<img class="thumb" alt="" src="' + l.photo + '">' +
        '<div class="info"><h3>' + esc(l.name) + "</h3>" +
        (opts.length ? '<div class="opts">' + opts.join(" · ") + "</div>" : "") +
        kids +
        (l.notes ? '<div class="combo-sub">📝 ' + esc(l.notes) + "</div>" : "") +
        '<div class="line-foot">' +
        '<div class="stepper"><button type="button" data-act="minus">−</button><span>' + l.qty + "</span>" +
        '<button type="button" data-act="plus">+</button></div>' +
        '<span class="line-total">' + money(l.unit * l.qty) + "</span>" +
        "</div></div></div>";
    });
    html += '<div class="summary">' +
      '<div class="row"><span>الأصناف (' + cartCount() + ")</span><span>" + money(cartSubtotal()) + "</span></div>" +
      (cartDiscount() ? '<div class="row"><span>خصم ' + esc(S.coupon.code) + "</span><span>-" + money(cartDiscount()) + "</span></div>" : "") +
      '<div class="row"><span>الدليفري' + (S.zone ? " — " + esc(S.zone.name) : "") + "</span><span>" + (zoneFee() ? money(zoneFee()) : "يتحدد بعد العنوان") + "</span></div>" +
      '<div class="row total"><span>الإجمالي</span><b>' + money(cartTotal()) + "</b></div></div>" +
      '<div class="coupon-row"><input id="couponInput" type="text" placeholder="كود خصم (لو معاك)" value="' + esc(S.coupon ? S.coupon.code : "") + '" autocomplete="off">' +
      '<button type="button" id="couponBtn">' + (S.coupon ? "شيل" : "تطبيق") + "</button></div>" +
      '<button class="btn btn-primary btn-block" type="button" id="toCheckout"' + (S.closed ? " disabled" : "") + ">" +
      (S.closed ? "الخدمة مشغولة دلوقتي" : "كمّل الأوردر") + "</button>" +
      (S.closed
        ? '<p class="hint closed-hint">المطعم مش بيستقبل أوردرات دلوقتي. سلة أوردرك محفوظة — جرّب تاني بعد شوية.</p>'
        : '<p class="hint">' + (S.deliveryFee ? 'الدليفري ' + money(S.deliveryFee) + ' · ' : '') + 'هتختار طريقة الدفع بعد ما تبعت</p>');
    body.innerHTML = html;
    var cb = $("couponBtn");
    if (cb) cb.addEventListener("click", function () {
      if (S.coupon) { S.coupon = null; renderCart(); return; }
      var inp = $("couponInput");
      var code = (inp && inp.value || "").trim();
      if (!code) { toast("اكتب الكود الأول"); return; }
      cb.disabled = true;
      fetch(apiUrl("/api/coupon/check"), {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code: code, subtotal: cartSubtotal() })
      }).then(function (r) { return r.json(); }).then(function (j) {
        cb.disabled = false;
        if (j && j.ok) {
          S.coupon = { code: j.code, discount: j.discount };
          toast("تم — خصم " + money(j.discount));
          renderCart();
        } else {
          toast((j && j.message) || "الكود مش شغال");
        }
      }).catch(function () { cb.disabled = false; toast("مش قادرين نتحقق من الكود دلوقتي"); });
    });
  }

  /* ------------------------------ checkout ----------------------------- */
  function renderCheckout() {
    if (!S.cart.length) { switchView("menu"); return; }
    var cust = load(LS_CUST, {});
    if (cust.name) $("coName").value = cust.name;
    if (cust.phone) $("coPhone").value = cust.phone;
    if (cust.address) $("coAddr").value = cust.address;

    renderZoneBlock();
    var mini = $("orderMini");
    var html = "";
    S.cart.forEach(function (l) {
      var t = l.name + (l.variant ? " (" + l.variant + ")" : "") + (l.spicy ? " · " + l.spicy : "");
      html += '<div class="line"><b>' + l.qty + " × " + esc(t) + "</b><span>" + money(l.unit * l.qty) + "</span></div>";
    });
    if (cartDiscount()) html += '<div class="line"><span>خصم ' + esc(S.coupon.code) + "</span><span>-" + money(cartDiscount()) + "</span></div>";
    html += '<div class="line"><span>الدليفري' + (S.zone ? " — " + esc(S.zone.name) : "") + "</span><span>" + (zoneFee() ? money(zoneFee()) : "—") + "</span></div>";
    html += '<div class="line total"><span>الإجمالي</span><b>' + money(cartTotal()) + "</b></div>";
    mini.innerHTML = html;
    $("coErr").hidden = true;
    applyClosedToCheckout();
  }

  /* --------- منطقة التوصيل: العميل بيختار منطقة، وسعرها بيحدد الدليفري --------- */
  function renderZoneBlock() {
    var addr = $("coAddr");
    if (!addr) return;
    var field = addr.closest("label");
    var wrap = $("coZoneWrap");
    if (!wrap) {
      wrap = document.createElement("div");
      wrap.id = "coZoneWrap";
      wrap.className = "card form-card";
      if (field && field.parentNode) field.parentNode.insertBefore(wrap, field.nextSibling);
    }
    if (!S.zones.length) {
      wrap.innerHTML = '<div class="hint">بنجيب مناطق التوصيل…</div>';
      return;
    }
    var opts = '<option value="">اختار منطقتك</option>';
    S.zones.forEach(function (z) {
      opts += '<option value="' + esc(z.id) + '"' + (S.zone && S.zone.id === z.id ? " selected" : "") + ">" +
        esc(z.name) + " — " + money(z.fee) + "</option>";
    });
    var saved = (S.acct && S.acct.addresses) || [];
    var savedHtml = "";
    if (saved.length) {
      savedHtml = '<div class="addr-chips">' + saved.map(function (a, i) {
        return '<button type="button" class="addr-chip" data-addr="' + i + '">' + esc(a) + "</button>";
      }).join("") + "</div>";
    }
    wrap.innerHTML =
      '<label class="field"><span>المنطقة <i>*</i></span><select id="coZone">' + opts + "</select></label>" +
      '<div class="hint" id="coZoneFee">' + (S.zone ? "الدليفري " + money(S.zone.fee) : "اختار المنطقة عشان نعرف الدليفري") + "</div>" +
      '<div class="addr-actions"><button type="button" class="link-btn" id="coGeo">استخدم موقعي الحالي</button>' +
      (S.geo ? '<span class="geo-ok">تم تحديد موقعك ✓</span>' : "") + "</div>" +
      savedHtml;

    var sel = $("coZone");
    if (sel) sel.addEventListener("change", function () {
      var id = sel.value;
      S.zone = null;
      S.zones.forEach(function (z) { if (z.id === id) S.zone = z; });
      var feeEl = $("coZoneFee");
      if (feeEl) feeEl.textContent = S.zone ? "الدليفري " + money(S.zone.fee) : "اختار المنطقة عشان نعرف الدليفري";
      renderCheckout();
    });
    var geo = $("coGeo");
    if (geo) geo.addEventListener("click", pickGeo);
    Array.prototype.forEach.call(wrap.querySelectorAll("[data-addr]"), function (b) {
      b.addEventListener("click", function () {
        var a = saved[Number(b.getAttribute("data-addr"))];
        if (a) addr.value = a;
      });
    });
  }

  function pickGeo() {
    if (!navigator.geolocation) { toast("موبايلك مش بيدعم تحديد الموقع"); return; }
    toast("بنجيب موقعك…");
    navigator.geolocation.getCurrentPosition(function (pos) {
      S.geo = { lat: Math.round(pos.coords.latitude * 1e6) / 1e6, lng: Math.round(pos.coords.longitude * 1e6) / 1e6 };
      toast("تم تحديد موقعك — هيتبعت مع الأوردر");
      renderCheckout();
    }, function () {
      toast("مش قادرين نجيب موقعك — اكتب العنوان بالتفصيل");
    }, { enableHighAccuracy: true, timeout: 12000, maximumAge: 60000 });
  }

  /* زرار الإرسال في الشيك أوت بيتقفل لما المطعم يقفل الاستقبال */
  function applyClosedToCheckout() {
    var btn = $("coSend");
    if (!btn) return;
    if (S.closed) {
      btn.disabled = true;
      btn.textContent = "الخدمة مشغولة دلوقتي";
      $("coHint").textContent = "المطعم مش بيستقبل أوردرات دلوقتي — سلة أوردرك محفوظة، جرّب تاني بعد شوية.";
    } else {
      btn.disabled = false;
      btn.textContent = "ابعت الأوردر";
      $("coHint").textContent = "هتختار طريقة الدفع بعد ما الأوردر يتبعت.";
    }
  }

  function orderLines() {
    return S.cart.map(function (l) {
      return {
        itemId: l.itemId,
        name: l.name,
        variant: l.variant || "",
        opt: l.spicy || l.opt || "",
        meal: false,
        combo: (l.combo || []).map(function (c) { return { name: c.name, qty: c.qty, price: c.price }; }),
        comboKind: l.comboKind || "",
        extras: [],
        notes: l.notes || "",
        qty: l.qty,
        price: l.unit
      };
    });
  }

  function apiUrl(path) {
    var base = String(CFG.dashboardUrl || "").replace(/\/+$/, "");
    return base + path;
  }

  function sendOrder(payload) {
    var ctrl = new AbortController();
    var timer = setTimeout(function () { ctrl.abort(); }, 12000);
    var headers = { "Content-Type": "application/json" };
    if (CFG.dashboardToken) headers["X-Lolo-Token"] = CFG.dashboardToken;
    return fetch(apiUrl(CFG.ordersPath || "/api/orders"), {
      method: "POST",
      headers: headers,
      body: JSON.stringify(payload),
      signal: ctrl.signal
    }).then(function (r) {
      clearTimeout(timer);
      return r.json().catch(function () { return {}; }).then(function (j) {
        if (!r.ok) {
          var err = new Error((j && j.message) || ("server " + r.status));
          err.code = (j && j.code) || "";
          err.status = r.status;
          throw err;
        }
        if (!j || !j.ok) throw new Error("bad response");
        return j;
      });
    });
  }

  function whatsappText(payload) {
    var L = [];
    L.push("أوردر " + (CFG.restaurantName || "لولو"));
    L.push("");
    payload.lines.forEach(function (l) {
      var t = l.qty + " × " + l.name + (l.variant ? " (" + l.variant + ")" : "") + (l.opt ? " · " + l.opt : "");
      L.push(t + " = " + money(l.price * l.qty));
      comboKids(l).forEach(function (k) { L.push("   " + k.qty + " × " + k.name); });
      if (l.notes) L.push("   ملاحظات: " + l.notes);
    });
    L.push("");
    L.push("الإجمالي: " + money(payload.total));
    L.push("الاسم: " + (payload.customer.name || "-"));
    L.push("الموبايل: " + (payload.customer.phone || "-"));
    if (payload.customer.address) L.push("العنوان: " + payload.customer.address);
    if (payload.customer.notes) L.push("ملاحظات: " + payload.customer.notes);
    L.push("الدفع: " + (CFG.payment || "كاش عند التسليم"));
    return L.join("\n");
  }

  function openWhatsApp(payload) {
    var num = digits(CFG.whatsappNumber);
    if (!num) { toast("رقم واتساب المطعم مش متحدد"); return; }
    var url = "https://wa.me/" + num + "?text=" + encodeURIComponent(whatsappText(payload));
    window.open(url, "_blank");
  }

  function submitOrder(ev) {
    if (ev) ev.preventDefault();
    if (S.closed) {
      var cerr = $("coErr");
      cerr.hidden = false;
      cerr.textContent = closedMsg();
      applyClosedToCheckout();
      return;
    }
    var name = $("coName").value.trim();
    var phone = digits($("coPhone").value);
    var address = $("coAddr").value.trim();
    var notes = $("coNotes").value.trim();
    var err = $("coErr");

    var missing = [];
    if (name.length < 2) missing.push("الاسم");
    if (phone.length < 10) missing.push("رقم موبايل صح");
    if (!S.zone) missing.push("المنطقة");
    if (address.length < 5) missing.push("العنوان");
    if (missing.length) {
      err.hidden = false;
      err.textContent = "محتاج " + missing.join(" و") + " قبل الإرسال.";
      return;
    }
    if (!S.cart.length) { switchView("cart"); return; }

    store(LS_CUST, { name: name, phone: phone, address: address, zoneId: S.zone ? S.zone.id : "" });

    var payload = {
      source: "site",
      orderType: "delivery",
      app: CFG.version || "pwa",
      customer: {
        name: name, phone: phone, address: address, notes: notes,
        zone: S.zone ? S.zone.name : "",
        lat: S.geo ? S.geo.lat : null,
        lng: S.geo ? S.geo.lng : null
      },
      zone: S.zone ? S.zone.id : "",
      zoneName: S.zone ? S.zone.name : "",
      lines: orderLines(),
      subtotal: cartSubtotal(),
      coupon: (S.coupon && S.coupon.code) || "",
      deliveryFee: zoneFee(),
      total: cartTotal(),
      customerToken: (S.acct && S.acct.token) || "",
      /* الدفع بيتحدد بعد كده في شاشة «اختار هتدفع إزاي» */
      payment: ""
    };

    var btn = $("coSend");
    btn.disabled = true;
    btn.textContent = "بنسجّل الأوردر…";
    err.hidden = true;
    $("coHint").textContent = "بنجهّز الأوردر…";

    sendOrder(payload).then(function (res) {
      var rec = {
        id: res.id,
        number: res.number,
        itemsTotal: payload.subtotal,
        delivery: payload.deliveryFee || 0,
        total: payload.total,
        items: cartCount(),
        createdAt: new Date().toISOString(),
        status: "pending",
        name: name,
        phone: phone,
        payment: "",
        paymentMethod: "",
        paymentSet: false,
        paymentProof: null
      };
      S.coupon = null;
      S.orders.unshift(rec);
      S.orders = S.orders.slice(0, 30);
      store(LS_ORDERS, S.orders);
      S.cart = [];
      saveCart();
      $("coSend").disabled = false;
      $("coSend").textContent = "ابعت الأوردر";
      $("coHint").textContent = "هتختار طريقة الدفع بعد ما الأوردر يتبعت.";
      $("checkoutForm").reset();
      S.currentOrder = rec;
      /* الأوردر اتسجل وراح للمطعم — آخر خطوة عند العميل: طريقة الدفع */
      renderPay(rec);
      switchView("pay");
      startPoll(rec.id);
    }).catch(function (e) {
      btn.disabled = false;
      btn.textContent = "ابعت الأوردر";
      // المطعم قفل الاستقبال في نفس اللحظة: نوري الحالة الصح بدل شاشة فشل الإرسال
      if (e && e.code === "RECEIVING_OFF") {
        setOpenState(false);
        applyClosedToCheckout();
        err.hidden = false;
        err.textContent = closedMsg();
        console.warn("order rejected: receiving off");
        return;
      }
      $("coHint").textContent = "الإرسال للسيرفر فشل.";
      err.hidden = false;
      var waNum = digits(CFG.whatsappNumber);
      err.innerHTML = "مش قادرين نوصّل الأوردر للسيرفر دلوقتي" +
        (navigator.onLine === false ? " (النت واقف)" : "") + ".<br>" +
        (waNum ? "تقدر تبعته على واتساب المطعم بدل كده:"
               : "سلة أوردرك محفوظة زي ما هي — جرّب تاني بعد شوية.") +
        '<div style="display:flex;gap:8px;margin-top:10px">' +
        (waNum ? '<button class="btn btn-wa" type="button" id="waFallback" style="flex:1">ابعت على واتساب</button>' : "") +
        '<button class="btn btn-ghost" type="button" id="retrySend" style="flex:1">جرّب تاني</button></div>';
      var wa = $("waFallback");
      if (wa) wa.addEventListener("click", function () { openWhatsApp(payload); });
      var rt = $("retrySend");
      if (rt) rt.addEventListener("click", function () { submitOrder(); });
      console.warn("order send failed", e && e.message);
    });
  }

  /* ------------------------------ الدفع -------------------------------- */
  /* الأوردر بيتسجل الأول (بيرن في المطعم)، وبعدين العميل بيختار هيدفع إزاي.
     الاختيار بيتسجل على الأوردر نفسه في السيرفر، والداشبورد بيوريه للكاشير.
     لو العميل اختار انستا باي أو فودافون كاش: بيقدر يرفع صورة التحويل (اختياري)،
     والصورة بتتحفظ على السيرفر وبتظهر للكاشير على كارت الأوردر. */
  var PAY_METHODS = [
    { id: "cash", label: "الدفع عند الاستلام", hint: "هتدفع للكاشير لما الأوردر يوصلك" },
    { id: "instapay", label: "انستا باي", hint: "حوّل على العنوان اللي تحت، وارفع صورة التحويل" },
    { id: "vodafone", label: "فودافون كاش", hint: "حوّل على الرقم اللي تحت، وارفع صورة التحويل" }
  ];
  var PAY_LABEL = { cash: "الدفع عند الاستلام", instapay: "انستا باي", vodafone: "فودافون كاش" };

  function payConfig(id) {
    if (id === "instapay") return { url: String(CFG.instapayUrl || "").trim(), number: String(CFG.instapayNumber || "").trim() };
    if (id === "vodafone") return { url: String(CFG.vodafoneCashUrl || "").trim(), number: String(CFG.vodafoneCashNumber || "").trim() };
    return { url: "", number: "" };
  }
  /* الطريقة بتظهر بس لو عندها لينك أو رقم. مفاتيح فاضية = مش بتظهر خالص. */
  function payAvailable() {
    return PAY_METHODS.filter(function (m) {
      if (m.id === "cash") return true;
      var c = payConfig(m.id);
      return !!(c.url || c.number);
    });
  }
  function payLabelOf(rec) {
    if (!rec) return "";
    if (rec.payment) return rec.payment;
    if (rec.paymentMethod && PAY_LABEL[rec.paymentMethod]) return PAY_LABEL[rec.paymentMethod];
    return "لسه ما اختارش";
  }
  function needsProof(rec) {
    return !!(rec && rec.paymentMethod && rec.paymentMethod !== "cash");
  }
  /* صورة التحويل محمية بمفتاح الأوردر — بيتحفظ مع الأوردر على الموبايل بعد الرفع */
  function proofSrc(rec) {
    var p = rec.paymentProof || {};
    var q = [];
    if (p.at) q.push("v=" + String(Date.parse(p.at) || ""));
    if (p.key) q.push("key=" + encodeURIComponent(p.key));
    return apiUrl("/api/proof/" + encodeURIComponent(rec.id)) + (q.length ? "?" + q.join("&") : "");
  }

  function renderPay(rec) {
    if (!rec) rec = S.currentOrder;
    if (!rec) { switchView("menu"); return; }
    S.payOrder = rec;
    var chosen = rec.paymentSet ? rec.paymentMethod : "";
    var html = '<div class="pay-head"><div class="ok-badge">✓</div>' +
      "<h1>الأوردر وصل المطعم</h1>" +
      "<p>أوردرك رقم <b>#" + esc(rec.number) + "</b> اتبعت للمطبخ. آخر خطوة: اختار هتدفع إزاي.</p></div>" +
      '<div class="pay-list" id="payList">';
    payAvailable().forEach(function (m) {
      var c = payConfig(m.id);
      var on = chosen === m.id;
      html += '<div class="pay-card' + (on ? " is-on" : "") + '" data-m="' + m.id + '">' +
        '<button class="pay-main" type="button" data-pick="' + m.id + '">' +
        '<span class="pm-txt"><span class="pm-name">' + esc(m.label) + "</span>" +
        '<span class="pm-hint">' + esc(m.hint) + "</span></span>" +
        '<span class="pm-radio"></span></button>' +
        '<div class="pay-extra">';
      if (m.id !== "cash") {
        if (c.url) html += '<button class="pay-open" type="button" data-open="' + esc(c.url) + '">افتح ' + esc(m.label) + "</button>";
        if (c.number) html += '<div class="pay-num"><span class="num-tx" dir="ltr">' + esc(c.number) + "</span>" +
          '<button class="pay-copy" type="button" data-copy="' + esc(c.number) + '">انسخ</button></div>';
        html += proofBoxHtml(rec, m.id);
      }
      html += "</div></div>";
    });
    html += "</div>" +
      '<div class="pay-err" id="payErr" hidden></div>' +
      '<button class="btn btn-primary btn-block" id="payDone" type="button"' + (chosen ? "" : " hidden") + ">كمّل</button>" +
      '<button class="btn btn-ghost btn-block" id="payLater" type="button">' + (chosen ? "روح لصفحة الأوردر" : "اختار بعدين") + "</button>" +
      '<p class="hint">صورة التحويل اختيارية. دي إثبات إنك حوّلت — المطعم هو اللي بيأكد استلام المبلغ.</p>';
    $("payBody").innerHTML = html;
    bindPay(rec);
  }

  function proofBoxHtml(rec, methodId) {
    var p = rec.paymentProof;
    var h = '<div class="proof-box" data-proof-for="' + esc(methodId) + '">';
    if (p) {
      /* معاينة الصورة اللي هتتبعت بالظبط — لو اختار غلط يبان له على طول */
      h += '<div class="proof-have">' +
        '<a class="proof-preview" href="' + esc(proofSrc(rec)) + '" target="_blank" rel="noopener" title="افتح الصورة بالحجم الكامل">' +
        '<img alt="سكرين شوت التحويل" src="' + esc(proofSrc(rec)) + '"></a>' +
        '<div class="proof-txt"><b>✓ الصورة اترفعت</b>' +
        "<span>دي الصورة اللي هتتبعت للمطعم مع الأوردر</span>" +
        '<button class="pay-copy" type="button" data-pick-file="gallery">غيّر الصورة</button></div></div>';
    } else {
      h += '<div class="proof-need"><b>ارفع سكرين شوت التحويل <em>اختياري</em></b>' +
        "<span>صورة بس — من الكاميرا أو الاستوديو</span></div>" +
        '<div class="proof-acts">' +
        '<button class="pay-open" type="button" data-pick-file="camera">صوّر</button>' +
        '<button class="pay-open" type="button" data-pick-file="gallery">من الاستوديو</button>' +
        "</div>";
    }
    h += '<input type="file" class="proof-input" accept="image/*" hidden>' +
      '<input type="file" class="proof-input-cam" accept="image/*" capture="environment" hidden>' +
      '<div class="proof-progress" hidden>بترفع الصورة…</div>' +
      "</div>";
    return h;
  }

  function bindPay(rec) {
    var body = $("payBody");
    /* onclick/onchange (مش addEventListener) عشان كل رسم جديد يستبدل اللي قبله */
    body.onclick = function (ev) {
      var pick = ev.target.closest("[data-pick]");
      if (pick) { choosePayment(rec, pick.getAttribute("data-pick")); return; }
      var open = ev.target.closest("[data-open]");
      if (open) { openPayLink(open.getAttribute("data-open")); return; }
      var cp = ev.target.closest("[data-copy]");
      if (cp) { copyText(cp.getAttribute("data-copy"), cp); return; }
      var pf = ev.target.closest("[data-pick-file]");
      if (pf) {
        var box = pf.closest(".proof-box");
        var cam = pf.getAttribute("data-pick-file") === "camera";
        var input = box.querySelector(cam ? ".proof-input-cam" : ".proof-input");
        if (input) input.click();
        return;
      }
      if (ev.target.closest("#payDone") || ev.target.closest("#payLater")) {
        renderStatus(rec);
        switchView("status");
        startPoll(rec.id);
      }
    };
    body.onchange = function (ev) {
      var input = ev.target;
      if (!input.classList || (!input.classList.contains("proof-input") && !input.classList.contains("proof-input-cam"))) return;
      var f = input.files && input.files[0];
      if (!f) return;
      uploadProof(rec, f);
      input.value = "";
    };
  }

  function choosePayment(rec, method) {
    if (!rec || !rec.id) return;
    if (S.payBusy) return;
    S.payBusy = true;
    var err = $("payErr");
    if (err) err.hidden = true;
    var headers = { "Content-Type": "application/json" };
    if (CFG.dashboardToken) headers["X-Lolo-Token"] = CFG.dashboardToken;
    fetch(apiUrl((CFG.ordersPath || "/api/orders") + "/" + encodeURIComponent(rec.id) + "/payment"), {
      method: "POST", headers: headers, body: JSON.stringify({ method: method })
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) {
        if (!r.ok) throw new Error((j && j.error) || ("server " + r.status));
        return j;
      });
    }).then(function (j) {
      S.payBusy = false;
      rec.paymentMethod = method;
      rec.payment = (j && j.payment) || PAY_LABEL[method] || "";
      rec.paymentSet = true;
      /* rec.paymentProof بيفضل زي ما هو (ومفتاحه محفوظ من الرفع) */
      saveOrderRec(rec);
      var cards = $("payList").children;
      for (var i = 0; i < cards.length; i++) cards[i].classList.toggle("is-on", cards[i].getAttribute("data-m") === method);
      if (method === "cash") {
        toast("اتسجل: " + PAY_LABEL[method]);
        renderStatus(rec);
        switchView("status");
        startPoll(rec.id);
        return;
      }
      var done = $("payDone");
      if (done) done.hidden = false;
      var later = $("payLater");
      if (later) later.textContent = "روح لصفحة الأوردر";
      toast("اتسجل: " + PAY_LABEL[method] + " — ارفع صورة التحويل لو تحب");
    }).catch(function (e) {
      S.payBusy = false;
      if (err) {
        err.hidden = false;
        err.textContent = "مش قادرين نسجّل طريقة الدفع دلوقتي — جرّب تاني. (" + (e && e.message ? e.message : "خطأ") + ")";
      }
    });
  }

  function openPayLink(url) {
    if (!url) return;
    if (/^https?:/i.test(url)) window.open(url, "_blank", "noopener");
    else window.location.href = url; /* instapay:// أو محفظة فودافون كاش */
  }

  function copyText(text, btn) {
    function done() {
      if (btn) { btn.textContent = "اتنسخ ✓"; btn.classList.add("is-done"); }
      toast("اتنسخ — الصقه في تطبيق الدفع");
    }
    function fallback() {
      try {
        var ta = document.createElement("textarea");
        ta.value = text;
        ta.setAttribute("readonly", "");
        ta.style.position = "fixed";
        ta.style.top = "0";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.select();
        ta.setSelectionRange(0, String(text).length);
        var ok = document.execCommand("copy");
        document.body.removeChild(ta);
        if (ok) done(); else toast("انسخ الرقم من فوق");
      } catch (e) { toast("انسخ الرقم من فوق"); }
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(String(text)).then(done).catch(fallback);
    } else fallback();
  }

  /* صوّر صورة الموبايل وصغّرها قبل الرفع: السكرين شوت بيكبر بسرعة والنت عند العميل مش دايمًا حلو */
  function shrinkImage(file, cb) {
    var url = URL.createObjectURL(file);
    var img = new Image();
    img.onload = function () {
      try {
        var max = 1400;
        var w = img.naturalWidth || img.width, h = img.naturalHeight || img.height;
        if (w < 120 || h < 120) { URL.revokeObjectURL(url); cb(null, null, "small"); return; }
        var scale = Math.min(1, max / Math.max(w, h));
        var cv = document.createElement("canvas");
        cv.width = Math.max(1, Math.round(w * scale));
        cv.height = Math.max(1, Math.round(h * scale));
        var ctx = cv.getContext("2d");
        ctx.fillStyle = "#fff";
        ctx.fillRect(0, 0, cv.width, cv.height);
        ctx.drawImage(img, 0, 0, cv.width, cv.height);
        var q = 0.72, out = cv.toDataURL("image/jpeg", q);
        while (out.length > 1600000 && q > 0.4) { q -= 0.12; out = cv.toDataURL("image/jpeg", q); }
        URL.revokeObjectURL(url);
        cb(out, "image/jpeg");
      } catch (e) {
        URL.revokeObjectURL(url);
        cb(null, null, "");
      }
    };
    img.onerror = function () { URL.revokeObjectURL(url); cb(null, null, "notimage"); };
    img.src = url;
  }

  function uploadProof(rec, file) {
    /* صور بس، وبمقاس معقول. لو الملف مش صورة بنقول للعميل على طول. */
    if (!file || !/^image\//i.test(file.type || "")) {
      toast("الملف ده مش صورة — اختار صورة من الاستوديو");
      return;
    }
    if (file.size > 12 * 1024 * 1024) {
      toast("الصورة كبيرة أوي — جرّب صورة أصغر");
      return;
    }
    var box = document.querySelector('.proof-box[data-proof-for="' + (rec.paymentMethod || "instapay") + '"]') ||
      document.querySelector(".proof-box");
    var prog = box && box.querySelector(".proof-progress");
    if (prog) prog.hidden = false;
    shrinkImage(file, function (dataUrl, mime, why) {
      if (!dataUrl) {
        if (prog) prog.hidden = true;
        toast(why === "small" ? "الصورة صغيرة أوي — صوّر الشاشة تاني وأوضح" : "الملف ده مش صورة — اختار صورة من الاستوديو");
        return;
      }
      var headers = { "Content-Type": "application/json" };
      if (CFG.dashboardToken) headers["X-Lolo-Token"] = CFG.dashboardToken;
      fetch(apiUrl((CFG.ordersPath || "/api/orders") + "/" + encodeURIComponent(rec.id) + "/proof"), {
        method: "POST", headers: headers,
        body: JSON.stringify({ dataUrl: dataUrl, mime: mime, name: file.name || "" })
      }).then(function (r) {
        return r.json().catch(function () { return {}; }).then(function (j) {
          if (!r.ok) throw new Error((j && j.error) || ("server " + r.status));
          return j;
        });
      }).then(function (j) {
        rec.paymentProof = (j && j.proof) || { at: new Date().toISOString() };
        saveOrderRec(rec);
        toast("الصورة اترفعت ✓ — هتتبعت للمطعم مع الأوردر");
        renderPay(rec);
      }).catch(function (e) {
        if (prog) prog.hidden = true;
        toast("الرفع فشل: " + (e && e.message ? e.message : "خطأ") + " — جرّب تاني");
      });
    });
  }

  function saveOrderRec(rec) {
    for (var i = 0; i < S.orders.length; i++) {
      if (S.orders[i].id === rec.id) {
        S.orders[i].payment = rec.payment;
        S.orders[i].paymentMethod = rec.paymentMethod;
        S.orders[i].paymentSet = rec.paymentSet;
        S.orders[i].paymentProof = rec.paymentProof;
        store(LS_ORDERS, S.orders);
        return;
      }
    }
  }

  /* ------------------------------ status ------------------------------- */
  var STATUS = {
    pending: { label: "مستني", sub: "الأوردر وصل المطعم ومستني التأكيد", step: 1, pill: "" },
    accepted: { label: "بيتجهّز", sub: "المطعم بيجهّز أوردرك دلوقتي", step: 2, pill: "" },
    ready: { label: "جاهز", sub: "أوردرك جاهز — المطعم هيوصّله لك", step: 3, pill: "ready" },
    out_for_delivery: { label: "في الطريق إليك", sub: "الدليفري في السكة عليك", step: 3, pill: "ready" },
    delivered: { label: "وصل", sub: "بالهنا والشفا", step: 4, pill: "ready" },
    rejected: { label: "مرفوض", sub: "المطعم مش قادر ينفّذ الأوردر", step: 0, pill: "bad" }
  };

  /* استلام من الفرع / تيك أواي / صالة: مفيش دليفري */
  function isPickupOrder(rec) {
    var t = String((rec && rec.orderType) || "").toLowerCase();
    return t === "pickup" || t === "takeaway" || t === "hall";
  }

  var STATUS_ALIAS = {
    pending: "pending", new: "pending", received: "pending",
    accepted: "accepted", preparing: "accepted", prepared: "accepted", cooking: "accepted",
    ready: "ready", done: "ready", served: "ready", printed: "ready",
    out_for_delivery: "out_for_delivery", out: "out_for_delivery", on_the_way: "out_for_delivery",
    delivered: "delivered", arrived: "delivered",
    rejected: "rejected", canceled: "rejected", cancelled: "rejected"
  };
  function normStatus(s) { return STATUS_ALIAS[String(s || "").toLowerCase()] || "pending"; }
  function statusOf(rec) { return STATUS[normStatus(rec.status)]; }

  function renderStatus(rec) {
    S.currentOrder = rec;
    var st = statusOf(rec);
    var pickup = isPickupOrder(rec);
    var body = $("statusBody");
    var steps = pickup ? ["مستني", "بيتجهّز", "جاهز للاستلام"] : ["مستني", "بيتجهّز", "في الطريق", "وصل"];
    var maxStep = steps.length;
    /* رقم الخطوة اللي إحنا واقفين عليها — دليفري «جاهز» معناها اتجهّز بس لسه ما طلعش،
       فبنقف على «بيتجهّز» و«في الطريق» تفضل مستنية لحد ما الكاشير يضغط «في الطريق للعميل». */
    /* done = خطوات خلصت، now = الخطوة الحالية (ممكن تكون مفيش) */
    var nsStep = normStatus(rec.status);
    var doneCount = 0, nowIdx = -1;
    if (nsStep === "pending") { doneCount = 0; nowIdx = 0; }
    else if (nsStep === "accepted") { doneCount = 1; nowIdx = 1; }
    else if (nsStep === "ready") {
      if (pickup) { doneCount = 2; nowIdx = 2; }  /* جاهز للاستلام = الخطوة الحالية */
      else { doneCount = 2; nowIdx = -1; }        /* اتجهّز — لسه ما طلعش */
    } else if (nsStep === "out_for_delivery") { doneCount = 2; nowIdx = 2; }
    else if (nsStep === "delivered") { doneCount = maxStep; nowIdx = -1; }
    var pos = nowIdx >= 0 ? nowIdx : Math.max(0, doneCount - 1);
    var pct = pos <= 0 ? 0 : pos / (maxStep - 1);
    var stepHtml = '<div class="steps"><div class="fill" style="transform:scaleX(' + pct + ')"></div>';
    steps.forEach(function (s, i) {
      var cls = i < doneCount ? "done" : i === nowIdx ? "on" : "";
      var mark = (i < doneCount || i === nowIdx) ? "✓" : "";
      stepHtml += '<div class="step ' + cls + '">' +
        '<div class="dot">' + mark + "</div><span>" + s + "</span></div>";
    });
    stepHtml += "</div>";

    /* نصوص حسب النوع: استلام من الفرع ≠ دليفري */
    var label = st.label;
    var subText = st.sub;
    var ns = normStatus(rec.status);
    if (pickup && ns === "ready") { label = "جاهز للاستلام من الفرع"; subText = "تعالى استلمه من كاشير لولو."; }
    if (pickup && ns === "out_for_delivery") { label = "جاهز للاستلام من الفرع"; subText = "تعالى استلمه من كاشير لولو."; }
    if (!pickup && ns === "ready") { label = "أوردرك جاهز"; subText = "بنجهّزه للسكة — هتلاقي إشعار أول ما يطلع مع الدليفري."; }
    if (!pickup && ns === "out_for_delivery") { label = "في الطريق إليك"; subText = "الدليفري في السكة عليك."; }
    if (!pickup && ns === "delivered") { label = "الأوردر وصل"; subText = "بالهنا والشفا."; }

    var html = '<div class="status-hero"><div class="num">#' + esc(rec.number) + '</div>' +
      '<div class="lbl">رقم أوردرك</div></div>';
    if (ns === "rejected") {
      html += '<div class="rejected"><b>المطعم رفض الأوردر.</b><br>كلّمنا أو جرّب أوردر تاني.</div>';
    } else {
      var calm = ns === "ready" || ns === "delivered";
      html += '<div class="status-now"><div class="big">' + esc(label) + '</div>' +
        '<div class="sub">' + (calm ? esc(subText) : '<span class="pulse"></span>' + esc(subText)) + "</div>" +
        stepHtml + "</div>";
    }

    /* سؤال الوصول: بعد ١٠ دقايق من ما الأوردر يطلع مع الدليفري */
    var asked = !!rec.arrivalAskedAt;
    if (!pickup && ns === "out_for_delivery" && asked && !rec.arrivalAnswer) {
      html += '<div class="arrive-card"><b>وصل أوردرك؟</b>' +
        '<p class="hint">لو وصل، أكد لنا عشان نقفل الأوردر. لو لسه، قولنا وهنكلم المطعم.</p>' +
        '<div class="arrive-btns">' +
        '<button class="btn btn-primary" type="button" id="arrivedYes">أيوة وصل ✓</button>' +
        '<button class="btn btn-ghost" type="button" id="arrivedNo">لسه مجاش</button>' +
        "</div></div>";
    }
    if (!pickup && ns === "out_for_delivery" && rec.arrivalAnswer === "yes") {
      html += '<div class="arrive-card ok"><b>تمام — سجلناه وصل ✓</b></div>';
    }
    if (!pickup && ns === "out_for_delivery" && rec.arrivalAnswer === "no") {
      html += '<div class="arrive-card bad"><b>قلنالهم إنه لسه مجاش — المطعم هيتواصل معاك.</b></div>';
    }
    html += '<div class="status-meta">' +
      '<div class="card"><div class="k">الإجمالي</div><div class="v">' + (rec.total == null ? "—" : money(rec.total)) + "</div></div>" +
      '<div class="card"><div class="k">الأصناف</div><div class="v">' + rec.items + "</div></div>" +
      '<div class="card"><div class="k">الدفع</div><div class="v' + (rec.paymentSet ? "" : " muted") + '">' +
      esc(payLabelOf(rec)) + "</div></div></div>";
    /* أوردر مرفوض: مفيش دفع يتطلب ومفيش صورة تحويل — الزراير دي بتختفي */
    if (normStatus(rec.status) !== "rejected") {
      if (!rec.paymentSet) {
        html += '<button class="btn btn-primary btn-block" type="button" id="pickPay">اختار طريقة الدفع</button>';
      } else if (needsProof(rec)) {
        html += '<div class="proof-state ' + (rec.paymentProof ? "ok" : "") + '">' +
          (rec.paymentProof ? "صورة التحويل اترفعت — المطعم هيراجع التحويل" : "لسه مرفعتش صورة التحويل") +
          (rec.paymentProof ? "" : " — " + '<button type="button" id="pickPay" class="link-btn">ارفعها دلوقتي</button>') +
          "</div>";
      }
    }
    var canPush = ["pending", "accepted"].indexOf(normStatus(rec.status)) >= 0;
    if (canPush && "Notification" in window && "serviceWorker" in navigator) {
      html += '<button class="btn btn-ghost btn-block" type="button" id="pushBtn">فعّل إشعارات الأوردر</button>';
    }
    html += '<button class="btn btn-ghost btn-block" type="button" id="refreshStatus">تحديث الحالة</button>';
    html += '<button class="btn btn-primary btn-block" type="button" id="newOrder">أوردر تاني</button>';
    html += '<p class="hint" style="margin-top:12px">خلي الشاشة مفتوحة — الحالة بتتحدّث لوحدها.</p>';
    body.innerHTML = html;

    if ($("arrivedYes")) $("arrivedYes").addEventListener("click", function () { answerArrived(rec, true); });
    if ($("arrivedNo")) $("arrivedNo").addEventListener("click", function () { answerArrived(rec, false); });
    if ($("pushBtn")) $("pushBtn").addEventListener("click", function () { enablePush(rec.id); });
    $("refreshStatus").addEventListener("click", function () { checkStatus(rec.id, true); });
    $("newOrder").addEventListener("click", function () { switchView("menu"); });
    if ($("pickPay")) {
      $("pickPay").addEventListener("click", function () { renderPay(rec); switchView("pay"); });
    }
  }

  /* رد العميل على «وصل أوردرك؟» — بيقفل الأوردر لو وصل */
  function answerArrived(rec, yes) {
    fetch(apiUrl("/api/orders/" + encodeURIComponent(rec.id) + "/arrived"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ arrived: !!yes })
    }).then(function (r) { return r.json(); }).then(function (j) {
      if (j && j.status) rec.status = normStatus(j.status);
      rec.arrivalAnswer = yes ? "yes" : "no";
      if (yes) rec.arrivalAskedAt = rec.arrivalAskedAt || new Date().toISOString();
      store(LS_ORDERS, S.orders);
      renderStatus(rec);
      toast(yes ? "تمام — سجلناه وصل" : "قلنالهم — المطعم هيتواصل معاك");
      if (yes) stopPoll();
    }).catch(function () { toast("مش قادرين نسجل الرد دلوقتي"); });
  }

  /* إشعارات الويب: بنسأل الإذن، بنشترك بـ VAPID من السيرفر، وبنسجّل الاشتراك
     مربوط بالأوردر عشان يوصله إشعار لما يبقى جاهز. */
  function enablePush(orderId) {
    if (!("Notification" in window) || !("serviceWorker" in navigator)) { toast("الموبايل ده مش بيدعم الإشعارات"); return; }
    Notification.requestPermission().then(function (perm) {
      if (perm !== "granted") { toast("الإشعارات متقفلة — تقدر تفتحها من إعدادات المتصفح"); return; }
      return fetch(apiUrl("/api/push/key")).then(function (r) { return r.json(); }).then(function (j) {
        var key = (j && j.publicKey) || "";
        if (!key) { toast("الإشعارات مش متاحة دلوقتي"); return; }
        function b64ToBytes(b64) {
          var s = b64.replace(/-/g, "+").replace(/_/g, "/");
          var pad = s.length % 4 ? "=".repeat(4 - (s.length % 4)) : "";
          var raw = atob(s + pad);
          var arr = new Uint8Array(raw.length);
          for (var i = 0; i < raw.length; i++) arr[i] = raw.charCodeAt(i);
          return arr;
        }
        return navigator.serviceWorker.ready.then(function (reg) {
          return reg.pushManager.getSubscription().then(function (old) {
            return old || reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(key) });
          });
        }).then(function (sub) {
          return fetch(apiUrl("/api/push/subscribe"), {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ subscription: sub.toJSON(), orderId: orderId, phone: (S.acct && S.acct.phone) || "" })
          });
        }).then(function () {
          toast("تمام — هنعلمك بكل خطوة في الأوردر");
        });
      });
    }).catch(function () { toast("مش قادرين نفعّل الإشعارات"); });
  }

  function stopPoll() {
    if (S.poll) { clearInterval(S.poll); S.poll = null; }
  }
  function startPoll(id) {
    stopPoll();
    S.poll = setInterval(function () {
      if (S.view !== "status") { stopPoll(); return; }
      checkStatus(id, false);
    }, CFG.statusPollMs || 8000);
  }

  /* حالة الأوردر من /api/orders/:id — endpoint عام بيرجع حالة أوردر واحد بس.
     (/api/state محمي بالتوكن وبيرجع كل الأوردرات ببيانات العملاء، فالتطبيق مش بيستخدمه) */
  function checkStatus(id, manual) {
    var headers = {};
    if (CFG.dashboardToken) headers["X-Lolo-Token"] = CFG.dashboardToken;
    fetch(apiUrl((CFG.ordersPath || "/api/orders") + "/" + encodeURIComponent(id)), { headers: headers, cache: "no-store" })
      .then(function (r) { return r.ok ? r.json() : Promise.reject(new Error("status " + r.status)); })
      .then(function (found) {
        if (!found || !found.id) { if (manual) toast("لسه مفيش تحديث"); return; }
        var rec = null;
        for (var k = 0; k < S.orders.length; k++) if (S.orders[k].id === id) rec = S.orders[k];
        if (!rec) { rec = { id: id, number: found.number, total: null, items: "—", createdAt: found.createdAt || null }; S.orders.unshift(rec); }
        rec.status = normStatus(found.status);
        rec.number = found.number;
        if (found.payment != null) rec.payment = found.payment;
        if (found.paymentMethod != null) rec.paymentMethod = found.paymentMethod;
        if (found.paymentSet != null) rec.paymentSet = !!found.paymentSet;
        if (found.orderType != null) rec.orderType = found.orderType;
        if (found.outAt !== undefined) rec.outAt = found.outAt;
        if (found.deliveredAt !== undefined) rec.deliveredAt = found.deliveredAt;
        if (found.arrivalDueAt !== undefined) rec.arrivalDueAt = found.arrivalDueAt;
        if (found.arrivalAskedAt !== undefined) rec.arrivalAskedAt = found.arrivalAskedAt;
        if (found.arrivalAnswer !== undefined) rec.arrivalAnswer = found.arrivalAnswer;
        if (found.paymentProof !== undefined) {
          /* رد الحالة العام مش بيرجع مفتاح الصورة — بنحافظ على المفتاح اللي عندنا من الرفع */
          var prevProof = rec.paymentProof || null;
          rec.paymentProof = found.paymentProof
            ? { at: found.paymentProof.at || null, w: found.paymentProof.w || 0, h: found.paymentProof.h || 0, key: (prevProof && prevProof.key) || "" }
            : null;
        }
        store(LS_ORDERS, S.orders);
        if (S.view === "status" && S.currentOrder && S.currentOrder.id === id) renderStatus(rec);
        if (normStatus(rec.status) === "delivered" || normStatus(rec.status) === "rejected") {
          stopPoll();
          if (manual) toast(normStatus(rec.status) === "delivered" ? "الأوردر وصل" : "الأوردر مرفوض");
        } else if (manual) toast("الحالة: " + statusOf(rec).label);
      })
      .catch(function () { if (manual) toast("مش قادرين نجيب الحالة دلوقتي"); });
  }

  /* ------------------------------ my orders ---------------------------- */
  /* ------------------------------ الحساب ------------------------------- */
  function accountHtml() {
    if (S.acct && S.acct.token) {
      var vHtml = S.acct.verified
        ? '<p class="hint ok-hint">رقمك متأكد ✓ — أوردراتك القديمة كلها ظاهرة.</p>'
        : '<div class="verify-box"><p class="hint">أكد رقمك عشان تشوف أوردراتك القديمة. كلم المطعم على 01020961090 وهو هيقولك كود.</p>' +
          '<button class="btn btn-primary btn-block" type="button" id="acctVerifyReq">ابعتلي كود</button>' +
          '<div class="code-row" hidden id="acctCodeRow"><input id="acctCode" type="tel" inputmode="numeric" placeholder="الكود (٦ أرقام)">' +
          '<button type="button" id="acctVerifyGo">تأكيد</button></div></div>';
      return '<div class="acct-card">' +
        '<div class="acct-top"><div><b>' + esc(S.acct.name || 'أهلاً') + '</b><span class="acct-sub num">' + esc(S.acct.phone || '') + '</span></div>' +
        '<button class="text-btn" type="button" id="acctOut">خروج</button></div>' +
        vHtml +
        '<p class="hint">أوردراتك محفوظة على حسابك — تفتحها من أي موبايل.</p>' +
        '</div>';
    }
    var isReg = S.acctTab === "register";
    return '<div class="acct-card">' +
      '<div class="acct-top"><b>حسابي</b></div>' +
      '<p class="hint">اعمل حساب عشان أوردراتك تتحفظ وتشوفها من أي موبايل. تقدر تطلب كضيف عادي من غير حساب.</p>' +
      '<div class="acct-tabs">' +
      '<button type="button" data-acct="login" class="' + (isReg ? '' : 'on') + '">دخول</button>' +
      '<button type="button" data-acct="register" class="' + (isReg ? 'on' : '') + '">حساب جديد</button>' +
      '</div>' +
      (isReg ? '<input id="acctName" type="text" placeholder="اسمك" autocomplete="name">' : '') +
      '<input id="acctPhone" type="tel" inputmode="tel" placeholder="رقم الموبايل" autocomplete="tel">' +
      '<input id="acctPass" type="password" placeholder="الباسورد (٦ حروف على الأقل)" autocomplete="current-password">' +
      '<div class="form-error" id="acctErr" hidden></div>' +
      '<button class="btn btn-primary btn-block" type="button" id="acctGo">' + (isReg ? 'اعمل الحساب' : 'دخول') + '</button>' +
      (isReg ? '' : '<button class="text-btn" type="button" id="acctForgot" style="margin-top:8px">نسيت الباسورد؟</button>') +
      (S.resetMode ? '<div class="code-row" id="resetRow"><input id="resetCode" type="tel" inputmode="numeric" placeholder="كود من المطعم"><input id="resetPass" type="password" placeholder="الباسورد الجديد"><button type="button" id="resetGo">غيّر</button></div>' : '') +
      '</div>';
  }

  function acctPost(path, body) {
    return fetch(apiUrl(path), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body || {})
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) {
        if (!r.ok || !j.ok) { var e = new Error(j.message || "مش قادر أعمل ده دلوقتي"); e.code = j.code || ""; throw e; }
        return j;
      });
    });
  }

  function acctErr(msg) {
    var el = $("acctErr");
    if (!el) { toast(msg); return; }
    el.hidden = false;
    el.textContent = msg;
  }

  function acctSubmit() {
    var phone = digits(($("acctPhone") || {}).value || "");
    var pass = ($("acctPass") || {}).value || "";
    var name = ($("acctName") || {}).value || "";
    var isReg = S.acctTab === "register";
    if (phone.length < 10) return acctErr("اكتب رقم موبايل صح");
    if (pass.length < 6) return acctErr("الباسورد لازم ٦ حروف أو أرقام على الأقل");
    var btn = $("acctGo");
    if (btn) { btn.disabled = true; btn.textContent = "لحظة…"; }
    acctPost(isReg ? "/api/customer/register" : "/api/customer/login", { phone: phone, password: pass, name: name })
      .then(function (j) {
        S.acct = {
          token: j.token, phone: j.customer.phone, name: j.customer.name || "",
          verified: !!j.customer.verified, addresses: j.customer.addresses || []
        };
        store(LS_ACCT, S.acct);
        loadFavs();
        if (S.acct.name) {
          var c = load(LS_CUST, {});
          c.name = c.name || S.acct.name;
          store(LS_CUST, c);
        }
        toast(isReg ? "الحساب اتعمل — أوردراتك هتتحفظ" : "أهلاً بيك تاني");
        loadMyOrders();
      })
      .catch(function (e) {
        acctErr(e.message || "حصلت مشكلة");
        if (btn) { btn.disabled = false; btn.textContent = isReg ? "اعمل الحساب" : "دخول"; }
      });
  }

  function authHeaders() {
    return { "Content-Type": "application/json", Authorization: "Bearer " + ((S.acct && S.acct.token) || "") };
  }

  function acctVerifyRequest() {
    fetch(apiUrl("/api/customer/verify-request"), { method: "POST", headers: authHeaders(), body: "{}" })
      .then(function (r) { return r.json(); })
      .then(function (j) {
        if (!j || !j.ok) { toast((j && j.message) || "مش قادر أبعت الكود"); return; }
        var row = $("acctCodeRow");
        if (row) row.hidden = false;
        toast(j.message || "كلم المطعم وهو هيقولك الكود");
      })
      .catch(function () { toast("مش قادر أبعت الكود دلوقتي"); });
  }

  function acctVerifyGo() {
    var code = ($("acctCode") || {}).value || "";
    fetch(apiUrl("/api/customer/verify"), { method: "POST", headers: authHeaders(), body: JSON.stringify({ code: code }) })
      .then(function (r) { return r.json(); })
      .then(function (j) {
        if (!j || !j.ok) { toast((j && j.message) || "الكود غلط"); return; }
        S.acct.verified = true;
        store(LS_ACCT, S.acct);
        toast("رقمك اتأكد — أوردراتك القديمة ظهرت");
        loadMyOrders();
      })
      .catch(function () { toast("مش قادر أتحقق دلوقتي"); });
  }

  function acctForgot() {
    var phone = digits(($("acctPhone") || {}).value || "");
    if (phone.length < 10) { acctErr("اكتب رقمك الأول في خانة الموبايل"); return; }
    fetch(apiUrl("/api/customer/reset-request"), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ phone: phone }) })
      .then(function (r) { return r.json(); })
      .then(function (j) {
        if (!j || !j.ok) { acctErr((j && j.message) || "مفيش حساب بالرقم ده"); return; }
        S.resetMode = true;
        renderOrders();
        toast(j.message || "كلم المطعم وهو هيقولك كود الاسترجاع");
      })
      .catch(function () { acctErr("مش قادر دلوقتي"); });
  }

  function acctResetGo() {
    var phone = digits(($("acctPhone") || {}).value || "");
    var code = ($("resetCode") || {}).value || "";
    var pass = ($("resetPass") || {}).value || "";
    fetch(apiUrl("/api/customer/reset"), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ phone: phone, code: code, password: pass }) })
      .then(function (r) { return r.json(); })
      .then(function (j) {
        if (!j || !j.ok) { toast((j && j.message) || "مش قادر أغيّر الباسورد"); return; }
        S.acct = { token: j.token, phone: j.customer.phone, name: j.customer.name || "", verified: true, addresses: j.customer.addresses || [] };
        store(LS_ACCT, S.acct);
        S.resetMode = false;
        toast("الباسورد اتغيّر — أهلاً بيك");
        loadMyOrders();
      })
      .catch(function () { toast("مش قادر أغيّر الباسورد دلوقتي"); });
  }

  function acctLogout() {
    if (S.acct && S.acct.token) fetch(apiUrl("/api/customer/logout"), { method: "POST", headers: { Authorization: "Bearer " + S.acct.token } }).catch(function () {});
    S.acct = null;
    S.serverOrders = null;
    try { localStorage.removeItem(LS_ACCT); } catch (e) {}
    renderOrders();
    toast("خرجت من الحساب");
  }

  function loadMyOrders() {
    if (!S.acct || !S.acct.token) { S.serverOrders = null; renderOrders(); return; }
    fetch(apiUrl("/api/customer/me"), { headers: { Authorization: "Bearer " + S.acct.token }, cache: "no-store" })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (j) {
        if (!j || !j.ok) {
          if (j && j.code === "NO_SESSION") { S.acct = null; try { localStorage.removeItem(LS_ACCT); } catch (e) {} }
          S.serverOrders = null;
        } else {
          S.serverOrders = j.orders || [];
          if (j.customer) {
            S.acct.phone = j.customer.phone;
            S.acct.name = j.customer.name || S.acct.name;
            S.acct.verified = !!j.customer.verified;
            S.acct.addresses = j.customer.addresses || [];
            if (j.customer.favourites && j.customer.favourites.length) S.favourites = j.customer.favourites.slice();
            store(LS_ACCT, S.acct);
          }
        }
        renderOrders();
      })
      .catch(function () { S.serverOrders = null; renderOrders(); });
  }

  function renderOrders() {
    var body = $("ordersBody");
    var html = accountHtml();
    var list = (S.acct && S.serverOrders) ? S.serverOrders : S.orders;
    if (!list.length) {
      html += '<div class="empty-state"><b>مفيش أوردرات لسه</b>أول أوردر ليك هيظهر هنا.</div>';
      body.innerHTML = html;
      return;
    }
    list.forEach(function (o) {
      var st = statusOf(o);
      var cnt = o.items != null ? o.items : "";
      html += '<div class="order-wrap"><button class="order-card" type="button" data-id="' + esc(o.id) + '">' +
        '<span class="n">#' + esc(o.number) + "</span>" +
        '<span class="mid"><b>' + money(o.total) + (cnt ? " · " + cnt + " صنف" : "") + "</b>" +
        "<span>" + new Date(o.createdAt).toLocaleString("ar-EG-u-nu-latn", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) + "</span></span>" +
        '<span class="pill ' + st.pill + '">' + st.label + "</span></button>" +
        (o.lines && o.lines.length ? '<button class="reorder-btn" type="button" data-re="' + esc(o.id) + '">اطلب تاني</button>' : "") +
        "</div>";
    });
    body.innerHTML = html;
  }

  /* إعادة الطلب: بنبني السلة من الأوردر القديم، وبنشيل أي صنف مش متاح دلوقتي */
  function reorder(id) {
    var src = (S.acct && S.serverOrders) ? S.serverOrders : S.orders;
    var o = null;
    src.forEach(function (x) { if (x.id === id) o = x; });
    if (!o || !o.lines) { toast("مش لاقي تفاصيل الأوردر ده"); return; }
    var added = 0, skipped = 0;
    o.lines.forEach(function (l) {
      var sec = null, it = null;
      SECTIONS.forEach(function (sc) {
        (sc.items || []).forEach(function (x) { if (x.id === l.itemId) { sec = sc; it = x; } });
      });
      if (!it || secOff(sec.id) || itemOff(it.id)) { skipped++; return; }
      var vi = 0, v = variantsOf(it);
      v.forEach(function (x, i) { if (x.label === l.variant) vi = i; });
      addLine({
        itemId: it.id,
        sectionId: sec.id,
        name: it.nameAr || it.nameEn,
        variant: v[vi].label || "",
        spicy: l.opt || "",
        opt: l.opt || "",
        combo: (l.combo || []).map(function (c) { return { name: c.name, price: c.price, qty: c.qty || 1 }; }),
        comboKind: "",
        notes: l.notes || "",
        qty: l.qty || 1,
        base: v[vi].price || 0,
        unit: (v[vi].price || 0) + (l.combo || []).reduce(function (a, c) { return a + (c.price || 0) * (c.qty || 1); }, 0),
        photo: photoOf(it, vi)
      });
      added++;
    });
    saveCart();
    renderCart();
    switchView("cart");
    toast(added ? ("اتضاف للسلة: " + added + (skipped ? " · مش متاح: " + skipped : "")) : "مفيش أصناف متاحة من الأوردر ده");
  }

  /* ------------------------------ boot --------------------------------- */
  function init() {
    S.cart = load(LS_CART, []);
    S.orders = load(LS_ORDERS, []);
    S.off = load(LS_MENU_STATE, { sections: {}, items: {}, updatedAt: null });
    S.acct = load(LS_ACCT, null);
    loadConfig();
    loadZones();
    loadFavs();
    renderChips();
    renderMenu("");
    paintBadge();
    startAvailability();
    startMenuState();
    loadMyOrders();
    loadMenuEdits();

    if (CFG.trialMode) {
      $("trialBar").hidden = false;
      document.documentElement.style.setProperty("--trial-h", "29px");
    }

    $("searchInput").addEventListener("input", function (e) { renderMenu(e.target.value); });
    window.addEventListener("scroll", onMenuScroll, { passive: true });
    window.addEventListener("resize", onMenuScroll);
    /* لو العميل لمس الشاشة أو حرّك بعجل، نسيب التصحيح التلقائي فورًا */
    ["touchstart", "wheel", "keydown"].forEach(function (ev) {
      window.addEventListener(ev, function () {
        if (S.chipFix) { stopChipFix(); chipTap = null; }
      }, { passive: true });
    });

    var wa = $("waLink");
    if (wa) {
      var num = digits(CFG.whatsappNumber);
      if (num) wa.href = "https://wa.me/" + num;
      else wa.hidden = true;
    }

    Array.prototype.forEach.call(document.querySelectorAll(".tab"), function (t) {
      t.addEventListener("click", function () { switchView(t.getAttribute("data-view")); });
    });

    $("sheetBackdrop").addEventListener("click", closeSheet);
    document.addEventListener("keydown", function (e) { if (e.key === "Escape" && S.sheet) closeSheet(); });
    document.addEventListener("click", function (e) {
      if (e.target && e.target.id === "sheetClose") closeSheet();
    });

    $("cartBody").addEventListener("click", function (ev) {
      var b = ev.target.closest("button[data-act]");
      if (b) {
        var line = b.closest(".cart-line");
        bumpLine(line.getAttribute("data-key"), b.getAttribute("data-act") === "plus" ? 1 : -1);
        return;
      }
      if (ev.target.closest("#toCheckout")) {
        if (S.closed) { toast("الخدمة مشغولة دلوقتي — مش بنقبل أوردرات دلوقتي"); return; }
        switchView("checkout");
      }
    });

    $("ordersBody").addEventListener("click", function (ev) {
      var tab = ev.target.closest("[data-acct]");
      if (tab) { S.acctTab = tab.getAttribute("data-acct"); renderOrders(); return; }
      if (ev.target.closest("#acctGo")) { acctSubmit(); return; }
      if (ev.target.closest("#acctOut")) { acctLogout(); return; }
      if (ev.target.closest("#acctVerifyReq")) { acctVerifyRequest(); return; }
      if (ev.target.closest("#acctVerifyGo")) { acctVerifyGo(); return; }
      if (ev.target.closest("#acctForgot")) { acctForgot(); return; }
      if (ev.target.closest("#resetGo")) { acctResetGo(); return; }
      var re = ev.target.closest("[data-re]");
      if (re) { reorder(re.getAttribute("data-re")); return; }
      var b = ev.target.closest(".order-card");
      if (!b) return;
      var id = b.getAttribute("data-id");
      var rec = null;
      var src = (S.acct && S.serverOrders) ? S.serverOrders : S.orders;
      for (var i = 0; i < src.length; i++) if (src[i].id === id) rec = src[i];
      for (var k = 0; k < S.orders.length; k++) if (S.orders[k].id === id) rec = S.orders[k];
      if (!rec) return;
      renderStatus(rec);
      switchView("status");
      checkStatus(id, false);
      startPoll(id);
    });

    $("sheetScroll").addEventListener("click", function (ev) {
      var b = ev.target.closest("button[data-g]");
      if (!b || !S.sheet) return;
      var st = S.sheet;
      var gid = b.getAttribute("data-g");
      var oid = b.getAttribute("data-oid");
      var on = b.classList.contains("is-on");
      var groupBox = b.parentNode;
      Array.prototype.forEach.call(groupBox.children, function (c) { c.classList.remove("is-on"); });
      if (on) { delete st.combo[gid]; }
      else {
        b.classList.add("is-on");
        st.combo[gid] = { id: oid, name: b.getAttribute("data-print") || b.getAttribute("data-name"), qty: 1, price: Number(b.getAttribute("data-price")) || 0 };
      }
      if (st.paint) st.paint();
    });

    $("checkoutForm").addEventListener("submit", submitOrder);
    $("backToCart").addEventListener("click", function () { switchView("cart"); });
    $("clearCartBtn").addEventListener("click", function () {
      S.cart = []; saveCart(); renderCart(); toast("السلة اتفضّت");
    });

    // install prompt
    var deferred = null;
    window.addEventListener("beforeinstallprompt", function (e) {
      e.preventDefault();
      deferred = e;
      $("installBtn").hidden = false;
    });
    $("installBtn").addEventListener("click", function () {
      if (!deferred) { toast("من قايمة المتصفح: أضف للشاشة الرئيسية"); return; }
      deferred.prompt();
      deferred = null;
      $("installBtn").hidden = true;
    });
    window.addEventListener("appinstalled", function () { $("installBtn").hidden = true; });

    // service worker
    if ("serviceWorker" in navigator) {
      window.addEventListener("load", function () {
        navigator.serviceWorker.register("sw.js").catch(function (e) { console.warn("sw", e && e.message); });
      });
    }
  }

  document.addEventListener("DOMContentLoaded", init);
})();
