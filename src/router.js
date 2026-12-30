'use strict';

const { json } = require('./http');
const { serveStatic } = require('./static-files');
const log = require('./log');

const stateRoutes = require('./routes/state');
const zonesRoutes = require('./routes/zones');
const couponsRoutes = require('./routes/coupons');
const codesRoutes = require('./routes/codes');
const pushRoutes = require('./routes/push');
const settingsRoutes = require('./routes/settings');
const dayRoutes = require('./routes/day');
const customersRoutes = require('./routes/customers');
const menuRoutes = require('./routes/menu');
const streamRoutes = require('./routes/stream');
const orderRoutes = require('./routes/orders');

/* The request path is tried against each group in this order; the first group
   that writes a response ends the chain, exactly like one long if-chain. */

const ROUTE_GROUPS = [
  stateRoutes,
  zonesRoutes,
  couponsRoutes,
  codesRoutes,
  pushRoutes,
  settingsRoutes,
  dayRoutes,
  customersRoutes,
  menuRoutes,
  streamRoutes,
  orderRoutes
];

async function handleRequest(req, res) {
  const u = new URL(req.url, 'http://' + (req.headers.host || 'localhost'));
  const method = req.method || 'GET';

  if (method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'Content-Type, X-Lolo-Token',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Max-Age': '86400'
    });
    return res.end();
  }

  const ctx = { req, res, u, method };
  try {
    for (const group of ROUTE_GROUPS) {
      const handled = await group.handle(ctx);
      if (handled !== false) return;
    }
    if (u.pathname.startsWith('/api/')) return json(res, 404, { error: 'مفيش endpoint بالاسم ده' });
    if (method !== 'GET' && method !== 'HEAD') return json(res, 405, { error: 'method' });
    return serveStatic(req, res, u.pathname);
  } catch (e) {
    log.error(e && e.stack ? e.stack : String(e));
    if (!res.headersSent) json(res, 500, { error: String(e.message || e) });
    else res.end();
  }
}

module.exports = { handleRequest };
