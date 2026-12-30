'use strict';

const fs = require('fs');
const path = require('path');
const { MENU_FILE, MENU_EDITS_FILE, MENU_IMG_DIR, DATA_DIR } = require('./config');
const { cleanText } = require('./text');
const { imageInfo } = require('./images');
const { broadcast, broadcastPublic } = require('./events');
const log = require('./log');

/* The menu the dashboard controls: which section or item is switched off, the
   edited prices, and the items the cashier added with a photo. */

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
    if (e.code !== 'ENOENT') log.error('مش قادر أقرا menu-state.json: ' + e.message);
  }
}

function saveMenuState() {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const tmp = MENU_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(menuState, null, 1));
    fs.renameSync(tmp, MENU_FILE);
  } catch (e) {
    log.error('مش قادر أحفظ menu-state.json: ' + e.message);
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
  log.info((kind === 'section' ? 'قسم' : 'صنف') + ' ' + key + ' ' + (off ? 'اتقفل' : 'اتفتح'));
  return menuState;
}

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
    if (e.code !== 'ENOENT') log.error('مش قادر أقرا menu.json: ' + e.message);
  }
}

function saveMenuEdits() {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const tmp = MENU_EDITS_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(menuEdits, null, 1));
    fs.renameSync(tmp, MENU_EDITS_FILE);
  } catch (e) {
    log.error('مش قادر أحفظ menu.json: ' + e.message);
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
  log.info('صنف جديد: ' + nameAr + ' في ' + sectionId + ' بـ' + rec.price);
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
  log.info('صنف اتشال: ' + rec.nameAr);
  return { ok: true, id: id };
}

module.exports = {
  loadMenuState,
  publicMenuState,
  setMenuTarget,
  loadMenuEdits,
  publicMenuEdits,
  setMenuPrice,
  addMenuItem,
  updateMenuItem,
  deleteMenuItem
};
