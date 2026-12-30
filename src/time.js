'use strict';

const { OPEN_HOUR, CLOSE_HOUR, DAY_END_HOUR } = require('./config');
const { toAr, pad2 } = require('./text');

/* Working hours and the business-day key. */

function bizDayKey(d) {
  const x = d ? new Date(d) : new Date();
  if (isNaN(x.getTime())) return '';
  const y = new Date(x.getTime());
  if (y.getHours() < DAY_END_HOUR) y.setDate(y.getDate() - 1);
  return y.getFullYear() + '-' + pad2(y.getMonth() + 1) + '-' + pad2(y.getDate());
}

function isOpenHours(d) {
  const h = (d ? new Date(d) : new Date()).getHours();
  if (OPEN_HOUR === CLOSE_HOUR) return true;
  if (OPEN_HOUR < CLOSE_HOUR) return h >= OPEN_HOUR && h < CLOSE_HOUR;
  return h >= OPEN_HOUR || h < CLOSE_HOUR;
}

const CLOSED_HOURS_MESSAGE = 'المطعم مقفول دلوقتي — بنستقبل أوردرات من ' + toAr(OPEN_HOUR) + ' الصبح لـ ' + toAr(CLOSE_HOUR) + ' الفجر.';

module.exports = { bizDayKey, isOpenHours, CLOSED_HOURS_MESSAGE };
