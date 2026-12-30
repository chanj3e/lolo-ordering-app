/* ============================================================================
   lolo-dashboard/server.js
   سيرفر محلي لداشبورد كاشير لولو.

   - يقدّم ملفات الداشبورد (cashier.html + menu-data.js)
   - يستقبل أوردرات الموقع على POST /api/orders
   - يبعت الأوردرات لايف للداشبورد على GET /api/stream (SSE)
   - يقبل/يرفض على POST /api/orders/:id/accept و /reject
   - طريقة الدفع: POST /api/orders/:id/payment  (cash | instapay | vodafone)
   - صورة التحويل: POST /api/orders/:id/proof (base64) وبتتقرأ على GET /api/proof/:id
     (?download=1 بيحمّلها بنفس اسم الملف الأصلي). الصورة دليل من العميل، مش تأكيد دفع.
   - تأكيد استلام المبلغ بيد الكاشير: POST /api/orders/:id/paid
     (أوردر انستا باي / فودافون كاش مينفعش يتحوّل «جاهز» قبل التأكيد ده)
   - حالة الاستقبال (شغال/مقفول) محفوظة على السيرفر في data/receiving.json،
     وبتتقري على GET /api/receiving و GET /api/state، وبتتغيّر على POST /api/receiving
   - لو الاستقبال مقفول، POST /api/orders بيرفض الأوردر بـ409 وcode=RECEIVING_OFF
   - يحفظ كل حاجة في data/orders.json عشان لو الجهاز قفل الأوردر يفضل موجود

   تشغيل:  node server.js        (بورت 8080 افتراضي، غيّره بـ PORT=9000)
   ========================================================================== */

'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const pushLib = require('./push-lib');

const PORT = Number(process.env.PORT || 8080);
const ROOT = __dirname;
const DATA_DIR = path.join(ROOT, 'data');
const ORDERS_FILE = path.join(DATA_DIR, 'orders.json');
let TOKEN = process.env.DASHBOARD_TOKEN || ''; // لو متحدد، لازم يتقري في الهيدر X-Lolo-Token
/* ولو مش متحدد، بيتولّد مرة واحدة في data/security.json وبيتبعت للداشبورد بعد الباسورد */
const KEEP_ORDERS = 20000; // التقفيلات بترجع لسنين، فبنحفظ الأوردرات كلها
const RECV_FILE = path.join(DATA_DIR, 'receiving.json');
const MENU_FILE = path.join(DATA_DIR, 'menu-state.json');
/* تعديلات المنيو من الداشبورد: أسعار معدّلة + أصناف جديدة.
   منفصلة عن menu-state.json (اللي فيه قفل الأقسام/الأصناف). */
const MENU_EDITS_FILE = path.join(DATA_DIR, 'menu.json');
const MENU_IMG_DIR = path.join(DATA_DIR, 'menu-img');
const DAYS_FILE = path.join(DATA_DIR, 'days.json');
const SETTINGS_FILE = path.join(DATA_DIR, 'settings.json');
const CUST_FILE = path.join(DATA_DIR, 'customers.json');
const SESS_FILE = path.join(DATA_DIR, 'sessions.json');

/* يوم العمل عند لولو: من ١١ الصبح لـ ٤ الفجر. أي أوردر بعد ٤ الفجر بيروح لليوم اللي قبله،
   فالتقفيل اليومي بيقفل ٤ الفجر مش ١٢ بالليل. */
const DAY_START_HOUR = Math.max(0, Math.min(23, Number(process.env.DAY_START_HOUR || 11)));
const DAY_END_HOUR = Math.max(0, Math.min(23, Number(process.env.DAY_END_HOUR || 4)));

/* ساعات استقبال الأوردرات: من ١١ الصبح لـ ٣ الفجر. بره الوقت ده الأوردر بيترفض
   برسالة واضحة، والتطبيق بيوري «مقفول». (يوم التقفيل مختلف: بيقفل ٤ الفجر.) */
const OPEN_HOUR = Math.max(0, Math.min(23, Number(process.env.OPEN_HOUR || 11)));
const CLOSE_HOUR = Math.max(0, Math.min(23, Number(process.env.CLOSE_HOUR || 3)));

/* باسورد الداشبورد الافتراضي — متخزّن مشفّر (scrypt). لو عايز تغيّره:
   DASHBOARD_PASSWORD في start-dashboard.bat أو في البيئة. */
const DEFAULT_PASSWORD_HASH = process.env.DASHBOARD_PASSWORD_HASH || ''; // فاضي في النسخة المنشورة — حط DASHBOARD_PASSWORD في البيئة
const ZONES_FILE = path.join(DATA_DIR, 'zones.json');
const COUPONS_FILE = path.join(DATA_DIR, 'coupons.json');
const PUSH_FILE = path.join(DATA_DIR, 'push.json');
const SEC_FILE = path.join(DATA_DIR, 'security.json');
const CODES_FILE = path.join(DATA_DIR, 'codes.json');
const PROOF_DIR = path.join(DATA_DIR, 'proofs');
const MAX_PROOF_BYTES = 3 * 1024 * 1024;

/* طرق الدفع اللي التطبيق بيبعتها. الاسم اللي بيتعرض على الداشبورد بيتحدد هنا
   (مش من العميل) عشان مفيش حد يكتب اللي هو عايزه على الأوردر. */
const PAY_METHODS = {
  cash: 'الدفع عند الاستلام',
  instapay: 'انستا باي',
  vodafone: 'فودافون كاش'
};
const PAY_LABEL_FROM_TEXT = { 'الدفع عند الاستلام': 'cash', 'كاش عند التسليم': 'cash', 'انستا باي': 'instapay', 'فودافون كاش': 'vodafone' };

/* رسالة الإغلاق اللي بتوصل للتطبيق/الموقع مع رفض الأوردر */
const CLOSED_MESSAGE = 'الخدمة مشغولة دلوقتي — المطعم مش بيستقبل أوردرات دلوقتي. جرّب تاني بعد شوية.';

/* ------------------------------- store ---------------------------------- */

let state = { orders: [], seq: 0 };
let saveTimer = null;

function loadState() {
  try {
    const raw = fs.readFileSync(ORDERS_FILE, 'utf8');
    const o = JSON.parse(raw);
    if (o && Array.isArray(o.orders)) state = { orders: o.orders, seq: o.seq || 0 };
  } catch (e) {
    if (e.code !== 'ENOENT') console.error('مش قادر أقرا orders.json:', e.message);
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
      console.error('مش قادر أحفظ orders.json:', e.message);
    }
  }, 150);
}

/* --------------------------- receiving state ---------------------------- */

/* حالة الاستقبال: true = المطعم بيستقبل أوردرات، false = مقفول.
   بتتحفظ في data/receiving.json فبتفضل زي ما هي لو السيرفر أو الجهاز قفل واشتغل تاني.
   الافتراضي أول مرة = مفتوح، عشان التحديث ميقفلش الأوردرات على حد من غير ما يطلب. */
let receiving = { on: true, updatedAt: null, updatedBy: '' };

function loadReceiving() {
  try {
    const raw = fs.readFileSync(RECV_FILE, 'utf8');
    const o = JSON.parse(raw);
    if (o && typeof o.on === 'boolean') {
      receiving = { on: o.on, updatedAt: o.updatedAt || null, updatedBy: o.updatedBy || '' };
    }
  } catch (e) {
    if (e.code !== 'ENOENT') console.error('مش قادر أقرا receiving.json:', e.message);
  }
}

function saveReceiving() {
  // كتابة فورية (مش مؤجلة) عشان لو السيرفر اتقفل بعد التغيير على طول الحالة تفضل صح
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const tmp = RECV_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(receiving, null, 1));
    fs.renameSync(tmp, RECV_FILE);
  } catch (e) {
    console.error('مش قادر أحفظ receiving.json:', e.message);
  }
}

function publicReceiving() {
  const hoursOpen = isOpenHours();
  const serviceOpen = receiving.on && hoursOpen;
  return {
    receiving: receiving.on,
    hoursOpen,
    serviceOpen,
    hoursText: toAr(OPEN_HOUR) + ' الصبح – ' + toAr(CLOSE_HOUR) + ' الفجر',
    state: serviceOpen ? 'open' : 'closed',
    updatedAt: receiving.updatedAt,
    updatedBy: receiving.updatedBy,
    message: serviceOpen ? '' : (hoursOpen ? CLOSED_MESSAGE : CLOSED_HOURS_MESSAGE)
  };
}

function setReceiving(on, by) {
  const next = !!on;
  const changed = next !== receiving.on;
  receiving = { on: next, updatedAt: new Date().toISOString(), updatedBy: cleanText(by, 60) };
  saveReceiving();
  if (changed) {
    if (next) markDayStarted(by);
    broadcast('recv', publicReceiving());
    broadcastPublic('receiving', publicReceiving());
    broadcast('stats', stats());
    console.log('[' + new Date().toLocaleTimeString('ar-EG') + '] الاستقبال ' + (next ? 'اتشغّل' : 'اتقفل'));
  }
  return receiving;
}

/* -------------------- حالة المنيو (تشغيل/إيقاف) -------------------------- */
/* الكاشير بيوقف قسم أو صنف من تاب «المنيو». الحالة بتتحفظ في data/menu-state.json
   فبتفضل زي ما هي لو السيرفر أو الجهاز قفل. التطبيق بيسأل عليها من /api/menu-state.
   القسم المقفول بيختفي من التطبيق خالص، والصنف المقفول بيفضل ظاهر «غير متاح». */
let menuState = { sections: {}, items: {}, updatedAt: null, updatedBy: '' };

function loadMenuState() {
  try {
    const raw = fs.readFileSync(MENU_FILE, 'utf8');
    const o = JSON.parse(raw);
    if (o && typeof o === 'object') {
      menuState = {
        sections: (o.sections && typeof o.sections === 'object') ? o.sections : {},
        items: (o.items && typeof o.items === 'object') ? o.items : {},
        updatedAt: o.updatedAt || null,
        updatedBy: o.updatedBy || ''
      };
    }
  } catch (e) {
    if (e.code !== 'ENOENT') console.error('مش قادر أقرا menu-state.json:', e.message);
  }
}

