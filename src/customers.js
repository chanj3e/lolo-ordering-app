'use strict';

const fs = require('fs');
const crypto = require('crypto');
const { CUST_FILE, SESS_FILE, DATA_DIR } = require('./config');
const log = require('./log');

/* Customer accounts and their sessions. The password is stored as scrypt with a
   salt, never as text. */

let customers = {};

let sessions = {};

function loadCustomers() {
  try {
    const o = JSON.parse(fs.readFileSync(CUST_FILE, 'utf8'));
    if (o && o.customers && typeof o.customers === 'object') customers = o.customers;
  } catch (e) {
    if (e.code !== 'ENOENT') log.error('مش قادر أقرا customers.json: ' + e.message);
  }
}

function saveCustomers() {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const tmp = CUST_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify({ customers }, null, 1));
    fs.renameSync(tmp, CUST_FILE);
  } catch (e) {
    log.error('مش قادر أحفظ customers.json: ' + e.message);
  }
}

function loadSessions() {
  try {
    const o = JSON.parse(fs.readFileSync(SESS_FILE, 'utf8'));
    if (o && o.sessions && typeof o.sessions === 'object') sessions = o.sessions;
  } catch (e) {
    if (e.code !== 'ENOENT') log.error('مش قادر أقرا sessions.json: ' + e.message);
  }
}

function saveSessions() {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const tmp = SESS_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify({ sessions }, null, 1));
    fs.renameSync(tmp, SESS_FILE);
  } catch (e) {
    log.error('مش قادر أحفظ sessions.json: ' + e.message);
  }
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

function find(phone) {
  return customers[phone] || null;
}

function add(phone, record) {
  customers[phone] = record;
}

function all() {
  return customers;
}

function endSession(token) {
  delete sessions[token];
  saveSessions();
}

module.exports = {
  loadCustomers,
  loadSessions,
  save: saveCustomers,
  find,
  add,
  all,
  newSession,
  endSession,
  customerAuth,
  publicCustomer
};
