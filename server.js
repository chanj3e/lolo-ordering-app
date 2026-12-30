'use strict';

/* ============================================================================
   Lolo ordering system: one Node process serves the cashier dashboard, the
   customer app and the JSON API. Start it with `node server.js`.
   ========================================================================== */

const http = require('http');
const os = require('os');

const { PORT } = require('./src/config');
const { handleRequest } = require('./src/router');
const { loadState } = require('./src/orders');
const { loadDays } = require('./src/day');
const { loadSettings } = require('./src/settings');
const customers = require('./src/customers');
const { loadZones } = require('./src/zones');
const { loadCoupons } = require('./src/coupons');
const { loadCodes } = require('./src/codes');
const { loadPush } = require('./src/push');
const { loadMenuEdits, loadMenuState } = require('./src/menu');
const { loadSecurity, token } = require('./src/security');
const { loadReceiving, isOn } = require('./src/receiving');
const { startArrivalSweep } = require('./src/arrival');
const log = require('./src/log');

loadState();
loadDays();
loadSettings();
customers.loadCustomers();
customers.loadSessions();
loadZones();
loadCoupons();
loadCodes();
loadPush();
loadMenuEdits();
startArrivalSweep();
loadSecurity();
loadReceiving();
loadMenuState();

const server = http.createServer(handleRequest);

server.on('error', (e) => {
  if (e.code === 'EADDRINUSE') {
    log.error('البورت ' + PORT + ' مشغول. شغّل السيرفر على بورت تاني، مثال:  PORT=8081 node server.js');
    process.exit(1);
  }
  log.error(e && e.stack ? e.stack : String(e));
  process.exit(1);
});

server.listen(PORT, () => {
  const addresses = Object.values(os.networkInterfaces()).flat()
    .filter((i) => i && i.family === 'IPv4' && !i.internal)
    .map((i) => i.address);
  log.info('لولو داشبورد الكاشير شغال:');
  log.info('  http://localhost:' + PORT + '/');
  addresses.forEach((ip) => log.info('  http://' + ip + ':' + PORT + '/   (من جهاز تاني على نفس الشبكة)'));
  log.info('  الاستقبال: ' + (isOn() ? 'شغال (الاب بيقبل أوردرات)' : 'مقفول (الاب بيقول الخدمة مش متاحة)'));
  if (token()) log.info('  التوكن مفعّل (DASHBOARD_TOKEN).');
});
