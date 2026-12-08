// Shared helpers: Philippine time, settings, pricing, live court board, booking rules.
// (Money, refunds, courts and extensions live in money.js, courts.js and extend.js.)
const db = require('./db');

/* ---------- errors ---------- */
class HttpError extends Error {
  constructor(status, message, extra = {}) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}
const wrap = (fn) => (req, res, next) =>
  Promise.resolve(fn(req, res, next)).catch((err) => {
    if (err instanceof HttpError) return res.status(err.status).json({ error: err.message, ...err.extra });
    if (err && err.code === 'ER_DUP_ENTRY') return res.status(409).json({ error: 'That value is already in use.' });
    console.error(err);
    res.status(500).json({ error: 'Something went wrong on the server. Please try again.' });
  });

/* ---------- time (Asia/Manila, stored as plain "YYYY-MM-DD HH:MM:SS") ---------- */
const clock = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Manila', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
});
const pad = (n) => String(n).padStart(2, '0');
function nowStr() {
  const p = Object.fromEntries(clock.formatToParts(new Date()).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}:${p.second}`;
}
const toMs = (s) => { s = String(s); return Date.parse(s.length === 10 ? `${s}T00:00:00Z` : `${s.replace(' ', 'T')}Z`); };
const fromMs = (ms) => new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
const nowMs = () => toMs(nowStr());
const todayStr = () => nowStr().slice(0, 10);
const addDays = (d, n) => fromMs(toMs(d) + n * 864e5).slice(0, 10);
const dow = (d) => new Date(toMs(d)).getUTCDay();
const slotStart = (date, h) => `${date} ${pad(h)}:00:00`;
const hm = (t) => { const [h, m] = String(t).split(':').map(Number); return h * 60 + (m || 0); };
function fmt12(s) {
  const t = String(s).length > 8 ? String(s).slice(11, 16) : String(s).slice(0, 5);
  let [h, m] = t.split(':').map(Number);
  const ap = h >= 12 ? 'PM' : 'AM';
  h = h % 12 || 12;
  return `${h}:${pad(m)} ${ap}`;
}
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
function whenText(s) {
  const d = String(s).slice(0, 10), t = nowStr().slice(0, 10);
  if (d === t) return fmt12(s);
  if (d === addDays(t, 1)) return `tomorrow ${fmt12(s)}`;
  return `${MONTHS[Number(d.slice(5, 7)) - 1]} ${Number(d.slice(8, 10))}, ${fmt12(s)}`;
}
const peso = (n) => `₱${Number(n).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/* ---------- codes ---------- */
const resCode = (id) => `PB-${2000 + id}`;
const queueCode = (id) => `Q-${100 + id}`;
const userCode = (id) => `U-${String(id).padStart(4, '0')}`;
const sessionCode = (id) => `S-${100 + id}`;

/* ---------- settings ---------- */
let settingsCache = null;
async function getSettings() {
  if (settingsCache) return settingsCache;
  const rows = await db.q('SELECT k, v FROM settings');
  const stored = {};
  rows.forEach((r) => { stored[r.k] = JSON.parse(r.v); });
  const out = {};
  for (const [k, def] of Object.entries(db.DEFAULT_SETTINGS)) out[k] = { ...def, ...(stored[k] || {}) };
  settingsCache = out;
  return out;
}
async function saveSetting(k, v) {
  await db.q('INSERT INTO settings (k, v) VALUES (?, ?) ON DUPLICATE KEY UPDATE v = VALUES(v)', [k, JSON.stringify(v)]);
  settingsCache = null;
}
function hoursFor(s, date) {
  const h = s.hours[dow(date)];
  if (!h || h.closed) return { closed: true };
  const openMin = hm(h.open), closeMin = hm(h.close);
  const first = Math.ceil(openMin / 60), end = Math.floor(closeMin / 60);
  if (first >= end) return { closed: true };
  return { closed: false, open: h.open, close: h.close, openMin, closeMin, first, end };
}
const slotPrice = (court, hour, peak) =>
  hour >= peak.start && hour < peak.end ? Number(court.peak_rate) : Number(court.offpeak_rate);
const round2 = (n) => Math.round(Number(n) * 100) / 100;

// Price for any stretch of time (walk-in sessions can start at odd minutes): each hour it touches counts in proportion.
function priceBetween(court, startStr, endStr, peak) {
  const a = toMs(startStr), b = toMs(endStr);
  let total = 0;
  for (let t = Math.floor(a / 36e5) * 36e5; t < b; t += 36e5) {
    const overlap = Math.min(b, t + 36e5) - Math.max(a, t);
    if (overlap > 0) total += slotPrice(court, new Date(t).getUTCHours(), peak) * (overlap / 36e5);
  }
  return Math.round(total);
}
// Down payment: the admin's percentage of the total, rounded up to a whole peso.
const downAmount = (total, s) => Math.min(Number(total), Math.ceil((Number(total) * s.rules.downPaymentPercent) / 100));

/* ---------- notifications & activity log ---------- */
async function notify(userId, type, title, body, ref = null, run = db.q) {
  if (!userId) return;
  await run('INSERT INTO notifications (user_id, type, title, body, ref, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    [userId, type, title, body, ref, nowStr()]);
}
async function log(actor, action, item, details) {
  await db.q(
    'INSERT INTO activity_logs (actor_id, actor_name, actor_role, action, item, details, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    [actor ? actor.id : null, actor ? `${actor.first_name} ${actor.last_name}` : 'System', actor ? actor.role : 'system',
      action, item || null, String(details || '').slice(0, 300), nowStr()]);
}

/* ---------- reservation states ---------- */
// A reservation in any of these states keeps its slot taken.
const HOLDING = ['awaiting_payment', 'payment_submitted', 'confirmed', 'checked_in', 'completed'];
const HOLDING_SQL = HOLDING.map((x) => `'${x}'`).join(',');
// "Upcoming" ones the player still has to act on or turn up for.
const OPEN = ['awaiting_payment', 'payment_submitted', 'confirmed', 'checked_in'];

/* ---------- live court board ---------- */
async function getBoard() {
  const s = await getSettings();
  const now = nowStr(), nowM = toMs(now), buf = s.rules.bufferMinutes;
  const courts = await db.q("SELECT * FROM courts WHERE status <> 'deleted' ORDER BY id");
  const sessions = await db.q("SELECT * FROM court_sessions WHERE status = 'playing'");
  const maint = await db.q('SELECT * FROM maintenance_blocks WHERE end_at > ? ORDER BY start_at', [now]);
  const resv = await db.q(
    `SELECT r.*, u.first_name FROM reservations r LEFT JOIN users u ON u.id = r.user_id
     WHERE r.status IN ('awaiting_payment','payment_submitted','confirmed','checked_in') AND r.end_at > ? ORDER BY r.start_at`, [now]);
  const holds = await db.q(
    "SELECT * FROM queue_entries WHERE status IN ('called','checked_in') AND court_id IS NOT NULL");
  const today = todayStr();
  const hrs = hoursFor(s, today);
  const closeAt = hrs.closed ? null : `${today} ${hrs.close.length === 5 ? hrs.close + ':00' : hrs.close}`;
  const openAt = hrs.closed ? null : `${today} ${hrs.open.length === 5 ? hrs.open + ':00' : hrs.open}`;
  // Outside operating hours (or on a closed day) no walk-in session can start.
  const closedNow = hrs.closed || now < openAt || now >= closeAt;

  return courts.map((c) => {
    const cs = sessions.find((x) => x.court_id === c.id);
    const mb = maint.find((x) => x.court_id === c.id && x.start_at <= now);
    const nextMb = maint.find((x) => x.court_id === c.id && x.start_at > now);
    const cres = resv.filter((x) => x.court_id === c.id);
    const activeRes = cres.find((x) => ['confirmed', 'payment_submitted'].includes(x.status) && x.start_at <= now);
    const nextRes = cres.find((x) => x.start_at > now);
    const hold = holds.find((h) => h.court_id === c.id);
    const state = mb ? 'maintenance' : cs ? 'occupied' : activeRes ? 'reserved' : 'available';

    let freeMinutes = 0;
    if (state === 'available') {
      const blockers = [nextRes && nextRes.start_at, nextMb && nextMb.start_at, closeAt && closeAt > now ? closeAt : null].filter(Boolean);
      freeMinutes = blockers.length
        ? Math.max(0, Math.floor((toMs(blockers.sort()[0]) - nowM) / 60000) - buf)
        : 9999;
      if (closedNow) freeMinutes = 0;
    }

    let scheduleText;
    if (mb) scheduleText = `Blocked until ${fmt12(mb.end_at)}`;
    else if (cs) scheduleText = 'In session';
    else if (activeRes) scheduleText = 'Reserved, waiting for check-in';
    else if (closedNow) scheduleText = nextRes ? `Closed now; next booking ${whenText(nextRes.start_at)}` : 'Closed now';
    else if (nextRes) scheduleText = `Free now; next at ${whenText(nextRes.start_at)}`;
    else scheduleText = 'Free for the rest of the day';

    return {
      id: c.id, name: c.name, state, offpeakRate: c.offpeak_rate, peakRate: c.peak_rate,
      status: c.status, retired: c.status === 'retired', capacity: c.capacity, notes: c.notes || '',
      session: cs ? { id: cs.id, code: sessionCode(cs.id), label: cs.label, players: cs.players, startAt: cs.start_at, expectedEnd: cs.expected_end_at, source: cs.source, queueEntryId: cs.queue_entry_id, reservationId: cs.reservation_id } : null,
      maintenance: mb ? { id: mb.id, reason: mb.reason, startAt: mb.start_at, endAt: mb.end_at } : null,
      reservedNow: activeRes ? { id: activeRes.id, code: resCode(activeRes.id), customer: activeRes.customer_name, startAt: activeRes.start_at, endAt: activeRes.end_at } : null,
      nextReservation: nextRes ? { code: resCode(nextRes.id), customer: nextRes.customer_name, startAt: nextRes.start_at } : null,
      hold: hold ? { code: queueCode(hold.id), group: hold.group_name } : null,
      freeMinutes, scheduleText, closedNow,
      eligible: c.status === 'active' && state === 'available' && !closedNow && !hold && freeMinutes >= 15,
    };
  });
}

/* ---------- reservations ---------- */
const RES_SELECT = `SELECT r.*, c.name AS court_name, c.notes AS court_notes, u.email AS user_email, u.username AS user_username
  FROM reservations r JOIN courts c ON c.id = r.court_id LEFT JOIN users u ON u.id = r.user_id`;

function mapReservation(r, s) {
  const now = nowStr(), nowM = toMs(now);
  const startM = toMs(r.start_at), endM = toMs(r.end_at);
  const total = Number(r.total_amount), paid = Number(r.paid_amount || 0);
  const cutoffAt = fromMs(startM - s.rules.refundCutoffHours * 36e5);
  const dueNow = r.plan === 'down' ? downAmount(total, s) : total;
  return {
    id: r.id, code: resCode(r.id), courtId: r.court_id, courtName: r.court_name, courtNotes: r.court_notes || '',
    userId: r.user_id, customerName: r.customer_name, email: r.user_email || null,
    startAt: r.start_at, endAt: r.end_at, durationHours: r.duration_hours, players: r.players,
    total, paid, balance: Math.max(0, round2(total - paid)),
    status: r.status, paymentStatus: r.payment_status, plan: r.plan, source: r.source,
    dueNow, holdUntil: r.hold_until,
    parentId: r.parent_id, parentCode: r.parent_id ? resCode(r.parent_id) : null,
    createdAt: r.created_at, cancelNote: r.cancel_note, cancelCause: r.cancel_cause,
    refundCutoffAt: cutoffAt, beforeCutoff: now <= cutoffAt,
    needsPayment: r.status === 'awaiting_payment',
    // Players can cancel until they have sent a receipt; staff can cancel any open booking.
    canCancel: ['awaiting_payment', 'confirmed'].includes(r.status),
    canCancelStaff: OPEN.includes(r.status) && r.status !== 'checked_in',
    canCheckIn: r.status === 'confirmed' && nowM >= startM - 15 * 60000 && nowM < endM,
    canNoShow: r.status === 'confirmed' && nowM >= startM + 15 * 60000 && nowM < endM,
    canComplete: r.status === 'checked_in',
    isUpcoming: OPEN.includes(r.status) && r.end_at > now,
  };
}

async function validateSlot(run, o) {
  const s = await getSettings();
  const r = s.rules;
  const court = (await run('SELECT * FROM courts WHERE id = ?', [o.courtId]))[0];
  if (!court || court.status === 'deleted') return { error: 'Court not found.' };
  if (court.status !== 'active') return { error: `${court.name} is not open for new bookings.` };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(o.date))) return { error: 'Choose a valid date.' };
  const dur = Number(o.duration), hour = Number(o.hour);
  if (!Number.isInteger(dur) || dur < 1 || dur > r.maxBookingHours)
    return { error: r.maxBookingHours === 1 ? 'Bookings are 1 hour long.' : `Bookings can be 1 to ${r.maxBookingHours} hours long.` };
  if (!Number.isInteger(hour) || hour < 0 || hour > 23) return { error: 'Choose a valid start time.' };
  const hrs = hoursFor(s, o.date);
  if (hrs.closed) return { error: 'The facility is closed on that day.' };
  if (hour < hrs.first || hour + dur > hrs.end)
    return { error: `Bookings must fit inside opening hours (${fmt12(hrs.open)} to ${fmt12(hrs.close)}).` };

  const startAt = slotStart(o.date, hour);
  const endAt = fromMs(toMs(startAt) + dur * 36e5);
  const nowM = nowMs();
  if (o.staff) {
    if (toMs(endAt) <= nowM) return { error: 'That time has already passed.' };
  } else if (!o.extension) {
    if (toMs(startAt) < nowM + r.minLeadMinutes * 60000)
      return { error: `Please book at least ${r.minLeadMinutes} minutes before the start time.` };
    if (o.date > addDays(todayStr(), r.horizonDays))
      return { error: `You can only book up to ${r.horizonDays} days ahead.` };
  }
  const clash = await run(
    `SELECT id FROM reservations WHERE court_id = ? AND status IN (${HOLDING_SQL})
     AND start_at < ? AND end_at > ? AND id <> ? LIMIT 1`, [o.courtId, endAt, startAt, o.excludeId || 0]);
  if (clash.length) return { error: `${court.name} is already reserved at that time (${resCode(clash[0].id)}).`, conflict: true };
  // Staff can book the hour that is already under way, so only the time from now onward counts.
  const nowS = nowStr();
  const effStart = o.staff && startAt < nowS ? nowS : startAt;
  const mb = await run('SELECT reason FROM maintenance_blocks WHERE court_id = ? AND start_at < ? AND end_at > ? LIMIT 1',
    [o.courtId, endAt, effStart]);
  if (mb.length) return { error: `${court.name} is under maintenance during that time.`, conflict: true };
  const sess = await run(
    `SELECT expected_end_at FROM court_sessions WHERE court_id = ? AND status = 'playing' AND start_at < ?
     AND expected_end_at > ? AND (reservation_id IS NULL OR reservation_id <> ?) LIMIT 1`,
    [o.courtId, endAt, fromMs(toMs(effStart) - r.bufferMinutes * 60000), o.excludeId || 0]);
  if (sess.length) return { error: `${court.name} is in use until ${fmt12(sess[0].expected_end_at)}.`, conflict: true };

  const prices = [];
  for (let h = hour; h < hour + dur; h++) prices.push({ hour: h, price: slotPrice(court, h, s.peak) });
  return { court, startAt, endAt, prices, total: prices.reduce((a, b) => a + b.price, 0), duration: dur };
}

