// Dates and money, always shown in the member's own time zone.

function partsOf(date, timeZone, options) {
  const out = {};
  for (const p of new Intl.DateTimeFormat('en-AU', { timeZone, ...options }).formatToParts(date)) out[p.type] = p.value;
  return out;
}

function clock(date, timeZone) {
  const p = partsOf(date, timeZone, { hour: 'numeric', minute: '2-digit', hour12: true });
  return `${p.hour}:${p.minute} ${String(p.dayPeriod || '').toLowerCase().replace(/\./g, '')}`.trim();
}

// "Tue 10 Nov 2026, 6:14 pm"
export function fmtStamp(iso, timeZone) {
  const d = new Date(iso);
  const p = partsOf(d, timeZone, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
  return `${p.weekday} ${p.day} ${p.month} ${p.year}, ${clock(d, timeZone)}`;
}

// "Tue 10 Nov, 6:14 pm"
export function fmtDayTime(iso, timeZone) {
  const d = new Date(iso);
  const p = partsOf(d, timeZone, { weekday: 'short', day: 'numeric', month: 'short' });
  return `${p.weekday} ${p.day} ${p.month}, ${clock(d, timeZone)}`;
}

// A plain calendar date such as "2026-11-09" becomes "Mon 9 Nov".
export function fmtDate(dateStr, withWeekday = true) {
  if (!dateStr) return '';
  const p = partsOf(new Date(`${dateStr}T12:00:00Z`), 'UTC', { weekday: 'short', day: 'numeric', month: 'short' });
  return withWeekday ? `${p.weekday} ${p.day} ${p.month}` : `${p.day} ${p.month}`;
}

export function addDays(dateStr, n) {
  const d = new Date(`${dateStr}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

// The Monday of the week a calendar date falls in: "2026-12-05" -> "2026-11-30".
export function mondayOf(dateStr) {
  const dow = new Date(`${dateStr}T12:00:00Z`).getUTCDay(); // 0 = Sunday
  return addDays(dateStr, -((dow + 6) % 7));
}

// The calendar date of a moment in a time zone: "2026-12-06".
export function localDate(iso, timeZone) {
  const p = partsOf(new Date(iso), timeZone, { year: 'numeric', month: '2-digit', day: '2-digit' });
  return `${p.year}-${p.month}-${p.day}`;
}

// "Sun 6 Dec" for a moment, in the member's time zone.
export function fmtDayOf(iso, timeZone) {
  const p = partsOf(new Date(iso), timeZone, { weekday: 'short', day: 'numeric', month: 'short' });
  return `${p.weekday} ${p.day} ${p.month}`;
}

// A calendar date and a clock time ("2026-12-05", "08:30") in a time zone, as a moment.
export function zonedMoment(dateStr, timeStr, timeZone) {
  const [y, mo, d] = dateStr.split('-').map(Number);
  const [h, mi] = timeStr.split(':').map(Number);
  const guess = Date.UTC(y, mo - 1, d, h, mi);
  const p = partsOf(new Date(guess), timeZone, { year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', hourCycle: 'h23' });
  const seen = Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour) % 24, Number(p.minute));
  return new Date(guess - (seen - guess));
}

export function money(n) {
  const v = Number(n) || 0;
  return Number.isInteger(v) ? `$${v}` : `$${v.toFixed(2)}`;
}

// 52 -> "52 min", 60 -> "1 h", 90 -> "1 h 30 min"
export function fmtDuration(minutes) {
  const m = Math.max(0, Math.round(Number(minutes) || 0));
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  const r = m % 60;
  return r === 0 ? `${h} h` : `${h} h ${r} min`;
}

export const CATEGORY_LABEL = { physical: 'Physical', lifestyle: 'Lifestyle', recovery: 'Recovery' };

export function plural(n, word) {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}
