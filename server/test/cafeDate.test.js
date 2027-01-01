/**
 * Unit tests for src/cafeDate.js and the cafe-local store helpers.
 *
 * Timestamps are stored as UTC instants, but "today", cash closing and the
 * daily reports must bucket them by the cafe's wall clock. Asia/Kolkata is a
 * fixed +05:30 zone, so its day boundary sits at 18:30Z — the cleanest
 * place to catch a UTC leak. DST zones are exercised with America/New_York.
 *
 * Run: npm test        (node --test test/)
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const cafeDate = require('../src/cafeDate');
const store = require('../src/store');

// cafeDate pins the process zone (src/timezone.js) unless TZ was set; the
// test process has no TZ, so these suites run against Asia/Kolkata.
const IST = cafeDate.timeZone;

test('cafeDate pins the cafe timezone (APP_TIMEZONE default Asia/Kolkata)', () => {
  assert.equal(IST, 'Asia/Kolkata');
});

test('localDate rolls the calendar at the local midnight, not UTC midnight', () => {
  const zone = 'Asia/Kolkata';
  // 18:29Z is still the previous local day; 18:30Z is local midnight.
  assert.equal(cafeDate.localDate('2027-01-01T18:29:59.000Z', zone), '2027-01-01');
  assert.equal(cafeDate.localDate('2027-01-01T18:30:00.000Z', zone), '2027-01-02');
  assert.equal(cafeDate.localDate('2027-01-01T09:15:00.000Z', zone), '2027-01-01');
  // UTC zone rolls over at 00:00Z.
  assert.equal(cafeDate.localDate('2027-01-01T18:30:00.000Z', 'UTC'), '2027-01-01');
  assert.equal(cafeDate.localDate('2027-01-01T00:00:00.000Z', 'UTC'), '2027-01-01');
  assert.equal(cafeDate.localDate('2026-12-31T23:59:59.000Z', 'UTC'), '2026-12-31');
  assert.equal(cafeDate.localDate('not-a-date', zone), '');
});

test('localDayBounds converts a local day into ISO UTC queryRange bounds', () => {
  assert.deepEqual(cafeDate.localDayBounds('2027-01-02', 'Asia/Kolkata'), {
    from: '2027-01-01T18:30:00.000Z',
    to: '2027-01-02T18:30:00.000Z',
  });
  assert.deepEqual(cafeDate.localDayBounds('2027-01-02', 'UTC'), {
    from: '2027-01-02T00:00:00.000Z',
    to: '2027-01-03T00:00:00.000Z',
  });
});

test('localDayBounds handles DST transitions (America/New_York)', () => {
  // Spring forward 2027-03-14: a 23-hour local day.
  assert.deepEqual(cafeDate.localDayBounds('2027-03-14', 'America/New_York'), {
    from: '2027-03-14T05:00:00.000Z',
    to: '2027-03-15T04:00:00.000Z',
  });
  // Fall back 2027-11-07: a 25-hour local day.
  assert.deepEqual(cafeDate.localDayBounds('2027-11-07', 'America/New_York'), {
    from: '2027-11-07T04:00:00.000Z',
    to: '2027-11-08T05:00:00.000Z',
  });
});

test('addDays shifts calendar days across month and year boundaries', () => {
  assert.equal(cafeDate.addDays('2027-01-31', 1), '2027-02-01');
  assert.equal(cafeDate.addDays('2027-03-01', -1), '2027-02-28');
  assert.equal(cafeDate.addDays('2028-02-28', 1), '2028-02-29');
  assert.equal(cafeDate.addDays('2027-12-31', 1), '2028-01-01');
  assert.equal(cafeDate.addDays('2027-01-01', -1), '2026-12-31');
});

test('localHour gives the cafe-local hour of an instant', () => {
  assert.equal(cafeDate.localHour('2027-01-01T18:30:00.000Z', 'Asia/Kolkata'), 0);
  assert.equal(cafeDate.localHour('2027-01-01T04:45:00.000Z', 'Asia/Kolkata'), 10);
  assert.equal(cafeDate.localHour('2027-01-01T09:15:00.000Z', 'UTC'), 9);
});

test('weekdayShort labels the local day', () => {
  // 2027-01-01 is a Friday.
  assert.equal(cafeDate.weekdayShort('2027-01-01', 'Asia/Kolkata'), 'Fri');
  assert.equal(cafeDate.weekdayShort('2027-01-02', 'Asia/Kolkata'), 'Sat');
});

test('zonedTimeToUtc converts wall-clock time in a zone to the UTC instant', () => {
  assert.equal(cafeDate.zonedTimeToUtc(2027, 1, 2, 0, 0, 'Asia/Kolkata').toISOString(), '2027-01-01T18:30:00.000Z');
  assert.equal(cafeDate.zonedTimeToUtc(2027, 1, 2, 0, 0, 'UTC').toISOString(), '2027-01-02T00:00:00.000Z');
  assert.equal(cafeDate.zonedTimeToUtc(2027, 3, 14, 0, 0, 'America/New_York').toISOString(), '2027-03-14T05:00:00.000Z');
});

test('store.todayISO is the cafe-local date', () => {
  // The instant 2027-01-01T18:30:00Z… asserted via the module itself, since
  // "now" moves: localDate must equal the date part of the same computation.
  assert.equal(store.todayISO(), cafeDate.localDate(new Date(), IST));
});

test('store.datePart converts absolute instants to the cafe-local day', () => {
  assert.equal(store.datePart('2027-01-01T18:30:00.000Z'), '2027-01-02');
  assert.equal(store.datePart('2027-01-01T17:00:00.000Z'), '2027-01-01');
  assert.equal(store.datePart(new Date('2027-01-01T18:30:00.000Z')), '2027-01-02');
  // An explicit +05:30 offset keeps its own wall-clock date.
  assert.equal(store.datePart('2027-01-01T18:30:00+05:30'), '2027-01-01');
  assert.equal(store.datePart('2027-01-02T00:00:00.000Z'), '2027-01-02');
});

test('store.datePart leaves zone-less calendar values untouched', () => {
  // Date-only strings (attendance days, coupon expiry dates)…
  assert.equal(store.datePart('2027-01-05'), '2027-01-05');
  // …and naive datetimes (table reservations from datetime-local inputs).
  assert.equal(store.datePart('2027-01-05T21:00'), '2027-01-05');
  assert.equal(store.datePart('2027-01-05 21:00:00'), '2027-01-05');
  // Garbage falls back to the literal slice, as before.
  assert.equal(store.datePart(''), '');
  assert.equal(store.datePart(undefined), '');
});