// Online (player) bookings start as a held slot waiting for payment. Staff bookings are confirmed straight away.
async function createReservation(o) {
  return db.tx(async (run) => {
    await run('SELECT id FROM courts WHERE id = ? FOR UPDATE', [o.courtId]);
    const s = await getSettings();
    if (!o.staff && !o.extension && o.userId) {
      const [{ n }] = await run(
        `SELECT COUNT(*) AS n FROM reservations WHERE user_id = ? AND status IN ('awaiting_payment','payment_submitted','confirmed')
         AND parent_id IS NULL AND end_at > ?`, [o.userId, nowStr()]);
      if (n >= s.rules.maxFuture)
        throw new HttpError(409, `You already have ${n} upcoming reservations. Cancel one or play first to book again.`);
    }
    const v = await validateSlot(run, o);
    if (v.error) throw new HttpError(409, v.error);
    const cap = v.court.capacity || 4;
    const players = Math.min(cap, Math.max(1, Number(o.players) || cap));
    const online = !o.staff;
    const plan = online ? (o.plan === 'down' ? 'down' : 'full') : null;
    const holdUntil = online
      ? fromMs(Math.min(nowMs() + s.rules.holdMinutes * 60000, toMs(v.startAt)))
      : null;
    const ins = await run(
      `INSERT INTO reservations (user_id, customer_name, court_id, start_at, end_at, duration_hours, players,
        total_amount, status, plan, source, hold_until, parent_id, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [o.userId || null, o.customerName, o.courtId, v.startAt, v.endAt, v.duration, players, v.total,
        online ? 'awaiting_payment' : 'confirmed', plan, online ? 'online' : 'onsite', holdUntil, o.parentId || null,
        o.actor ? o.actor.id : null, nowStr()]);
    return { id: ins.insertId, ...v, plan, holdUntil, players };
  });
}

module.exports = {
  HttpError, wrap, nowStr, toMs, fromMs, nowMs, todayStr, addDays, dow, pad, slotStart, hm, fmt12, whenText, peso,
  resCode, queueCode, userCode, sessionCode, getSettings, saveSetting, hoursFor, slotPrice, round2, priceBetween, downAmount,
  notify, log, getBoard, RES_SELECT, mapReservation, HOLDING, HOLDING_SQL, OPEN,
  validateSlot, createReservation,
};
