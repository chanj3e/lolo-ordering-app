'use strict';

const { listOrders, save } = require('./orders');
const { notifyOrder } = require('./push');
const { broadcast } = require('./events');
const log = require('./log');

/* "Has your order arrived?" is asked ten minutes after an order leaves with the
   driver. The due time is stored on the order, so a restart does not lose it. */

const ARRIVAL_ASK_MS = Number(process.env.LOLO_ARRIVAL_ASK_MS) > 0 ? Number(process.env.LOLO_ARRIVAL_ASK_MS) : 10 * 60 * 1000;

function arrivalSweep() {
  const now = Date.now();
  let changed = false;
  listOrders().forEach((o) => {
    if (o.status !== 'out_for_delivery') return;
    if (o.arrivalAskedAt) return;
    const due = o.arrivalDueAt ? Date.parse(o.arrivalDueAt) : 0;
    if (!due) {
      o.arrivalDueAt = new Date((o.outAt ? Date.parse(o.outAt) : now) + ARRIVAL_ASK_MS).toISOString();
      changed = true;
      return;
    }
    if (now < due) return;
    o.arrivalAskedAt = new Date().toISOString();
    changed = true;
    notifyOrder(o, 'وصل أوردرك؟ — لولو', 'أوردر #' + (o.seq || o.number) + ' المفروض يكون وصلك. افتح الأوردر وأكد لنا إنه وصل.').catch(() => {});
    broadcast('update', o);
    log.info('سؤال وصول لأوردر #' + o.number);
  });
  if (changed) save();
}

function startArrivalSweep() {
  setInterval(arrivalSweep, 15000).unref();
  setTimeout(arrivalSweep, 3000).unref();
}

module.exports = { startArrivalSweep, ARRIVAL_ASK_MS };
