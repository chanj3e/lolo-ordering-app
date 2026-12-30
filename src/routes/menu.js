'use strict';

/* The dashboard menu editor: prices, added items, photos, and on/off state. */

const fs = require('fs');
const path = require('path');
const { json, readBody } = require('../http');
const { publicMenuState, setMenuTarget, publicMenuEdits, setMenuPrice, addMenuItem, updateMenuItem, deleteMenuItem } = require('../menu');
const { MENU_IMG_DIR } = require('../config');
const { tokenOk } = require('../security');

async function handle(ctx) {
  const { req, res, u } = ctx;
  const p = u.pathname;
  const method = ctx.method;

  /* ---------- منيو معدّل (أسعار + أصناف جديدة) ---------- */
  /* قراءة مفتوحة: التطبيق محتاجها. مفيش بيانات عملاء هنا — أسعار وأصناف بس. */
  if (p === '/api/menu' && method === 'GET') {
    return json(res, 200, publicMenuEdits());
  }

  if (p === '/api/menu/price' && method === 'POST') {
    if (!tokenOk(req)) return json(res, 401, { error: 'token' });
    const body = await readBody(req).catch(() => ({}));
    const r = setMenuPrice(body.itemId, body.label == null ? '' : body.label, body.price, body.by);
    if (r.error) return json(res, 400, r);
    console.log('[' + new Date().toLocaleTimeString('ar-EG') + '] سعر: ' + r.key + ' = ' + r.price);
    return json(res, 200, Object.assign({ ok: true }, r, { edits: publicMenuEdits() }));
  }

  if (p === '/api/menu/item' && method === 'POST') {
    if (!tokenOk(req)) return json(res, 401, { error: 'token' });
    const body = await readBody(req, 8 * 1024 * 1024).catch(() => ({}));
    const r = addMenuItem(body, body.by);
    if (r.error) return json(res, 400, r);
    return json(res, 201, Object.assign({ ok: true }, r, { edits: publicMenuEdits() }));
  }

  const mitem = p.match(/^\/api\/menu\/item\/([A-Za-z0-9._-]+)$/);
  if (mitem && (method === 'POST' || method === 'DELETE')) {
    if (!tokenOk(req)) return json(res, 401, { error: 'token' });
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
    if (!tokenOk(req)) return json(res, 401, { error: 'token' });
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

  return false;
}

module.exports = { handle };
