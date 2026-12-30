'use strict';

/* Server-sent events. The dashboard stream carries orders; the public stream
   carries menu and receiving state only, never an order or a customer. */

const dashboardClients = new Set();
/* مشتركين /api/menu-stream — العملاء/الموقع. بيوصلهم حالة المنيو والاستقبال بس،
   مفيش أي أوردر ولا بيانات عملاء. */
const publicClients = new Set();

function broadcast(event, data) {
  const payload = 'event: ' + event + '\ndata: ' + JSON.stringify(data) + '\n\n';
  for (const res of dashboardClients) {
    try { res.write(payload); } catch { dashboardClients.delete(res); }
  }
}

function broadcastPublic(event, data) {
  if (!publicClients.size) return;
  const payload = 'event: ' + event + '\ndata: ' + JSON.stringify(data) + '\n\n';
  for (const res of publicClients) {
    try { res.write(payload); } catch { publicClients.delete(res); }
  }
}

module.exports = { dashboardClients, publicClients, broadcast, broadcastPublic };
