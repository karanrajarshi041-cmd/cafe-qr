/**
 * Cafe-local time.
 *
 * Happy-hour windows, demo data and "today" grouping in reports all use the
 * JavaScript local clock. Hosts such as Render and Docker run in UTC, which
 * shifted India-oriented windows by 5.5 hours. Pin the process to the cafe's
 * zone unless the operator set TZ explicitly. Must be required before any
 * date code runs.
 */
if (!process.env.TZ) {
  process.env.TZ = process.env.APP_TIMEZONE || 'Asia/Kolkata';
}

module.exports = { timeZone: process.env.TZ };