function saveMenuState() {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const tmp = MENU_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(menuState, null, 1));
    fs.renameSync(tmp, MENU_FILE);
  } catch (e) {
    console.error('مش قادر أحفظ menu-state.json:', e.message);
  }
}

function publicMenuState() {
  return {
    ok: true,
    sections: menuState.sections,
    items: menuState.items,
    updatedAt: menuState.updatedAt,
    updatedBy: menuState.updatedBy
  };
}

/* kind: 'section' | 'item' — off=true يعني مقفول */
function setMenuTarget(kind, id, off, by) {
  const key = cleanText(id, 80);
  if (!key) return null;
  const bucket = kind === 'section' ? menuState.sections : menuState.items;
  if (off) bucket[key] = true;
  else delete bucket[key];
  menuState.updatedAt = new Date().toISOString();
  menuState.updatedBy = cleanText(by, 60);
  saveMenuState();
  broadcastMenu();
  console.log('[' + new Date().toLocaleTimeString('ar-EG') + '] ' +
    (kind === 'section' ? 'قسم' : 'صنف') + ' ' + key + ' ' + (off ? 'اتقفل' : 'اتفتح'));
  return menuState;
}

/* -------------------- تعديلات المنيو (أسعار + أصناف جديدة) ---------------- */
/* الكاشير بيعدّل سعر أي مقاس من أي قسم، ويضيف أصناف جديدة بصورة.
   كل ده بيتحفظ في data/menu.json وبيوصل التطبيق من /api/menu ومن البث اللحظي،
   فمش محتاج rebuild ولا إعادة تشغيل. */
let menuEdits = { prices: {}, items: [], updatedAt: null, updatedBy: '' };

function loadMenuEdits() {
  try {
    const o = JSON.parse(fs.readFileSync(MENU_EDITS_FILE, 'utf8'));
    if (o && typeof o === 'object') {
      menuEdits = {
        prices: (o.prices && typeof o.prices === 'object') ? o.prices : {},
        items: Array.isArray(o.items) ? o.items : [],
        updatedAt: o.updatedAt || null,
        updatedBy: o.updatedBy || ''
      };
    }
  } catch (e) {
    if (e.code !== 'ENOENT') console.error('مش قادر أقرا menu.json:', e.message);
  }
}

function saveMenuEdits() {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const tmp = MENU_EDITS_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(menuEdits, null, 1));
    fs.renameSync(tmp, MENU_EDITS_FILE);
  } catch (e) {
    console.error('مش قادر أحفظ menu.json:', e.message);
  }
}

function publicMenuEdits() {
  return {
    ok: true,
    prices: menuEdits.prices,
    items: menuEdits.items,
    updatedAt: menuEdits.updatedAt,
    updatedBy: menuEdits.updatedBy
  };
}

function touchMenuEdits(by) {
  menuEdits.updatedAt = new Date().toISOString();
  menuEdits.updatedBy = cleanText(by, 60) || 'dashboard';
  saveMenuEdits();
  broadcastMenu();
}

function broadcastMenu() {
  broadcast('menu', publicMenuState());
  broadcastPublic('menu', Object.assign({}, publicMenuState(), { edits: publicMenuEdits() }));
}

function priceKey(itemId, label) {
  return cleanText(itemId, 90) + '|' + cleanText(label, 60);
}

function setMenuPrice(itemId, label, price, by) {
  const id = cleanText(itemId, 90);
  if (!id) return { error: 'محتاج itemId', code: 'BAD_BODY' };
  const n = Number(price);
  if (!isFinite(n) || n < 0 || n > 99999) return { error: 'السعر مش صح', code: 'BAD_PRICE' };
  menuEdits.prices[priceKey(id, label)] = Math.round(n * 100) / 100;
  /* لو الصنف مضاف من الداشبورد، نحدّث سعره الأساسي كمان عشان يفضل متسق */
  const custom = menuEdits.items.find((x) => x.id === id);
  if (custom && !cleanText(label, 60)) custom.price = Math.round(n * 100) / 100;
  touchMenuEdits(by);
  return { ok: true, key: priceKey(id, label), price: menuEdits.prices[priceKey(id, label)] };
}

function saveMenuPhoto(dataUrl, id) {
  const m = /^data:image\/([a-z0-9.+-]+);base64,([A-Za-z0-9+/=\s]+)$/i.exec(String(dataUrl || ''));
  if (!m) return { error: 'ارفع صورة من الجهاز (JPG أو PNG)', code: 'NOT_IMAGE' };
  const buf = Buffer.from(m[2].replace(/\s+/g, ''), 'base64');
  if (!buf.length) return { error: 'الصورة فاضية', code: 'BAD_PHOTO' };
  if (buf.length > 3 * 1024 * 1024) return { error: 'الصورة كبيرة أوي — خليها أقل من ٣ ميجا', code: 'PHOTO_TOO_BIG' };
  const info = imageInfo(buf);
  if (!info) return { error: 'الملف ده مش صورة', code: 'NOT_IMAGE' };
  if (info.w && info.h && info.w * info.h > 40000000) return { error: 'أبعاد الصورة كبيرة أوي', code: 'PHOTO_TOO_BIG' };
  const ext = info.mime === 'image/png' ? '.png' : info.mime === 'image/webp' ? '.webp' : '.jpg';
  const file = id + ext;
  try {
    fs.mkdirSync(MENU_IMG_DIR, { recursive: true });
    fs.writeFileSync(path.join(MENU_IMG_DIR, file), buf);
  } catch (e) {
    return { error: 'مش قادر أحفظ الصورة: ' + e.message, code: 'PHOTO_SAVE' };
  }
  return { url: '/api/menu-img/' + file };
}

function addMenuItem(body, by) {
  const sectionId = cleanText(body.sectionId, 80);
  const nameAr = cleanText(body.nameAr, 120);
  if (!sectionId) return { error: 'اختار القسم', code: 'BAD_SECTION' };
  if (!nameAr) return { error: 'اكتب اسم الصنف', code: 'BAD_NAME' };
  const price = Number(body.price);
  if (!isFinite(price) || price <= 0 || price > 99999) return { error: 'اكتب سعر صح', code: 'BAD_PRICE' };
  let photo = cleanText(body.photo, 300);
  const seq = (menuEdits.items.reduce((n, x) => Math.max(n, Number(x.seq) || 0), 0)) + 1;
  const id = 'custom-' + Date.now().toString(36) + '-' + seq;
  if (body.photoData) {
    const r = saveMenuPhoto(body.photoData, id);
    if (r.error) return r;
    photo = r.url;
  }
  const rec = {
    id: id,
    seq: seq,
    sectionId: sectionId,
    nameAr: nameAr,
    nameEn: cleanText(body.nameEn, 120),
    desc: cleanText(body.desc, 300),
    price: Math.round(price * 100) / 100,
    photo: photo || '',
    createdAt: new Date().toISOString(),
    createdBy: cleanText(by, 60)
  };
  menuEdits.items.push(rec);
  touchMenuEdits(by);
  console.log('[' + new Date().toLocaleTimeString('ar-EG') + '] صنف جديد: ' + nameAr + ' في ' + sectionId + ' بـ' + rec.price);
  return { ok: true, item: rec };
}

function updateMenuItem(id, body, by) {
  const rec = menuEdits.items.find((x) => x.id === id);
  if (!rec) return { error: 'الصنف مش موجود', code: 'NOT_FOUND' };
  if (body.nameAr != null) rec.nameAr = cleanText(body.nameAr, 120) || rec.nameAr;
  if (body.nameEn != null) rec.nameEn = cleanText(body.nameEn, 120);
  if (body.desc != null) rec.desc = cleanText(body.desc, 300);
  if (body.sectionId != null && cleanText(body.sectionId, 80)) rec.sectionId = cleanText(body.sectionId, 80);
  if (body.price != null) {
    const p = Number(body.price);
    if (!isFinite(p) || p <= 0 || p > 99999) return { error: 'السعر مش صح', code: 'BAD_PRICE' };
    rec.price = Math.round(p * 100) / 100;
  }
  if (body.photoData) {
    const r = saveMenuPhoto(body.photoData, id);
    if (r.error) return r;
    rec.photo = r.url;
  }
  touchMenuEdits(by);
  return { ok: true, item: rec };
}

function deleteMenuItem(id, by) {
  const i = menuEdits.items.findIndex((x) => x.id === id);
  if (i < 0) return { error: 'الصنف مش موجود', code: 'NOT_FOUND' };
  const [rec] = menuEdits.items.splice(i, 1);
  Object.keys(menuEdits.prices).forEach((k) => { if (k.indexOf(id + '|') === 0) delete menuEdits.prices[k]; });
  touchMenuEdits(by);
  console.log('[' + new Date().toLocaleTimeString('ar-EG') + '] صنف اتشال: ' + rec.nameAr);
  return { ok: true, id: id };
}

/* ------------------------ ساعات العمل (قفل الطلب) ----------------------- */
function toAr(n) {
  const map = ['٠', '١', '٢', '٣', '٤', '٥', '٦', '٧', '٨', '٩'];
  return String(n).split('').map((d) => (map[Number(d)] != null ? map[Number(d)] : d)).join('');
}
function isOpenHours(d) {
  const h = (d ? new Date(d) : new Date()).getHours();
  if (OPEN_HOUR === CLOSE_HOUR) return true;
  if (OPEN_HOUR < CLOSE_HOUR) return h >= OPEN_HOUR && h < CLOSE_HOUR;
  return h >= OPEN_HOUR || h < CLOSE_HOUR;
}
const CLOSED_HOURS_MESSAGE = 'المطعم مقفول دلوقتي — بنستقبل أوردرات من ' + toAr(OPEN_HOUR) + ' الصبح لـ ' + toAr(CLOSE_HOUR) + ' الفجر.';

