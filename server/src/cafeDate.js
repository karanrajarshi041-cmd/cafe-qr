/**
 * Cafe-local calendar helpers.
 *
 * Stored timestamps are absolute UTC instants (store.nowISO() writes ISO
 * strings), but the business "day" is the cafe's: "today", cash closing and
 * the daily reports must bucket those instants by the cafe's wall clock.
 * `Date.prototype.toISOString()` is UTC no matter what timezone the process
 * is pinned to, and Node hosts run in UTC — which shifted India's days by
 * 5.5 hours: an 18:30Z order belongs to the *next* day in Asia/Kolkata, yet
 * the UTC-based helpers put it on the previous one.
 *
 * Every helper here computes the local calendar with
 * `Intl.DateTimeFormat('en-CA', { timeZone })` ('en-CA' formats dates as
 * YYYY-MM-DD) and converts a local day's start/end back into ISO UTC bounds
 * for store.queryRange(). The zone is the one src/timezone.js pins the
 * process to (APP_TIMEZONE, or the operator's explicit TZ); each helper
 * accepts an explicit zone so tests can exercise other zones, including DST.
 */
'use strict';

require('./timezone'); // pin process.env.TZ before this module reads it

const DEFAULT_ZONE = (() => {
  const tz = process.env.TZ || 'UTC';
  try {
    new Intl.DateTimeFormat('en', { timeZone: tz });
    return tz;
  } catch {
    return 'UTC'; // an operator-set TZ we cannot interpret; fall back safely
  }
})();

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const dateFmts = new Map();
const partFmts = new Map();
const localFmt = (zone) => {
  if (!dateFmts.has(zone)) {
    dateFmts.set(zone, new Intl.DateTimeFormat('en-CA', {
      timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit',
    }));
  }
  return dateFmts.get(zone);
};
const zoneFmt = (zone) => {
  if (!partFmts.has(zone)) {
    partFmts.set(zone, new Intl.DateTimeFormat('en-US', {
      timeZone: zone, hourCycle: 'h23',
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
    }));
  }
  return partFmts.get(zone);
};

const asDate = (at) => (at instanceof Date ? at : new Date(at));

function assertDate(dateStr) {
  if (!DATE_RE.test(String(dateStr))) {
    throw new Error(`expected a 'YYYY-MM-DD' date, got "${dateStr}"`);
  }
}

function parseDate(dateStr) {
  assertDate(dateStr);
  const [y, m, d] = String(dateStr).split('-').map(Number);
  return { y, m, d };
}

/** 'YYYY-MM-DD' of the instant `at` in `zone` ('' when `at` is not a date). */
function localDate(at = new Date(), zone = DEFAULT_ZONE) {
  const d = asDate(at);
  return Number.isNaN(d.getTime()) ? '' : localFmt(zone).format(d);
}

/** Wall-clock parts {year,month,day,hour,minute,second} of `at` in `zone`. */
function zonedParts(at, zone = DEFAULT_ZONE) {
  const out = {};
  for (const p of zoneFmt(zone).formatToParts(asDate(at))) out[p.type] = p.value;
  return out;
}

/** Offset of `zone` from UTC in minutes at instant `at` (positive = ahead). */
function zoneOffsetMinutes(at, zone = DEFAULT_ZONE) {
  const p = zonedParts(at, zone);
  // %24 guards ICU builds that render midnight as hour '24'.
  const asUTC = Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day),
    Number(p.hour) % 24, Number(p.minute), Number(p.second));
  return Math.round((asUTC - asDate(at).getTime()) / 60000);
}

/**
 * The instant of a wall-clock time (y, m, d, hh:mm) in `zone`, as a Date.
 * Two passes settle the offset across DST transitions.
 */
function zonedTimeToUtc(y, m, d, hours = 0, minutes = 0, zone = DEFAULT_ZONE) {
  const wall = Date.UTC(y, m - 1, d, hours, minutes);
  let ts = wall - zoneOffsetMinutes(new Date(wall), zone) * 60000;
  ts = wall - zoneOffsetMinutes(new Date(ts), zone) * 60000;
  return new Date(ts);
}

/** Shift a 'YYYY-MM-DD' date by n days (pure calendar arithmetic). */
function addDays(dateStr, n) {
  const { y, m, d } = parseDate(dateStr);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

/** Inclusive ISO-UTC bound: local midnight starting the cafe-local day. */
function localDayStart(dateStr, zone = DEFAULT_ZONE) {
  const { y, m, d } = parseDate(dateStr);
  return zonedTimeToUtc(y, m, d, 0, 0, zone).toISOString();
}

/** Exclusive ISO-UTC bound: local midnight starting the NEXT cafe-local day. */
function localDayEnd(dateStr, zone = DEFAULT_ZONE) {
  return localDayStart(addDays(dateStr, 1), zone);
}

/**
 * { from, to } — inclusive/exclusive ISO-UTC bounds of the cafe-local day,
 * ready for store.queryRange(collection, field, bounds.from, bounds.to).
 */
function localDayBounds(dateStr, zone = DEFAULT_ZONE) {
  return { from: localDayStart(dateStr, zone), to: localDayEnd(dateStr, zone) };
}

/** Local 0-23 hour of the instant `at` (hourly report buckets). */
function localHour(at, zone = DEFAULT_ZONE) {
  const d = asDate(at);
  if (Number.isNaN(d.getTime())) return NaN;
  return Number(zonedParts(d, zone).hour) % 24;
}

/** Short weekday label ('Mon') of the cafe-local day `dateStr`. */
function weekdayShort(dateStr, zone = DEFAULT_ZONE) {
  // Noon of that local day: local midnight plus 12 real hours stays within
  // the same calendar day even across a DST shift.
  const noon = new Date(Date.parse(localDayStart(dateStr, zone)) + 12 * 3600 * 1000);
  return new Intl.DateTimeFormat('en-IN', { timeZone: zone, weekday: 'short' }).format(noon);
}

module.exports = {
  timeZone: DEFAULT_ZONE,
  localDate, zonedParts, zoneOffsetMinutes, zonedTimeToUtc,
  addDays, localDayStart, localDayEnd, localDayBounds, localHour, weekdayShort,
};
