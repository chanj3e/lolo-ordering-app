'use strict';

const fs = require('fs');
const crypto = require('crypto');
const pushLib = require('./push-lib');
const { PUSH_FILE, DATA_DIR } = require('./config');
const { cleanText, normPhone } = require('./text');
const log = require('./log');

/* Web push with no paid service: VAPID keys are generated on this machine and the
   payload is encrypted per subscription (aes128gcm). */

let push = { publicKey: '', privateKey: '', subs: [] };

function b64u(buf) { return pushLib.b64u(buf); }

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
  } catch (e) { if (e.code !== 'ENOENT') log.error('مش قادر أقرا push.json: ' + e.message); }
  ensureVapid();
}

function savePush() {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const tmp = PUSH_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(push, null, 1));
    fs.renameSync(tmp, PUSH_FILE);
  } catch (e) { log.error('مش قادر أحفظ push.json: ' + e.message); }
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
  } catch {
    return 0;
  }
}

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
    } catch { /* السجل مش حرج */ }
  }
  for (const rec of mine) {
    sendPushTo(rec, payload).catch(() => {});
  }
}

function publicKey() {
  return push.publicKey;
}

function subscriberCount() {
  return (push.subs || []).length;
}

module.exports = { loadPush, addPushSub, notifyOrder, publicKey, subscriberCount };
