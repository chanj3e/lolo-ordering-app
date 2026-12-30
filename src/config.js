'use strict';

/* Everything the server reads from the environment, and every file it writes.
   Paths are absolute so the process can be started from any directory. */

const path = require('path');
const PORT = Number(process.env.PORT || 8080);
/* ما بيوصلش للمتصفح (site/) وملفات البيانات (data/) حاجتين منفصلتين */

const ROOT = path.join(__dirname, '..', 'site');
const DATA_DIR = path.join(__dirname, '..', 'data');
const ORDERS_FILE = path.join(DATA_DIR, 'orders.json');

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

module.exports = {
  PORT,
  ROOT,
  DATA_DIR,
  ORDERS_FILE,
  KEEP_ORDERS,
  RECV_FILE,
  MENU_FILE,
  MENU_EDITS_FILE,
  MENU_IMG_DIR,
  DAYS_FILE,
  SETTINGS_FILE,
  CUST_FILE,
  SESS_FILE,
  DAY_START_HOUR,
  DAY_END_HOUR,
  OPEN_HOUR,
  CLOSE_HOUR,
  DEFAULT_PASSWORD_HASH,
  ZONES_FILE,
  COUPONS_FILE,
  PUSH_FILE,
  SEC_FILE,
  CODES_FILE,
  PROOF_DIR,
  MAX_PROOF_BYTES,
  PAY_METHODS,
  PAY_LABEL_FROM_TEXT,
  CLOSED_MESSAGE
};
