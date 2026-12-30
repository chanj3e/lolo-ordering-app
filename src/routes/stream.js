'use strict';

/* The two server-sent event streams. */

const { publicReceiving, isOn } = require('../receiving');
const { publicMenuState, publicMenuEdits } = require('../menu');
const { publicDay } = require('../day');
const { publicSettings } = require('../settings');
const { stats, listOrders } = require('../orders');
const { json } = require('../http');
const { dashboardClients, publicClients } = require('../events');
const { tokenOkOrQuery } = require('../security');

async function handle(ctx) {
  const { req, res, u } = ctx;
  const p = u.pathname;

  if (p === '/api/menu-stream') {
    /* بث عام (من غير كود): حالة المنيو والاستقبال بس — عشان التطبيق يتحدّث لحظيًا */
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
      'Access-Control-Allow-Origin': '*'
    });
    res.write('retry: 3000\n\n');
    res.write('event: hello\ndata: ' + JSON.stringify({ serverTime: new Date().toISOString(), receiving: isOn(), receivingState: publicReceiving(), menuState: publicMenuState(), menuEdits: publicMenuEdits(), settings: publicSettings() }) + '\n\n');
    publicClients.add(res);
    const pping = setInterval(() => { try { res.write(': ping\n\n'); } catch {} }, 20000);
    req.on('close', () => { clearInterval(pping); publicClients.delete(res); });
    return;
  }

  if (p === '/api/stream') {
    if (!tokenOkOrQuery(req, u)) return json(res, 401, { error: 'token' });
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
      'Access-Control-Allow-Origin': '*'
    });
    res.write('retry: 2000\n\n');
    res.write('event: hello\ndata: ' + JSON.stringify({ serverTime: new Date().toISOString(), receiving: isOn(), receivingState: publicReceiving(), menuState: publicMenuState(), day: publicDay(), settings: publicSettings(), stats: stats(), orders: listOrders().slice(-200) }) + '\n\n');
    dashboardClients.add(res);
    const ping = setInterval(() => { try { res.write(': ping\n\n'); } catch {} }, 20000);
    req.on('close', () => { clearInterval(ping); dashboardClients.delete(res); });
    return;
  }

  return false;
}

module.exports = { handle };
