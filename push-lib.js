'use strict';
/* ==========================================================================
   push-lib.js — تشفير Web Push (RFC 8291 / aes128gcm) + VAPID (RFC 8292)
   ملف مستقل عشان يتجرّب لوحده: نفس الدالة بتشفّر وبتفك في الاختبار.
   ========================================================================== */
const crypto = require('crypto');

function b64u(buf) {
  return Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function fromB64u(str) {
  return Buffer.from(String(str).replace(/-/g, '+').replace(/_/g, '/'), 'base64');
}

/* بيرجّع { body, asPub, salt } — body جاهز يتبعت كـ Content-Encoding: aes128gcm */
function encrypt(payloadObj, subKeys, opts) {
  const o = opts || {};
  const payload = Buffer.from(JSON.stringify(payloadObj));
  const uaPub = fromB64u(subKeys.p256dh);
  const authSecret = fromB64u(subKeys.auth);
  const ecdh = crypto.createECDH('prime256v1');
  if (o.ephPrivate) ecdh.setPrivateKey(o.ephPrivate);
  else ecdh.generateKeys();
  const asPub = ecdh.getPublicKey();
  const shared = ecdh.computeSecret(uaPub);
  const salt = o.salt || crypto.randomBytes(16);
  const ikm = Buffer.from(crypto.hkdfSync('sha256', shared, authSecret,
    Buffer.concat([Buffer.from('WebPush: info\0'), uaPub, asPub]), 32));
  const cek = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
  const nonce = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
  const cipher = crypto.createCipheriv('aes-128-gcm', cek, nonce);
  const ct = Buffer.concat([cipher.update(payload), cipher.final(), cipher.getAuthTag()]);
  const rs = Buffer.alloc(4);
  rs.writeUInt32BE(4096, 0);
  const body = Buffer.concat([salt, rs, Buffer.from([asPub.length]), asPub, ct]);
  return { body, asPub, salt, ephPrivate: ecdh.getPrivateKey() };
}

/* فك التشفير — للاختبار بس (نفس المفاتيح اللي المتصفح بيملكها) */
function decrypt(body, uaPrivate, authSecret, uaPublic) {
  const salt = body.slice(0, 16);
  const idlen = body.readUInt8(20);
  const asPub = body.slice(21, 21 + idlen);
  const ct = body.slice(21 + idlen);
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.setPrivateKey(uaPrivate);
  const shared = ecdh.computeSecret(asPub);
  const ikm = Buffer.from(crypto.hkdfSync('sha256', shared, authSecret,
    Buffer.concat([Buffer.from('WebPush: info\0'), uaPublic, asPub]), 32));
  const cek = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
  const nonce = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
  const tag = ct.slice(ct.length - 16);
  const data = ct.slice(0, ct.length - 16);
  const d = crypto.createDecipheriv('aes-128-gcm', cek, nonce);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(data), d.final()]);
}

function vapidHeader(endpoint, privateKeyB64, publicKeyB64) {
  const aud = new URL(endpoint).origin;
  const header = b64u(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
  const payload = b64u(JSON.stringify({ aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: 'mailto:orders@lolo.local' }));
  const data = Buffer.from(header + '.' + payload);
  const key = crypto.createPrivateKey({ key: Buffer.from(privateKeyB64, 'base64'), format: 'der', type: 'pkcs8' });
  const sig = crypto.sign('sha256', data, { key, dsaEncoding: 'ieee-p1363' });
  return 'vapid t=' + header + '.' + payload + '.' + b64u(sig) + ', k=' + publicKeyB64;
}

module.exports = { b64u, fromB64u, encrypt, decrypt, vapidHeader };