/* ---------------------------- مناطق التوصيل ------------------------------ */
/* القايمة دي اللي صاحب المطعم كتبها بنفسه (ديسمبر ٢٠٢٦) وبيعدّلها من الداشبورد. */
const ZONES_SEED = [
  ['موقف طنطا', 35], ['Chill out', 35], ['الصوالحة', 35], ['معهد الشريف', 35],
  ['الكوبري الأزرق', 40], ['أبو سعيد', 50], ['القنطرة', 35], ['العزبة الجديدة', 35],
  ['جامع الفلاحين', 35], ['ابراج الصيانة', 35], ['مسجد سيدي طلحة', 35], ['تقسيم 4', 35],
  ['مختار الوكيل', 35], ['الفندقية', 35], ['الترعة', 35], ['مستشفى العسكري', 35],
  ['الدراسات الاسلامية', 35], ['المحاربين القديمة', 35], ['شارع جيهان', 35],
  ['المزلقان الدولي', 35], ['مزلقان السلخانة', 35], ['ابراج الفاروق', 35], ['ابراج مكة', 35],
  ['ابراج تحيا مصر', 35], ['ابراج الربيع', 35], ['سكة روينة', 35],
  ['جامعة كفرالشيخ', 30], ['الزراعة', 30], ['الري', 30], ['الأسرة', 30], ['حي الأطباء', 30],
  ['صنعاء دوران المحافظة', 30], ['سيتي كلوب', 30], ['الاستاد', 30], ['النبوي المهندس', 30],
  ['الخليفة', 30], ['شارع المصنع', 30], ['الموقف القديم', 30], ['منطقة ال47', 30],
  ['هيئة قضايا الدولة', 30], ['الضرائب', 30], ['مستشفى الزهراء', 30], ['تقسيم المحافظة', 30],
  ['شارع الجيش', 30], ['بنزينة الوطنية', 30], ['معهد الخدمة', 30], ['تقسيم 2', 30],
  ['ميت علوان', 30], ['مستشفى العام', 30],
  ['القرضا', 60], ['الحمراوي', 50], ['سخا', 45], ['عزبة يونس', 45], ['بنزينة أبو حطب', 45], ['أبو عمر', 45]
];
let zones = [];

function loadZones() {
  let existed = true;
  try {
    const o = JSON.parse(fs.readFileSync(ZONES_FILE, 'utf8'));
    if (o && Array.isArray(o.zones)) zones = o.zones.filter((z) => z && z.name).map((z, i) => ({ id: z.id || 'z' + (i + 1), name: String(z.name).slice(0, 60), fee: Math.max(0, Math.min(300, Number(z.fee) || 0)) }));
  } catch (e) {
    existed = false;
    if (e.code !== 'ENOENT') console.error('مش قادر أقرا zones.json:', e.message);
  }
  if (!existed && !zones.length) {
    zones = ZONES_SEED.map(([name, fee], i) => ({ id: 'z' + (i + 1), name, fee }));
    saveZones();
  }
}
function saveZones() {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const tmp = ZONES_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify({ zones }, null, 1));
    fs.renameSync(tmp, ZONES_FILE);
  } catch (e) { console.error('مش قادر أحفظ zones.json:', e.message); }
}
function publicZones() { return { ok: true, zones: zones.map((z) => ({ id: z.id, name: z.name, fee: z.fee })) }; }
function findZone(v) {
  const k = cleanText(v, 60);
  if (!k) return null;
  return zones.find((z) => z.id === k) || zones.find((z) => z.name === k) || null;
}
function setZones(list, by) {
  const next = [];
  (Array.isArray(list) ? list : []).forEach((z, i) => {
    const name = cleanText(z && z.name, 60);
    if (!name) return;
    next.push({ id: cleanText((z && z.id) || '', 20) || 'z' + (i + 1), name, fee: Math.max(0, Math.min(300, Number(z && z.fee) || 0)) });
  });
  zones = next;
  saveZones();
  broadcast('zones', publicZones());
  broadcastPublic('zones', publicZones());
  return zones;
}

/* ------------------------------ الكوبونات -------------------------------- */
/* كود خصم: نسبة أو مبلغ، بحد أدنى للأوردر، وبتاريخ انتهاء وحد استخدام. */
let coupons = [];

function loadCoupons() {
  try {
    const o = JSON.parse(fs.readFileSync(COUPONS_FILE, 'utf8'));
    if (o && Array.isArray(o.coupons)) coupons = o.coupons;
  } catch (e) { if (e.code !== 'ENOENT') console.error('مش قادر أقرا coupons.json:', e.message); }
}
function saveCoupons() {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const tmp = COUPONS_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify({ coupons }, null, 1));
    fs.renameSync(tmp, COUPONS_FILE);
  } catch (e) { console.error('مش قادر أحفظ coupons.json:', e.message); }
}
function normCode(v) { return String(v == null ? '' : v).trim().toUpperCase().replace(/\s+/g, '').slice(0, 24); }
function findCoupon(code) {
  const c = normCode(code);
  if (!c) return null;
  return coupons.find((x) => normCode(x.code) === c) || null;
}
function publicCoupon(c) {
  return { code: c.code, type: c.type, value: c.value, min: c.min || 0, active: c.active !== false, expiresAt: c.expiresAt || null, limit: c.limit || 0, used: c.used || 0 };
}
function checkCoupon(code, subtotal) {
  const c = findCoupon(code);
  const sub = Number(subtotal) || 0;
  if (!c) return { ok: false, code: 'NOT_FOUND', message: 'الكود مش موجود' };
  if (c.active === false) return { ok: false, code: 'INACTIVE', message: 'الكود متوقف' };
  if (c.expiresAt && Date.parse(c.expiresAt) < Date.now()) return { ok: false, code: 'EXPIRED', message: 'الكود خلصت مدته' };
  if (c.limit && (c.used || 0) >= c.limit) return { ok: false, code: 'USED_UP', message: 'الكود خلص' };
  if (c.min && sub < Number(c.min)) return { ok: false, code: 'MIN', message: 'الكود للأوردرات من ' + c.min + ' ج.م' };
  let discount = c.type === 'percent' ? Math.round(sub * (Number(c.value) || 0) / 100) : Math.round(Number(c.value) || 0);
  discount = Math.max(0, Math.min(sub, discount));
  return { ok: true, code: c.code, type: c.type, value: c.value, discount, message: 'الخصم ' + discount + ' ج.م' };
}

/* ------------------------- أكواد التحقق والاسترجاع ------------------------ */
/* مفيش SMS (محتاج مزوّد بفلوس)، فالكود بيظهر في الداشبورد والكاشير بيقوله للعميل
   على التليفون. صالح ١٥ دقيقة. */
let codes = {};

function loadCodes() {
  try {
    const o = JSON.parse(fs.readFileSync(CODES_FILE, 'utf8'));
    if (o && o.codes && typeof o.codes === 'object') codes = o.codes;
  } catch (e) { if (e.code !== 'ENOENT') console.error('مش قادر أقرا codes.json:', e.message); }
}
function saveCodes() {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const tmp = CODES_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify({ codes }, null, 1));
    fs.renameSync(tmp, CODES_FILE);
  } catch (e) { console.error('مش قادر أحفظ codes.json:', e.message); }
}
function newCode(phone, type) {
  const code = String(crypto.randomInt(100000, 1000000));
  codes[phone] = { code, type, createdAt: new Date().toISOString(), expiresAt: Date.now() + 15 * 60 * 1000 };
  saveCodes();
  broadcast('codes', publicCodes());
  return code;
}
function checkCode(phone, code, type) {
  const c = codes[phone];
  if (!c) return false;
  if (Date.now() > (c.expiresAt || 0)) return false;
  if (type && c.type !== type) return false;
  return String(c.code) === String(code || '').trim();
}
function publicCodes() {
  return Object.keys(codes).map((ph) => ({
    phone: ph,
    name: customers[ph] ? (customers[ph].name || '') : '',
    code: codes[ph].code,
    type: codes[ph].type,
    expiresAt: codes[ph].expiresAt
  })).sort((a, b) => (b.expiresAt || 0) - (a.expiresAt || 0));
}

/* ------------------------------ إشعارات الويب ---------------------------- */
/* Web Push من غير أي خدمة بفلوس: مفاتيح VAPID بتتولد على السيرفر، والاشتراك
   بيتخزن، والإشعار بيتبعت مشفّر (aes128gcm) على endpoint المتصفح. */
let push = { publicKey: '', privateKey: '', subs: [] };

function b64u(buf) { return pushLib.b64u(buf); }
function fromB64u(str) { return pushLib.fromB64u(str); }

function encryptPush(payloadObj, sub) {
  return pushLib.encrypt(payloadObj, sub.keys).body;
}

function vapidHeader(endpoint) {
  return pushLib.vapidHeader(endpoint, push.privateKey, push.publicKey);
}

function loadPush() {
  try {
    const o = JSON.parse(fs.readFileSync(PUSH_FILE, 'utf8'));
    if (o && o.publicKey && o.privateKey) push = { publicKey: o.publicKey, privateKey: o.privateKey, subs: Array.isArray(o.subs) ? o.subs : [] };
  } catch (e) { if (e.code !== 'ENOENT') console.error('مش قادر أقرا push.json:', e.message); }
  ensureVapid();
}
function savePush() {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const tmp = PUSH_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(push, null, 1));
    fs.renameSync(tmp, PUSH_FILE);
  } catch (e) { console.error('مش قادر أحفظ push.json:', e.message); }
}
function ensureVapid() {
  if (push.publicKey && push.privateKey) return;
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const spki = publicKey.export({ type: 'spki', format: 'der' });
  push.publicKey = b64u(spki.slice(spki.length - 65));
  push.privateKey = privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64');
  push.subs = push.subs || [];
  savePush();
}

function addPushSub(sub, orderId, phone) {
  if (!sub || !sub.endpoint || !sub.keys || !sub.keys.p256dh || !sub.keys.auth) return null;
  const rec = { endpoint: String(sub.endpoint).slice(0, 500), keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth }, orderId: cleanText(orderId, 60), phone: normPhone(phone), createdAt: new Date().toISOString() };
  push.subs = (push.subs || []).filter((x) => x.endpoint !== rec.endpoint);
  push.subs.push(rec);
  if (push.subs.length > 2000) push.subs = push.subs.slice(-2000);
  savePush();
  return rec;
}

