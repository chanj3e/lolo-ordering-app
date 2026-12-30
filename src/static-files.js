'use strict';

const fs = require('fs');
const path = require('path');
const { ROOT } = require('./config');
const { json } = require('./http');

/* Static files come from site/ only. Anything under data/ is refused even if a
   path is crafted to reach it. */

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
      } catch {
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

module.exports = { serveStatic };
