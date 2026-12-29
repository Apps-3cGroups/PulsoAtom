import { nextDate } from './overview-query.js';
import { previousDate } from './daily-activity.js';

export const S3_START_TIME = '07:03';
export const S3_TIMEZONE = 'America/Tegucigalpa';
export function activeDelivery(day, from = process.env.ATOM_S3_DAILY_FROM) {
  return Boolean(from && /^\d{4}-\d{2}-\d{2}$/.test(from) && day >= from);
}
export function detectionStart(day, configuredTime) {
  return activeDelivery(day) && configuredTime < S3_START_TIME ? S3_START_TIME : configuredTime;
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
// The S3 detector stops polling at midnight. Until the morning cutoff, the
// last completed delivery still owns the daily queue (including retries).
const RECOVERY_STOP = '06:40';
export function recoveryWindow(now, configuredTime) {
  const { day, time, cut } = deliveryClock(now);
  const overnight = time < RECOVERY_STOP && activeDelivery(cut);
  const delivery = overnight ? cut : day;
  if (!overnight && time < detectionStart(day, configuredTime)) return null;
  if (!activeDelivery(delivery) && (time < '02:00' || time >= '17:40')) return null;
  const nextDay = nextDate(delivery);
  return {
    activityDate: previousDate(delivery),
    requiresLoads: activeDelivery(delivery),
    detectionStartAt: Date.parse(delivery + 'T' + detectionStart(delivery, configuredTime) + ':00-06:00'),
    detectionReference: overnight ? Date.parse(day + 'T00:00:00-06:00') : +now,
    deadline: Date.parse(nextDay + 'T' + RECOVERY_STOP + ':00-06:00'),
  };
}
export const lotKey = (country, date) => 'ATOM-S3:' + country + ':' + date;