async function sendPushTo(rec, payload) {
  try {
    const body = encryptPush(payload, rec);
    const r = await fetch(rec.endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/octet-stream',
        'Content-Encoding': 'aes128gcm',
        TTL: '3600',
        Urgency: 'high',
        Authorization: vapidHeader(rec.endpoint)
      },
      body
    });
    if (r.status === 404 || r.status === 410) {
      push.subs = push.subs.filter((x) => x.endpoint !== rec.endpoint);
      savePush();
    }
    return r.status;
  } catch (e) {
    return 0;
  }
}

/* بيتبعت لما حالة الأوردر تتغير: العميل يعرف إن أوردره اتقبل أو بقى جاهز */
async function notifyOrder(order, title, bodyText) {
  if (!order || !push.subs || !push.subs.length) return;
  const mine = push.subs.filter((s) => (s.orderId && s.orderId === order.id) || (s.phone && s.phone === normPhone(order.customer && order.customer.phone)));
  if (!mine.length) return;
  const payload = {
    title: title || 'لولو',
    body: bodyText || '',
    orderId: order.id,
    number: order.seq || order.number || '',
    status: order.status,
    url: '/order-status.html?id=' + encodeURIComponent(order.id),
    tag: 'lolo-' + order.id
  };
  /* سجل اختياري للإشعارات (للدعم والاختبار): LOLO_PUSH_LOG=/path/file.jsonl */
  if (process.env.LOLO_PUSH_LOG) {
    try {
      fs.appendFileSync(process.env.LOLO_PUSH_LOG, JSON.stringify({ at: new Date().toISOString(), to: mine.length, title: payload.title, body: payload.body, status: payload.status, number: payload.number }) + '\n');
    } catch (e) { /* السجل مش حرج */ }
  }
  for (const rec of mine) {
    sendPushTo(rec, payload).catch(() => {});
  }
}

/* سؤال «وصل أوردرك؟»: بيتبعت للعميل بعد ١٠ دقايق من ما الأوردر يطلع مع الدليفري.
   الفحص دوري كل ١٥ ثانية، والوقت متخزن على الأوردر نفسه فمش بيضيع لو السيرفر اتقفل وفتح. */
/* الافتراضي ١٠ دقايق زي ما صاحب المطعم طلب. LOLO_ARRIVAL_ASK_MS للتجربة بس. */
const ARRIVAL_ASK_MS = Number(process.env.LOLO_ARRIVAL_ASK_MS) > 0 ? Number(process.env.LOLO_ARRIVAL_ASK_MS) : 10 * 60 * 1000;

function arrivalSweep() {
  const now = Date.now();
  let changed = false;
  state.orders.forEach((o) => {
    if (o.status !== 'out_for_delivery') return;
    if (o.arrivalAskedAt) return;
    const due = o.arrivalDueAt ? Date.parse(o.arrivalDueAt) : 0;
    if (!due) {
      o.arrivalDueAt = new Date((o.outAt ? Date.parse(o.outAt) : now) + ARRIVAL_ASK_MS).toISOString();
      changed = true;
      return;
    }
    if (now < due) return;
    o.arrivalAskedAt = new Date().toISOString();
    changed = true;
    notifyOrder(o, 'وصل أوردرك؟ — لولو', 'أوردر #' + (o.seq || o.number) + ' المفروض يكون وصلك. افتح الأوردر وأكد لنا إنه وصل.').catch(() => {});
    broadcast('update', o);
    console.log('[' + new Date().toLocaleTimeString('ar-EG') + '] سؤال وصول لأوردر #' + o.number);
  });
  if (changed) saveState();
}

/* --------------------------- أمان الداشبورد ------------------------------ */
/* الباسورد مشفّر (scrypt) جوّه البيلد، والتوكن بيتولد أول تشغيل في data/security.json
   وبيتبعت للداشبورد بعد ما تتفتح بالباسورد. */
let security = { token: '', passwordHash: DEFAULT_PASSWORD_HASH };

function loadSecurity() {
  try {
    const o = JSON.parse(fs.readFileSync(SEC_FILE, 'utf8'));
    if (o && typeof o === 'object') {
      security = {
        token: o.token || '',
        passwordHash: o.passwordHash || DEFAULT_PASSWORD_HASH
      };
    }
  } catch (e) { if (e.code !== 'ENOENT') console.error('مش قادر أقرا security.json:', e.message); }
  if (!security.token) {
    security.token = crypto.randomBytes(24).toString('hex');
    saveSecurity();
  }
  if (!TOKEN) TOKEN = security.token;
}
function saveSecurity() {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const tmp = SEC_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(security, null, 1));
    fs.renameSync(tmp, SEC_FILE);
  } catch (e) { console.error('مش قادر أحفظ security.json:', e.message); }
}
function checkDashPassword(pw) {
  const given = String(pw == null ? '' : pw).trim();
  const envPw = String(process.env.DASHBOARD_PASSWORD || '').trim();
  if (envPw) return given === envPw;
  const hash = security.passwordHash || DEFAULT_PASSWORD_HASH;
  if (!hash || hash.indexOf('scrypt$') !== 0) return false;
  return checkPassword(given, hash);
}

/* ------------------------------- SSE ------------------------------------ */

const clients = new Set();
/* مشتركين /api/menu-stream — العملاء/الموقع. بيوصلهم حالة المنيو والاستقبال بس،
   مفيش أي أوردر ولا بيانات عملاء. */
const publicClients = new Set();

function broadcast(event, data) {
  const payload = 'event: ' + event + '\ndata: ' + JSON.stringify(data) + '\n\n';
  for (const res of clients) {
    try { res.write(payload); } catch (e) { clients.delete(res); }
  }
}

function broadcastPublic(event, data) {
  if (!publicClients.size) return;
  const payload = 'event: ' + event + '\ndata: ' + JSON.stringify(data) + '\n\n';
  for (const res of publicClients) {
    try { res.write(payload); } catch (e) { publicClients.delete(res); }
  }
}

/* ---------------------------- helpers ----------------------------------- */

function json(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type, X-Lolo-Token',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS'
  });
  res.end(body);
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > (limit || 256 * 1024)) { reject(new Error('body too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw) return resolve({});
      try { resolve(JSON.parse(raw)); } catch (e) { reject(new Error('JSON غير صالح')); }
    });
    req.on('error', reject);
  });
}

function pad2(n) { return n < 10 ? '0' + n : String(n); }

/* مفتاح يوم العمل: أي وقت قبل ٤ الفجر بيتبع اليوم اللي قبله */
function bizDayKey(d) {
  const x = d ? new Date(d) : new Date();
  if (isNaN(x.getTime())) return '';
  const y = new Date(x.getTime());
  if (y.getHours() < DAY_END_HOUR) y.setDate(y.getDate() - 1);
  return y.getFullYear() + '-' + pad2(y.getMonth() + 1) + '-' + pad2(y.getDate());
}
function dayKey(d) { return bizDayKey(d); }

/* ------------------------- أيام العمل (العد والتصفية) -------------------- */
/* كل يوم عمل ليه عدّاد: seq. التصفية بتخلي clearedAt = وقت الضغط وترجّع العدّاد لصفر،
   فالأوردر الجديد يبدأ من ١ من غير ما يتمسح أي أوردر قديم. */
let days = {};
let daysTimer = null;

function loadDays() {
  try {
    const o = JSON.parse(fs.readFileSync(DAYS_FILE, 'utf8'));
    if (o && o.days && typeof o.days === 'object') days = o.days;
  } catch (e) {
    if (e.code !== 'ENOENT') console.error('مش قادر أقرا days.json:', e.message);
  }
}
function saveDays() {
  if (daysTimer) return;
  daysTimer = setTimeout(() => {
    daysTimer = null;
    try {
      fs.mkdirSync(DATA_DIR, { recursive: true });
      const tmp = DAYS_FILE + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify({ days }, null, 1));
      fs.renameSync(tmp, DAYS_FILE);
    } catch (e) {
      console.error('مش قادر أحفظ days.json:', e.message);
    }
  }, 120);
}
function dayState(key) {
  const k = key || bizDayKey();
  if (!days[k]) days[k] = { seq: 0, startedAt: null, clearedAt: null, clearedSeq: 0 };
  return days[k];
}
function publicDay() {
  const k = bizDayKey();
  const d = dayState(k);
  return {
    dayKey: k,
    seq: d.seq || 0,
    startedAt: d.startedAt || null,
    clearedAt: d.clearedAt || null,
    clearedSeq: d.clearedSeq || 0,
    dayStartHour: DAY_START_HOUR,
    dayEndHour: DAY_END_HOUR,
    serverTime: new Date().toISOString()
  };
}
function nextSeq() {
  const d = dayState();
  d.seq = (d.seq || 0) + 1;
  saveDays();
  return d.seq;
}
/* «العد بيبدأ من أول ما تشغّل الخدمة» — بنسجل أول لحظة اتشغّل فيها الاستقبال في اليوم */
function markDayStarted(by) {
  const d = dayState();
  if (d.startedAt) return;
  d.startedAt = new Date().toISOString();
  d.startedBy = cleanText(by, 60);
  saveDays();
  broadcast('day', publicDay());
}
function clearDay(by) {
  const d = dayState();
  d.clearedAt = new Date().toISOString();
  d.clearedSeq = d.seq || 0;
  d.seq = 0;
  d.clearedBy = cleanText(by, 60);
  saveDays();
  broadcast('day', publicDay());
  console.log('[' + new Date().toLocaleTimeString('ar-EG') + '] تصفية — العد رجع من ١');
  return publicDay();
}
/* الأوردر ظاهر في شاشة النهاردة؟ (نفس يوم العمل، وبعد آخر تصفية) */
/* الأوردرات اللي لسه شغالة (بتفضل ظاهرة على شاشة الكاشير) */
const ST_LIVE = ['pending', 'accepted', 'ready', 'out_for_delivery'];
/* الأوردرات اللي بتتحسب في المبيعات والتقفيلات */
const ST_COUNTED = ['accepted', 'ready', 'out_for_delivery', 'delivered'];
/* استلام من الفرع / تيك أواي / صالة: مفيش دليفري ومفيش «في الطريق» */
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

