import { previousDate } from './daily-activity.js';

export const S3_START_TIME = '07:03';
export const S3_TIMEZONE = 'America/Tegucigalpa';
export function activeDelivery(day, from = process.env.ATOM_S3_DAILY_FROM) {
  return Boolean(from && /^\d{4}-\d{2}-\d{2}$/.test(from) && day >= from);
}
export function deliveryClock(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: S3_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hourCycle: 'h23',
    hour: '2-digit',
    minute: '2-digit',
  }).formatToParts(now);
  const part = (name) => parts.find((p) => p.type === name).value;
  const day = [part('year'), part('month'), part('day')].join('-');
  const time = part('hour') + ':' + part('minute');
  return { day, time, cut: previousDate(day), due: activeDelivery(day) && time >= S3_START_TIME };
}
export const lotKey = (country, date) => 'ATOM-S3:' + country + ':' + date;
