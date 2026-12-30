'use strict';

const fs = require('fs');
const { ZONES_FILE, DATA_DIR } = require('./config');
const { cleanText } = require('./text');
const { broadcast, broadcastPublic } = require('./events');
const log = require('./log');

/* Delivery zones and their fees. The restaurant edits them from the dashboard. */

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
    if (e.code !== 'ENOENT') log.error('مش قادر أقرا zones.json: ' + e.message);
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
  } catch (e) { log.error('مش قادر أحفظ zones.json: ' + e.message); }
}

function publicZones() { return { ok: true, zones: zones.map((z) => ({ id: z.id, name: z.name, fee: z.fee })) }; }

function findZone(v) {
  const k = cleanText(v, 60);
  if (!k) return null;
  return zones.find((z) => z.id === k) || zones.find((z) => z.name === k) || null;
}

function setZones(list) {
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

module.exports = { loadZones, publicZones, findZone, setZones };