function publicOrder(o) {
  return o;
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

/* ---------------------------- الإعدادات --------------------------------- */
/* دلوقتي رسوم الدليفري بس. بتتحفظ في data/settings.json، والتطبيق بيقراها من /api/config
   فبتتغيّر من الداشبورد من غير ما حد يلمس كود. */
let settings = { deliveryFee: 0 };

function loadSettings() {
  try {
    const o = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8'));
    if (o && typeof o === 'object') settings = { deliveryFee: Math.max(0, Math.min(500, Number(o.deliveryFee) || 0)) };
  } catch (e) {
    if (e.code !== 'ENOENT') console.error('مش قادر أقرا settings.json:', e.message);
  }
}
function saveSettings() {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const tmp = SETTINGS_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(settings, null, 1));
    fs.renameSync(tmp, SETTINGS_FILE);
  } catch (e) {
    console.error('مش قادر أحفظ settings.json:', e.message);
  }
}
function publicSettings() {
  return { deliveryFee: Number(settings.deliveryFee) || 0, dayStartHour: DAY_START_HOUR, dayEndHour: DAY_END_HOUR };
}

/* ------------------------- حسابات العملاء -------------------------------- */
/* العميل بيعمل حساب برقم موبايل وباسورد (الباسورد متخزّن scrypt + salt، مش نص).
   الأوردرات بتتربط بالرقم، فأوردراته القديمة (حتى اللي عملها كضيف) بتظهرله بعد ما يسجل. */
let customers = {};
let sessions = {};

function loadCustomers() {
  try {
    const o = JSON.parse(fs.readFileSync(CUST_FILE, 'utf8'));
    if (o && o.customers && typeof o.customers === 'object') customers = o.customers;
  } catch (e) {
    if (e.code !== 'ENOENT') console.error('مش قادر أقرا customers.json:', e.message);
  }
}
function saveCustomers() {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const tmp = CUST_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify({ customers }, null, 1));
    fs.renameSync(tmp, CUST_FILE);
  } catch (e) {
    console.error('مش قادر أحفظ customers.json:', e.message);
  }
}
function loadSessions() {
  try {
    const o = JSON.parse(fs.readFileSync(SESS_FILE, 'utf8'));
    if (o && o.sessions && typeof o.sessions === 'object') sessions = o.sessions;
  } catch (e) {
    if (e.code !== 'ENOENT') console.error('مش قادر أقرا sessions.json:', e.message);
  }
}
function saveSessions() {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const tmp = SESS_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify({ sessions }, null, 1));
    fs.renameSync(tmp, SESS_FILE);
  } catch (e) {
    console.error('مش قادر أحفظ sessions.json:', e.message);
  }
}
function normPhone(v) {
  let d = String(v == null ? '' : v).replace(/\D+/g, '');
  if (d.indexOf('0020') === 0) d = d.slice(4);
  if (d.indexOf('20') === 0 && d.length === 12) d = '0' + d.slice(2);
  return d.slice(0, 15);
}
function hashPassword(pw) {
  const salt = crypto.randomBytes(16).toString('hex');
  const h = crypto.scryptSync(String(pw), salt, 32).toString('hex');
  return 'scrypt$' + salt + '$' + h;
}
function checkPassword(pw, stored) {
  const p = String(stored || '').split('$');
  if (p.length !== 3 || p[0] !== 'scrypt') return false;
  const h = crypto.scryptSync(String(pw), p[1], 32).toString('hex');
  const a = Buffer.from(h, 'hex');
  const b = Buffer.from(p[2], 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
function newSession(phone) {
  const t = crypto.randomBytes(24).toString('hex');
  sessions[t] = { phone, createdAt: new Date().toISOString() };
  saveSessions();
  return t;
}
function customerAuth(req, u) {
  let t = '';
  const h = String(req.headers.authorization || '');
  if (h.toLowerCase().indexOf('bearer ') === 0) t = h.slice(7).trim();
  if (!t && u && u.searchParams) t = u.searchParams.get('t') || '';
  const sess = t ? sessions[t] : null;
  if (!sess) return null;
  const c = customers[sess.phone];
  if (!c) return null;
  return { phone: sess.phone, customer: c, token: t };
}
function publicCustomer(c) {
  return {
    phone: c.phone,
    name: c.name || '',
    createdAt: c.createdAt || null,
    verified: !!c.verified,
    addresses: (c.addresses || []).slice(-8),
    favourites: (c.favorites || []).slice(0, 60)
  };
}
function customerOrders(phone) {
  const ph = normPhone(phone);
  return state.orders.filter((o) => normPhone(o.customer && o.customer.phone) === ph);
}
function addUnique(arr, v) {
  const x = cleanText(v, 300);
  if (x && arr.indexOf(x) < 0) arr.push(x);
}

function cleanText(v, max) {
  if (v == null) return '';
  return String(v).replace(/\s+/g, ' ').trim().slice(0, max || 200);
}

/* نوع الكومبو على السطر: '' = كومبو عادي، 'drink' = معاه مشروب، 'fries' = معاه بطاطس.
   بنقبل الشكلين ('drink' والشكل القديم 'offerDrink') وبنوحّدهم على 'drink'/'fries'
   عشان الداشبورد والريسيت يطبعوا «معاه مشروب/معاه بطاطس» صح مهما كانت نسخة التطبيق. */
function comboKindOf(v) {
  const k = String(v == null ? '' : v).trim().toLowerCase().replace(/[\s_-]+/g, '');
  if (k === 'drink' || k === 'offerdrink') return 'drink';
  if (k === 'fries' || k === 'offerfries') return 'fries';
  return '';
}

/* ----------------------------- صور التحويل ------------------------------ */
/* بنتأكد إن اللي وصلنا صورة فعلًا من أول بايتات الملف (مش من اللي العميل بيقوله)،
   وبنطلع المقاس عشان نرفض الصور الصغيرة أوي اللي مش هتوضّح حاجة للكاشير. */
function imageInfo(buf) {
  if (!buf || buf.length < 24) return null;
  if (buf[0] === 0xFF && buf[1] === 0xD8 && buf[2] === 0xFF) {
    let i = 2;
    while (i < buf.length - 9) {
      if (buf[i] !== 0xFF) { i++; continue; }
      const m = buf[i + 1];
      if (m === 0xD8 || m === 0x01 || (m >= 0xD0 && m <= 0xD7)) { i += 2; continue; }
      const len = buf.readUInt16BE(i + 2);
      if (m >= 0xC0 && m <= 0xCF && m !== 0xC4 && m !== 0xC8 && m !== 0xCC) {
        return { mime: 'image/jpeg', h: buf.readUInt16BE(i + 5), w: buf.readUInt16BE(i + 7) };
      }
      if (len < 2) break;
      i += 2 + len;
    }
    return { mime: 'image/jpeg', w: 0, h: 0 };
  }
  if (buf.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]))) {
    return { mime: 'image/png', w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
  }
  if (buf.slice(0, 4).toString('ascii') === 'RIFF' && buf.slice(8, 12).toString('ascii') === 'WEBP') {
    return { mime: 'image/webp', w: 0, h: 0 };
  }
  return null;
}

/* --------------------------- order creation ------------------------------ */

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
  const dvRaw = zone ? zone.fee : (raw.deliveryFee != null ? raw.deliveryFee : (raw.delivery != null ? raw.delivery : settings.deliveryFee));
  const delivery = Math.max(0, Math.min(500, Number(dvRaw) || 0));
  /* الكوبون: بيقلل سعر الأصناف بس، الدليفري زي ما هو */
  const cp = raw.coupon ? checkCoupon(raw.coupon, itemsTotal) : null;
  const discount = cp && cp.ok ? cp.discount : 0;
  const itemsNet = Math.max(0, itemsTotal - discount);
  const subtotal = itemsNet;
  const total = itemsNet + delivery;
  const cust = raw.customer || {};
  const phone = normPhone(cust.phone || raw.phone);
  const acc = phone ? customers[phone] : null;
  const addr = cleanText(cust.address || cust.addr || raw.address, 300);
  if (acc) {
    acc.addresses = acc.addresses || [];
    if (addr) addUnique(acc.addresses, addr);
    saveCustomers();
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

/* ---------------------------- demo order --------------------------------- */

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

/* ---------------------------- static files ------------------------------- */

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.manifest': 'application/manifest+json; charset=utf-8',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.mp3': 'audio/mpeg',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.map': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8'
};

function serveStatic(req, res, pathname) {
  let rel = decodeURIComponent(pathname);
  if (rel === '/' || rel === '') rel = '/cashier.html';
  /* المسار بيتطبّع قبل أي فحص. قبل كده الفحص كان على rel الخام، فـ
     /x/../data/orders.json أو /./data/orders.json كانوا بيعدّوا الفحص
     وبيوصلوا لملفات فيها أوردرات العملاء (أسامي، موبايلات، عناوين).
     دلوقتي الفحص على المسار بعد التطبيع، وبيتشاف بحروف صغيرة عشان
     ويندوز مش بيفرّق بين DATA و data. */
  const norm = path.normalize(rel).replace(/\\/g, '/');
  const lower = norm.toLowerCase();
  if (lower === '/data' || lower.startsWith('/data/') || lower.indexOf('data/') === 0) {
    return json(res, 403, { error: 'forbidden' });
  }
  let full = path.join(ROOT, norm.replace(/^([/\\])+/, ''));
  if (!full.startsWith(ROOT)) return json(res, 403, { error: 'forbidden' });

  fs.stat(full, (err, st) => {
    // مجلد من غير سلاش في الآخر؟ نحوّله لسلاش
    if (!err && st.isDirectory() && !rel.endsWith('/')) {
      res.writeHead(301, { Location: rel + '/' });
      return res.end();
    }
    // مجلد: نقدّم index.html جواه (ده اللي بيخلي /lolo-app/ تشتغل)
    if (!err && st.isDirectory()) {
      full = path.join(full, 'index.html');
      try {
        const s2 = fs.statSync(full);
        if (!s2.isFile()) throw new Error('no index');
      } catch (e) {
        res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end('<!doctype html><meta charset="utf-8"><body style="font-family:Tahoma;background:#0c0e13;color:#eee;padding:40px">'
          + '<h3>المسار ' + rel + ' موجود بس مفيش index.html جواه</h3>'
          + '<p>حط ملفات التطبيق (وأهمها index.html) جوه المجلد ده.</p></body>');
      }
    }
    if (err || !fs.existsSync(full) || !fs.statSync(full).isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('مش موجود');
    }
    st = fs.statSync(full);
    const ext = path.extname(full).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Content-Length': st.size,
      'Cache-Control': ext === '.html' ? 'no-store' : (ext === '.js' || ext === '.png' ? 'public, max-age=604800' : 'no-cache')
    });
    fs.createReadStream(full).pipe(res);
  });
}

