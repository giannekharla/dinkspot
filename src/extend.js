// Extra time. A player (or staff for a walk-in group) can add one more hour to a running session,
// but only when nothing else needs that court: no booking next, no maintenance, no group waiting.
const db = require('./db');
const U = require('./util');
const { HttpError } = U;

// Returns the reason an extension is not possible, or null when it is.
async function blockReason(court, endStr, s, excludeResId = 0) {
  if (court.status !== 'active') return `${court.name} is no longer taking new bookings.`;
  const date = endStr.slice(0, 10);
  const hrs = U.hoursFor(s, date);
  const nextEnd = U.fromMs(U.toMs(endStr) + 36e5);
  const closeAt = hrs.closed ? null : `${date} ${hrs.close.length === 5 ? hrs.close + ':00' : hrs.close}`;
  if (!closeAt || nextEnd > closeAt) return `The facility closes at ${hrs.closed ? 'this time' : U.fmt12(hrs.close)}, so there is no time left to add.`;
  const booked = await db.q(
    `SELECT id FROM reservations WHERE court_id = ? AND status IN (${U.HOLDING_SQL}) AND start_at < ? AND end_at > ? AND id <> ? LIMIT 1`,
    [court.id, nextEnd, endStr, excludeResId]);
  if (booked.length) return 'The next time slot on this court is already booked.';
  const mb = await db.q('SELECT id FROM maintenance_blocks WHERE court_id = ? AND start_at < ? AND end_at > ? LIMIT 1', [court.id, nextEnd, endStr]);
  if (mb.length) return 'This court goes into maintenance right after the session.';
  const [{ n }] = await db.q("SELECT COUNT(*) AS n FROM queue_entries WHERE status = 'waiting'");
  if (n > 0) return 'A group is waiting for a court.';
  return null;
}

const hourPrice = (court, endStr, s) => U.priceBetween(court, endStr, U.fromMs(U.toMs(endStr) + 36e5), s.peak);

/* ---------- players (reservations) ---------- */
async function extensionInfo(r, s) {
  const court = await db.one('SELECT * FROM courts WHERE id = ?', [r.court_id]);
  const nextEnd = U.fromMs(U.toMs(r.end_at) + 36e5);
  const base = { price: hourPrice(court, r.end_at, s), startAt: r.end_at, endAt: nextEnd, down: U.downAmount(hourPrice(court, r.end_at, s), s) };
  const no = (reason) => ({ ...base, allowed: false, reason });
  if (r.status !== 'checked_in') return no('You can add time once your session has started.');
  if (r.end_at <= U.nowStr()) return no('Your session time is over.');
  const open = await db.one(
    "SELECT id FROM reservations WHERE parent_id = ? AND status IN ('awaiting_payment','payment_submitted','confirmed') LIMIT 1", [r.id]);
  if (open) return no('You already asked for extra time on this session.');
  const reason = await blockReason(court, r.end_at, s, r.id);
  return reason ? no(reason) : { ...base, allowed: true, reason: null };
}

// Extra time is a normal booking for the next hour, linked to the current one, paid the normal way.
async function requestExtension(r, user, plan) {
  const s = await U.getSettings();
  const info = await extensionInfo(r, s);
  if (!info.allowed) throw new HttpError(409, info.reason);
  const made = await U.createReservation({
    userId: user.id, customerName: r.customer_name, courtId: r.court_id, date: r.end_at.slice(0, 10),
    hour: Number(r.end_at.slice(11, 13)), duration: 1, players: r.players, actor: user, staff: false,
    extension: true, plan, parentId: r.id, excludeId: r.id,
  });
  await U.log(user, 'Booking extend', U.resCode(made.id), `Extra hour after ${U.resCode(r.id)}, ${U.peso(made.total)}`);
  return made;
}

/* ---------- the extra hour begins when the first one ends ---------- */
async function startContinuation(child) {
  const busy = await db.one("SELECT id FROM court_sessions WHERE court_id = ? AND status = 'playing' LIMIT 1", [child.court_id]);
  if (busy) return false;
  const now = U.nowStr();
  const done = await db.q("UPDATE reservations SET status = 'checked_in' WHERE id = ? AND status = 'confirmed'", [child.id]);
  if (!done.affectedRows) return false;
  await db.q(
    `INSERT INTO court_sessions (court_id, source, reservation_id, label, players, start_at, expected_end_at) VALUES (?, 'reservation', ?, ?, ?, ?, ?)`,
    [child.court_id, child.id, child.customer_name, child.players, now, child.end_at]);
  await U.notify(child.user_id, 'booking_checkin', 'Extra time started',
    `${U.resCode(child.id)}: your extra hour has started. Keep playing!`, `booking:${child.id}`);
  await U.log(null, 'Booking check-in', U.resCode(child.id), 'Auto: extra time continues');
  return true;
}

async function startContinuationIfDue(childId) {
  const child = await db.one('SELECT * FROM reservations WHERE id = ?', [childId]);
  if (!child || child.status !== 'confirmed' || !child.parent_id) return false;
  const now = U.nowStr();
  if (child.start_at > now || child.end_at <= now) return false;
  const parent = await db.one('SELECT status FROM reservations WHERE id = ?', [child.parent_id]);
  if (parent && parent.status === 'checked_in') return false; // the scheduler starts it when the first hour ends
  return startContinuation(child);
}

/* ---------- walk-in groups (staff) ---------- */
async function walkinExtensionInfo(entry) {
  const s = await U.getSettings();
  const session = await db.one("SELECT * FROM court_sessions WHERE queue_entry_id = ? AND status = 'playing'", [entry.id]);
  if (!session) return { allowed: false, reason: 'This group is not on a court.' };
  const court = await db.one('SELECT * FROM courts WHERE id = ?', [session.court_id]);
  const price = hourPrice(court, session.expected_end_at, s);
  const reason = await blockReason(court, session.expected_end_at, s);
  return { allowed: !reason, reason, price, session, court };
}

module.exports = { blockReason, extensionInfo, requestExtension, startContinuation, startContinuationIfDue, walkinExtensionInfo };
