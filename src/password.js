'use strict';

/* scrypt hashing for dashboard and customer passwords. */

const crypto = require('crypto');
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

module.exports = { hashPassword, checkPassword };