/* ------------------------------- router --------------------------------- */

const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://' + (req.headers.host || 'localhost'));
  const p = u.pathname;
  const method = req.method || 'GET';

  if (method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'Content-Type, X-Lolo-Token',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Max-Age': '86400'
    });
    return res.end();
  }

  try {
    /* ---------- read side ---------- */
    if (p === '/api/health') return json(res, 200, { ok: true, time: new Date().toISOString(), receiving: receiving.on });

    /* /api/state فيه كل الأوردرات بأسامي وموبايلات وعناوين العملاء — للداشبورد بس.
       التطبيق والموقع مش محتاجينه: بيقروا /api/receiving و /api/orders/:id. */
    if (p === '/api/state') {
      if (TOKEN && req.headers['x-lolo-token'] !== TOKEN) return json(res, 401, { error: 'token' });
      return json(res, 200, {
        serverTime: new Date().toISOString(),
        receiving: receiving.on,
        receivingState: publicReceiving(),
        menuState: publicMenuState(),
        day: publicDay(),
        settings: publicSettings(),
        stats: stats(),
        orders: state.orders.slice(-200)
      });
    }

    /* حالة الاستقبال بس — خفيف عشان التطبيق يسأل عليه كل شوية */
    if (p === '/api/receiving' && method === 'GET') {
      return json(res, 200, Object.assign({ ok: true, serverTime: new Date().toISOString() }, publicReceiving()));
    }

    /* الداشبورد بيغيّر الحالة من هنا */
    if (p === '/api/receiving' && method === 'POST') {
      if (TOKEN && req.headers['x-lolo-token'] !== TOKEN) return json(res, 401, { error: 'token' });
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
      return json(res, 200, { ok: true, token: TOKEN });
    }

    /* ---------- مناطق التوصيل ---------- */
    if (p === '/api/zones' && method === 'GET') {
      return json(res, 200, publicZones());
    }
    if (p === '/api/zones' && method === 'POST') {
      if (TOKEN && req.headers['x-lolo-token'] !== TOKEN) return json(res, 401, { error: 'token' });
      const body = await readBody(req).catch(() => ({}));
      if (!Array.isArray(body.zones)) return json(res, 400, { error: 'محتاج zones: []', code: 'BAD_BODY' });
      setZones(body.zones, body.by || 'dashboard');
      return json(res, 200, publicZones());
    }

    /* ---------- الكوبونات ---------- */
    if (p === '/api/coupons' && method === 'GET') {
      if (TOKEN && req.headers['x-lolo-token'] !== TOKEN) return json(res, 401, { error: 'token' });
      return json(res, 200, { ok: true, coupons: coupons.map(publicCoupon) });
    }
    if (p === '/api/coupons' && method === 'POST') {
      if (TOKEN && req.headers['x-lolo-token'] !== TOKEN) return json(res, 401, { error: 'token' });
      const body = await readBody(req).catch(() => ({}));
      if (body.del) {
        const code = normCode(body.del);
        coupons = coupons.filter((c) => normCode(c.code) !== code);
        saveCoupons();
        return json(res, 200, { ok: true, coupons: coupons.map(publicCoupon) });
      }
      const code = normCode(body.code);
      if (!code || code.length < 3) return json(res, 400, { ok: false, code: 'BAD_CODE', message: 'الكود قصير' });
      const type = body.type === 'amount' ? 'amount' : 'percent';
      const value = Math.max(0, Number(body.value) || 0);
      if (type === 'percent' && value > 90) return json(res, 400, { ok: false, code: 'BAD_VALUE', message: 'النسبة كبيرة أوي' });
      const rec = {
        code,
        type,
        value,
        min: Math.max(0, Number(body.min) || 0),
        active: body.active === undefined ? true : !!body.active,
        expiresAt: body.expiresAt ? String(body.expiresAt).slice(0, 10) : null,
        limit: Math.max(0, Number(body.limit) || 0),
        used: 0,
        createdAt: new Date().toISOString()
      };
      const old = findCoupon(code);
      if (old) rec.used = old.used || 0;
      coupons = coupons.filter((c) => normCode(c.code) !== code);
      coupons.push(rec);
      saveCoupons();
      return json(res, 200, { ok: true, coupon: publicCoupon(rec), coupons: coupons.map(publicCoupon) });
    }
    if (p === '/api/coupon/check' && method === 'POST') {
      const body = await readBody(req).catch(() => ({}));
      const r = checkCoupon(body.code, body.subtotal);
      return json(res, r.ok ? 200 : 200, r);
    }

    /* ---------- أكواد التحقق والاسترجاع (الكاشير بيقراها من الداشبورد) ---------- */
    if (p === '/api/codes' && method === 'GET') {
      if (TOKEN && req.headers['x-lolo-token'] !== TOKEN) return json(res, 401, { error: 'token' });
      return json(res, 200, { ok: true, codes: publicCodes() });
    }
    if (p === '/api/codes/clear' && method === 'POST') {
      if (TOKEN && req.headers['x-lolo-token'] !== TOKEN) return json(res, 401, { error: 'token' });
      const body = await readBody(req).catch(() => ({}));
      const ph = normPhone(body.phone);
      if (ph) { delete codes[ph]; saveCodes(); }
      return json(res, 200, { ok: true, codes: publicCodes() });
    }

    /* ---------- إشعارات الويب ---------- */
    if (p === '/api/push/key' && method === 'GET') {
      return json(res, 200, { ok: true, publicKey: push.publicKey });
    }
    if (p === '/api/push/subscribe' && method === 'POST') {
      const body = await readBody(req).catch(() => ({}));
      const rec = addPushSub(body.subscription, body.orderId, body.phone);
      if (!rec) return json(res, 400, { ok: false, code: 'BAD_SUB', message: 'اشتراك غير صالح' });
      return json(res, 201, { ok: true, count: push.subs.length });
    }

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
      if (TOKEN && req.headers['x-lolo-token'] !== TOKEN) return json(res, 401, { error: 'token' });
      return json(res, 200, Object.assign({ ok: true }, publicSettings()));
    }
    if (p === '/api/settings' && method === 'POST') {
      if (TOKEN && req.headers['x-lolo-token'] !== TOKEN) return json(res, 401, { error: 'token' });
      const body = await readBody(req).catch(() => ({}));
      if (body.deliveryFee !== undefined) {
        settings.deliveryFee = Math.max(0, Math.min(500, Number(body.deliveryFee) || 0));
        saveSettings();
        broadcast('settings', publicSettings());
        broadcastPublic('settings', publicSettings());
      }
      return json(res, 200, Object.assign({ ok: true }, publicSettings()));
    }

    /* ---------- يوم العمل: العدّاد والتصفية ---------- */
    if (p === '/api/day' && method === 'GET') {
      if (TOKEN && req.headers['x-lolo-token'] !== TOKEN) return json(res, 401, { error: 'token' });
      return json(res, 200, {
        ok: true,
        day: publicDay(),
        stats: stats(),
        orders: state.orders.filter(isVisibleNow).slice(-200)
      });
    }
    /* «ابدأ الاستقبال» في الداشبورد بيسجل بداية الخدمة — العد بيبدأ من اللحظة دي */
    if (p === '/api/day/start' && method === 'POST') {
      if (TOKEN && req.headers['x-lolo-token'] !== TOKEN) return json(res, 401, { error: 'token' });
      const body = await readBody(req).catch(() => ({}));
      markDayStarted(body.by || 'dashboard');
      return json(res, 200, { ok: true, day: publicDay() });
    }
    if (p === '/api/day/clear' && method === 'POST') {
      if (TOKEN && req.headers['x-lolo-token'] !== TOKEN) return json(res, 401, { error: 'token' });
      const body = await readBody(req).catch(() => ({}));
      const day = clearDay(body.by || 'dashboard');
      return json(res, 200, { ok: true, day, stats: stats() });
    }

    /* ---------- التقفيلات: أي مدى تواريخ ---------- */
    if (p === '/api/closes' && method === 'GET') {
      if (TOKEN && req.headers['x-lolo-token'] !== TOKEN) return json(res, 401, { error: 'token' });
      const from = /^\d{4}-\d{2}-\d{2}$/.test(u.searchParams.get('from') || '') ? u.searchParams.get('from') : bizDayKey();
      const to = /^\d{4}-\d{2}-\d{2}$/.test(u.searchParams.get('to') || '') ? u.searchParams.get('to') : from;
      const lo = from <= to ? from : to;
      const hi = from <= to ? to : from;
      const rows = state.orders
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

    /* ---------- حسابات العملاء (من التطبيق) ---------- */
    if (p === '/api/customer/register' && method === 'POST') {
      const body = await readBody(req).catch(() => ({}));
      const phone = normPhone(body.phone);
      const pw = String(body.password || '');
      const name = cleanText(body.name, 120);
      if (phone.length < 10) return json(res, 400, { ok: false, code: 'BAD_PHONE', message: 'رقم الموبايل مش صح' });
      if (pw.length < 6) return json(res, 400, { ok: false, code: 'BAD_PASSWORD', message: 'الباسورد لازم ٦ حروف أو أرقام على الأقل' });
      if (customers[phone]) return json(res, 409, { ok: false, code: 'PHONE_TAKEN', message: 'الرقم ده معمول بيه حساب قبل كده — اعمل دخول' });
      customers[phone] = {
        phone,
        name,
        pass: hashPassword(pw),
        createdAt: new Date().toISOString(),
        addresses: [],
        /* لو الرقم ده ليه أوردرات قديمة، الحساب «غير متحقق» لحد ما الكاشير يديه كود —
           كده محدش يعمل حساب برقم حد ويشوف أوردراته. */
        verified: customerOrders(phone).length === 0
      };
      /* أوردرات قديمة اتعملت كضيف بنفس الرقم — بناخد منها الاسم والعنوان */
      customerOrders(phone).forEach((o) => {
        if (!customers[phone].name && o.customer && o.customer.name) customers[phone].name = o.customer.name;
        if (o.customer && o.customer.address) addUnique(customers[phone].addresses, o.customer.address);
      });
      saveCustomers();
      const token = newSession(phone);
      return json(res, 201, { ok: true, token, customer: publicCustomer(customers[phone]) });
    }
    if (p === '/api/customer/login' && method === 'POST') {
      const body = await readBody(req).catch(() => ({}));
      const phone = normPhone(body.phone);
      const c = customers[phone];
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
      saveCustomers();
      delete codes[who.phone];
      saveCodes();
      return json(res, 200, { ok: true, customer: publicCustomer(who.customer) });
    }
    /* استرجاع باسورد: نفس الفكرة — كود من الكاشير */
    if (p === '/api/customer/reset-request' && method === 'POST') {
      const body = await readBody(req).catch(() => ({}));
      const phone = normPhone(body.phone);
      if (!customers[phone]) return json(res, 404, { ok: false, code: 'NO_ACCOUNT', message: 'مفيش حساب بالرقم ده' });
      newCode(phone, 'reset');
      return json(res, 200, { ok: true, message: 'كلم المطعم على 01020961090 وهو هيقولك كود الاسترجاع' });
    }
    if (p === '/api/customer/reset' && method === 'POST') {
      const body = await readBody(req).catch(() => ({}));
      const phone = normPhone(body.phone);
      const c = customers[phone];
      if (!c) return json(res, 404, { ok: false, code: 'NO_ACCOUNT', message: 'مفيش حساب بالرقم ده' });
      if (!checkCode(phone, body.code, 'reset')) return json(res, 400, { ok: false, code: 'BAD_CODE', message: 'الكود غلط أو انتهى' });
      const pw = String(body.password || '');
      if (pw.length < 6) return json(res, 400, { ok: false, code: 'BAD_PASSWORD', message: 'الباسورد لازم ٦ حروف أو أرقام على الأقل' });
      c.pass = hashPassword(pw);
      c.verified = true;
      saveCustomers();
      delete codes[phone];
      saveCodes();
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
      saveCustomers();
      return json(res, 200, { ok: true, favourites: list });
    }

    if (p === '/api/customer/logout' && method === 'POST') {
      const who = customerAuth(req, u);
      if (who) { delete sessions[who.token]; saveSessions(); }
      return json(res, 200, { ok: true });
    }
    if (p === '/api/customer/me' && method === 'GET') {
      const who = customerAuth(req, u);
      if (!who) return json(res, 401, { ok: false, code: 'NO_SESSION', message: 'محتاج تعمل دخول' });
      const created = Date.parse(who.customer.createdAt || 0) || 0;
      const mine = customerOrders(who.phone)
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
      if (TOKEN && req.headers['x-lolo-token'] !== TOKEN) return json(res, 401, { error: 'token' });
      const map = {};
      state.orders.forEach((o) => {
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
            registered: !!customers[ph],
            verified: customers[ph] ? !!customers[ph].verified : false,
            accountName: customers[ph] ? (customers[ph].name || '') : ''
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
      Object.keys(customers).forEach((ph) => {
        if (map[ph]) return;
        map[ph] = {
          phone: ph,
          names: customers[ph].name ? [customers[ph].name] : [],
          addresses: (customers[ph].addresses || []).slice(0, 10),
          orders: [],
          count: 0,
          spent: 0,
          lastAt: customers[ph].createdAt || null,
          registered: true,
          verified: !!customers[ph].verified,
          accountName: customers[ph].name || ''
        };
      });
      const list = Object.keys(map).map((k) => map[k]).sort((a, b) => (Date.parse(b.lastAt) || 0) - (Date.parse(a.lastAt) || 0));
      list.forEach((r) => { r.orders.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt)); });
      return json(res, 200, { ok: true, count: list.length, accounts: Object.keys(customers).length, customers: list });
    }

    /* ---------- منيو معدّل (أسعار + أصناف جديدة) ---------- */
    /* قراءة مفتوحة: التطبيق محتاجها. مفيش بيانات عملاء هنا — أسعار وأصناف بس. */
    if (p === '/api/menu' && method === 'GET') {
      return json(res, 200, publicMenuEdits());
    }

    if (p === '/api/menu/price' && method === 'POST') {
      if (TOKEN && req.headers['x-lolo-token'] !== TOKEN) return json(res, 401, { error: 'token' });
      const body = await readBody(req).catch(() => ({}));
      const r = setMenuPrice(body.itemId, body.label == null ? '' : body.label, body.price, body.by);
      if (r.error) return json(res, 400, r);
      console.log('[' + new Date().toLocaleTimeString('ar-EG') + '] سعر: ' + r.key + ' = ' + r.price);
      return json(res, 200, Object.assign({ ok: true }, r, { edits: publicMenuEdits() }));
    }

    if (p === '/api/menu/item' && method === 'POST') {
      if (TOKEN && req.headers['x-lolo-token'] !== TOKEN) return json(res, 401, { error: 'token' });
      const body = await readBody(req, 8 * 1024 * 1024).catch(() => ({}));
      const r = addMenuItem(body, body.by);
      if (r.error) return json(res, 400, r);
      return json(res, 201, Object.assign({ ok: true }, r, { edits: publicMenuEdits() }));
    }

    const mitem = p.match(/^\/api\/menu\/item\/([A-Za-z0-9._-]+)$/);
    if (mitem && (method === 'POST' || method === 'DELETE')) {
      if (TOKEN && req.headers['x-lolo-token'] !== TOKEN) return json(res, 401, { error: 'token' });
      const body = method === 'DELETE' ? {} : await readBody(req, 8 * 1024 * 1024).catch(() => ({}));
      const r = method === 'DELETE' ? deleteMenuItem(mitem[1], body.by) : updateMenuItem(mitem[1], body, body.by);
      if (r.error) return json(res, r.code === 'NOT_FOUND' ? 404 : 400, r);
      return json(res, 200, Object.assign({ ok: true }, r, { edits: publicMenuEdits() }));
    }

    const mimg = p.match(/^\/api\/menu-img\/([A-Za-z0-9._-]+)$/);
    if (mimg && method === 'GET') {
      const full = path.join(MENU_IMG_DIR, mimg[1]);
      if (!full.startsWith(MENU_IMG_DIR) || !fs.existsSync(full)) return json(res, 404, { error: 'الصورة مش موجودة' });
      const ext = path.extname(full).toLowerCase();
      const mime = ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg';
      res.writeHead(200, { 'Content-Type': mime, 'Cache-Control': 'public, max-age=86400' });
      return fs.createReadStream(full).pipe(res);
    }

    /* ---------- حالة المنيو ---------- */
    /* قراءة مفتوحة: التطبيق محتاجها، ومفيهاش أي بيانات عميل — بس أقسام/أصناف مقفولة */
    if (p === '/api/menu-state' && method === 'GET') {
      return json(res, 200, publicMenuState());
    }

    if (p === '/api/menu-state' && method === 'POST') {
      if (TOKEN && req.headers['x-lolo-token'] !== TOKEN) return json(res, 401, { error: 'token' });
      const body = await readBody(req).catch(() => ({}));

      /* قبول: { sectionId | itemId | id + kind, off } — أو دفعة: { sections:{id:bool}, items:{id:bool} } */
      if (body.sections || body.items) {
        const secs = body.sections && typeof body.sections === 'object' ? body.sections : {};
        const its = body.items && typeof body.items === 'object' ? body.items : {};
        Object.keys(secs).forEach((k) => setMenuTarget('section', k, !!secs[k], body.by || 'dashboard'));
        Object.keys(its).forEach((k) => setMenuTarget('item', k, !!its[k], body.by || 'dashboard'));
        return json(res, 200, publicMenuState());
      }

      let kind = body.kind === 'item' ? 'item' : (body.kind === 'section' ? 'section' : '');
      let id = body.sectionId || body.itemId || body.id || '';
      if (!kind) kind = body.sectionId ? 'section' : (body.itemId ? 'item' : '');
      if (!kind || !id) return json(res, 400, { error: 'محتاج sectionId أو itemId', code: 'BAD_BODY' });

      let off = body.off;
      if (off === undefined) off = body.offItem;
      if (off === undefined) off = body.disabled;
      if (off === undefined && typeof body.on === 'boolean') off = !body.on;
      if (typeof off !== 'boolean') return json(res, 400, { error: 'محتاج off: true أو false', code: 'BAD_BODY' });

      setMenuTarget(kind, id, off, body.by || 'dashboard');
      return json(res, 200, publicMenuState());
    }

    if (p === '/api/menu-stream') {
      /* بث عام (من غير كود): حالة المنيو والاستقبال بس — عشان التطبيق يتحدّث لحظيًا */
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-store, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
        'Access-Control-Allow-Origin': '*'
      });
      res.write('retry: 3000\n\n');
      res.write('event: hello\ndata: ' + JSON.stringify({ serverTime: new Date().toISOString(), receiving: receiving.on, receivingState: publicReceiving(), menuState: publicMenuState(), menuEdits: publicMenuEdits(), settings: publicSettings() }) + '\n\n');
      publicClients.add(res);
      const pping = setInterval(() => { try { res.write(': ping\n\n'); } catch (e) {} }, 20000);
      req.on('close', () => { clearInterval(pping); publicClients.delete(res); });
      return;
    }

    if (p === '/api/stream') {
      const given = req.headers['x-lolo-token'] || u.searchParams.get('token') || '';
      if (TOKEN && given !== TOKEN) return json(res, 401, { error: 'token' });
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-store, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
        'Access-Control-Allow-Origin': '*'
      });
      res.write('retry: 2000\n\n');
      res.write('event: hello\ndata: ' + JSON.stringify({ serverTime: new Date().toISOString(), receiving: receiving.on, receivingState: publicReceiving(), menuState: publicMenuState(), day: publicDay(), settings: publicSettings(), stats: stats(), orders: state.orders.slice(-200) }) + '\n\n');
      clients.add(res);
      const ping = setInterval(() => { try { res.write(': ping\n\n'); } catch (e) {} }, 20000);
      req.on('close', () => { clearInterval(ping); clients.delete(res); });
      return;
    }

    /* ---------- site posts an order ---------- */
    if (p === '/api/orders' && method === 'POST') {
      const raw = await readBody(req).catch(() => ({}));
      if (!isOpenHours()) {
        return json(res, 409, {
          ok: false,
          error: 'outside_hours',
          code: 'OUTSIDE_HOURS',
          reason: 'hours',
          receiving: receiving.on,
          message: CLOSED_HOURS_MESSAGE,
          serverTime: new Date().toISOString()
        });
      }
      if (!receiving.on) {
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
      state.orders.push(order);
      saveState();
      broadcast('order', order);
      broadcast('stats', stats());
      console.log('[' + new Date().toLocaleTimeString('ar-EG') + '] أوردر جديد #' + order.number + ' — ' + order.total + ' ج.م');
      return json(res, 201, { ok: true, id: order.id, number: order.number, statusUrl: '/api/orders/' + order.id, statusPage: '/order-status.html?id=' + order.id });
    }

    /* ---------- demo order (زرار في الداشبورد للتجربة) ---------- */
    if (p === '/api/demo-order' && method === 'POST') {
      if (TOKEN && req.headers['x-lolo-token'] !== TOKEN) return json(res, 401, { error: 'token' });
      const order = buildOrder(demoOrder(), { source: 'demo' });
      state.orders.push(order);
      saveState();
      broadcast('order', order);
      broadcast('stats', stats());
      return json(res, 201, { ok: true, id: order.id, number: order.number });
    }

    /* ---------- الأوردر كامل (للداشبورد: التقفيلات والعملاء) ---------- */
    const mf = p.match(/^\/api\/orders\/([^/]+)\/full$/);
    if (mf && method === 'GET') {
      if (TOKEN && req.headers['x-lolo-token'] !== TOKEN) return json(res, 401, { error: 'token' });
      const order = state.orders.find((o) => o.id === mf[1]);
      if (!order) return json(res, 404, { error: 'الأوردر مش موجود' });
      return json(res, 200, order);
    }

    /* ---------- customer status (بيقرأه العميل من التطبيق/الصفحة) ---------- */
    const ms = p.match(/^\/api\/orders\/([^/]+)$/);
    if (ms && method === 'GET') {
      const order = state.orders.find((o) => o.id === ms[1]);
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
      const order = state.orders.find((o) => o.id === mpay[1]);
      if (!order) return json(res, 404, { error: 'الأوردر مش موجود' });
      if (order.status === 'rejected') return json(res, 409, { error: 'الأوردر مرفوض', code: 'ORDER_REJECTED' });
      const body = await readBody(req).catch(() => ({}));
      const key = cleanText(body.method || body.paymentMethod, 20);
      if (!PAY_METHODS[key]) return json(res, 400, { error: 'طريقة الدفع مش معروفة', code: 'BAD_PAYMENT' });
      order.paymentMethod = key;
      order.payment = PAY_METHODS[key];
      order.paymentSet = true;
      order.paymentAt = new Date().toISOString();
      saveState();
      broadcast('update', order);
      console.log('[' + new Date().toLocaleTimeString('ar-EG') + '] أوردر #' + order.number + ' دفع: ' + order.payment);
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
      const order = state.orders.find((o) => o.id === mproof[1]);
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
          if (fs.existsSync(old)) { try { fs.unlinkSync(old); } catch (e) {} }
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
      saveState();
      broadcast('update', order);
      console.log('[' + new Date().toLocaleTimeString('ar-EG') + '] أوردر #' + order.number + ' اترفعت صورة تحويل (' + Math.round(buf.length / 1024) + ' ك.ب)');
      /* بيرجع الصورة اللي اترفعت دلوقتي (بمفتاحها) — مش بيانات العميل */
      return json(res, 200, { ok: true, id: order.id, proof: order.paymentProof });
    }

    /* ---------- قراءة/تنزيل الصورة ---------- */
    const gproof = p.match(/^\/api\/proof\/([^/]+)$/);
    if (gproof && method === 'GET') {
      const order = state.orders.find((o) => o.id === gproof[1]);
      if (!order || !order.paymentProof || !order.paymentProof.file) return json(res, 404, { error: 'مفيش صورة تحويل على الأوردر ده' });
      /* صورة التحويل بيانات عميل: بتتقرا بتوكن الداشبورد أو بمفتاح الأوردر بس */
      const givenTok = req.headers['x-lolo-token'] || u.searchParams.get('token') || '';
      const proofKey = order.paymentProof.key || '';
      const givenKey = u.searchParams.get('key') || '';
      const tokOk = !!TOKEN && givenTok === TOKEN;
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
      if (TOKEN && req.headers['x-lolo-token'] !== TOKEN) return json(res, 401, { error: 'token' });
      const order = state.orders.find((o) => o.id === mpaid[1]);
      if (!order) return json(res, 404, { error: 'الأوردر مش موجود' });
      const body = await readBody(req).catch(() => ({}));
      const want = body.paid === undefined ? true : !!body.paid;
      order.paid = want;
      order.paidAt = want ? new Date().toISOString() : null;
      order.paidBy = want ? cleanText(body.cashier, 60) : '';
      order.paidSource = want ? 'cashier' : '';
      saveState();
      broadcast('update', order);
      return json(res, 200, { ok: true, order });
    }

    /* ---------- العميل رد على سؤال «وصل أوردرك؟» ---------- */
    const marr = p.match(/^\/api\/orders\/([^/]+)\/arrived$/);
    if (marr && method === 'POST') {
      const order = state.orders.find((o) => o.id === marr[1]);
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
      saveState();
      broadcast('update', order);
      broadcast('stats', stats());
      console.log('[' + new Date().toLocaleTimeString('ar-EG') + '] العميل رد على أوردر #' + order.number + ': ' + order.arrivalAnswer);
      return json(res, 200, { ok: true, status: order.status, arrivalAnswer: order.arrivalAnswer });
    }

    /* ---------- accept / reject / ready / out / delivered ---------- */
    const m = p.match(/^\/api\/orders\/([^/]+)\/(accept|reject|ready|out|delivered)$/);
    if (m && method === 'POST') {
      if (TOKEN && req.headers['x-lolo-token'] !== TOKEN) return json(res, 401, { error: 'token' });
      const order = state.orders.find((o) => o.id === m[1]);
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
        saveState();
        broadcast('update', order);
        /* استلام من الفرع: «جاهز للاستلام». دليفري: «جاهز»، وبعدها خطوة «في الطريق». */
        if (isPickupOrder(order)) {
          notifyOrder(order, 'أوردرك جاهز للاستلام — لولو', 'أوردر #' + (order.seq || order.number) + ' جاهز في الفرع. تعالى استلمه من الكاشير.').catch(() => {});
        } else {
          notifyOrder(order, 'أوردرك جاهز — لولو', 'أوردر #' + (order.seq || order.number) + ' اتجهّز وحطيناه مع الدليفري.').catch(() => {});
        }
        broadcast('stats', stats());
        console.log('[' + new Date().toLocaleTimeString('ar-EG') + '] أوردر #' + order.number + ' جاهز');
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
        saveState();
        broadcast('update', order);
        notifyOrder(order, 'أوردرك في الطريق إليك — لولو', 'أوردر #' + (order.seq || order.number) + ' طلع مع الدليفري، هيوصلك في أقرب وقت.').catch(() => {});
        broadcast('stats', stats());
        console.log('[' + new Date().toLocaleTimeString('ar-EG') + '] أوردر #' + order.number + ' في الطريق');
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
        saveState();
        broadcast('update', order);
        broadcast('stats', stats());
        console.log('[' + new Date().toLocaleTimeString('ar-EG') + '] أوردر #' + order.number + ' اتسلّم');
        return json(res, 200, { ok: true, order });
      }

      if (order.status !== 'pending') return json(res, 409, { error: 'الأوردر اتقرر خلاص', status: order.status });
      order.status = action === 'accept' ? 'accepted' : 'rejected';
      order.decidedAt = new Date().toISOString();
      order.decidedBy = cleanText(body.cashier, 60);
      order.rejectReason = action === 'reject' ? cleanText(body.reason, 120) : '';
      saveState();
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

    if (p.startsWith('/api/')) return json(res, 404, { error: 'مفيش endpoint بالاسم ده' });

    /* ---------- static ---------- */
    if (method !== 'GET' && method !== 'HEAD') return json(res, 405, { error: 'method' });
    return serveStatic(req, res, p);
  } catch (e) {
    console.error(e);
    if (!res.headersSent) json(res, 500, { error: String(e.message || e) });
    else res.end();
  }
});

