'use strict';

/* Text and phone helpers shared by the API, the dashboard data and the receipts. */

function toAr(n) {
  const map = ['٠', '١', '٢', '٣', '٤', '٥', '٦', '٧', '٨', '٩'];
  return String(n).split('').map((d) => (map[Number(d)] != null ? map[Number(d)] : d)).join('');
}

function normCode(v) { return String(v == null ? '' : v).trim().toUpperCase().replace(/\s+/g, '').slice(0, 24); }

function pad2(n) { return n < 10 ? '0' + n : String(n); }

function normPhone(v) {
  let d = String(v == null ? '' : v).replace(/\D+/g, '');
  if (d.indexOf('0020') === 0) d = d.slice(4);
  if (d.indexOf('20') === 0 && d.length === 12) d = '0' + d.slice(2);
  return d.slice(0, 15);
}

function addUnique(arr, v) {
  const x = cleanText(v, 300);
  if (x && arr.indexOf(x) < 0) arr.push(x);
}

function cleanText(v, max) {
  if (v == null) return '';
  return String(v).replace(/\s+/g, ' ').trim().slice(0, max || 200);
}

module.exports = { toAr, normCode, pad2, normPhone, addUnique, cleanText };