loadState();
loadDays();
  loadSettings();
  loadCustomers();
  loadSessions();
  loadZones();
  loadCoupons();
  loadCodes();
  loadPush();
loadMenuEdits();
setInterval(arrivalSweep, 15000).unref();
setTimeout(arrivalSweep, 3000).unref();
  loadSecurity();
  loadReceiving();
loadMenuState();
server.on('error', (e) => {
  if (e.code === 'EADDRINUSE') {
    console.error('البورت ' + PORT + ' مشغول. شغّل السيرفر على بورت تاني، مثال:  PORT=8081 node server.js');
    process.exit(1);
  }
  console.error(e);
  process.exit(1);
});
server.listen(PORT, () => {
  const lan = Object.values(require('os').networkInterfaces()).flat().filter((i) => i && i.family === 'IPv4' && !i.internal).map((i) => i.address);
  console.log('لولو داشبورد الكاشير شغال:');
  console.log('  http://localhost:' + PORT + '/');
  lan.forEach((ip) => console.log('  http://' + ip + ':' + PORT + '/   (من جهاز تاني على نفس الشبكة)'));
  console.log('  الاستقبال: ' + (receiving.on ? 'شغال (الاب بيقبل أوردرات)' : 'مقفول (الاب بيقول الخدمة مش متاحة)'));
  if (TOKEN) console.log('  التوكن مفعّل (DASHBOARD_TOKEN).');
});
