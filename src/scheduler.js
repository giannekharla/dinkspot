// Background jobs: unpaid holds, walk-in call timeouts, booking reminders, and closing out finished reservations.
const db = require('./db');
const U = require('./util');
const Q = require('./queue');
const money = require('./money');
const extend = require('./extend');

async function tick() {
  const now = U.nowStr();
  await Q.expireCalls();
  await money.expireHolds();

  // A receipt that nobody checked before the booking time passed: release the slot and tell the player what to do.
  const stale = await db.q("SELECT * FROM reservations WHERE status = 'payment_submitted' AND end_at <= ?", [now]);
  for (const r of stale) {
    await db.q("UPDATE payments SET status = 'rejected', reject_reason = 'The booking time passed before the payment was checked' WHERE reservation_id = ? AND status = 'submitted'", [r.id]);
    await db.q("UPDATE reservations SET status = 'expired', cancelled_at = ?, cancel_cause = 'expired', cancel_note = 'The booking time passed before the payment was confirmed.' WHERE id = ?", [now, r.id]);
    await U.notify(r.user_id, 'booking_expired', 'Booking expired',
      `${U.resCode(r.id)}: the booking time passed before your payment was confirmed. If you did pay, open this booking and report a payment problem so staff can sort it out.`, `booking:${r.id}`);
    await U.log(null, 'Booking expire', U.resCode(r.id), 'Auto: payment was never confirmed');
  }

  // Reminders: one hour before the start time
  const soon = await db.q(
    `${U.RES_SELECT} WHERE r.status = 'confirmed' AND r.reminder_sent = 0 AND r.user_id IS NOT NULL
     AND r.start_at > ? AND r.start_at <= ?`, [now, U.fromMs(U.toMs(now) + 60 * 60000)]);
  for (const r of soon) {
    const owes = U.round2(Number(r.total_amount) - Number(r.paid_amount));
    await U.notify(r.user_id, 'booking_reminder', 'Booking reminder',
      `${U.resCode(r.id)}: your ${r.court_name} booking starts at ${U.fmt12(r.start_at)}. Please arrive 10 minutes early.${owes > 0 ? ` Balance to pay at the desk: ${U.peso(owes)}.` : ''}`,
      `booking:${r.id}`);
    await db.q('UPDATE reservations SET reminder_sent = 1 WHERE id = ?', [r.id]);
  }

  // Reservations whose time is over
  const missed = await db.q("SELECT * FROM reservations WHERE status = 'confirmed' AND end_at <= ?", [now]);
  for (const r of missed) {
    await db.q("UPDATE reservations SET status = 'no_show' WHERE id = ?", [r.id]);
    await U.notify(r.user_id, 'booking_noshow', 'Marked as no-show',
      `${U.resCode(r.id)}: your group did not check in, so no refund applies.`, `booking:${r.id}`);
    await U.log(null, 'Booking no-show', U.resCode(r.id), 'Auto: never checked in');
  }
  const done = await db.q("SELECT * FROM reservations WHERE status = 'checked_in' AND end_at <= ?", [now]);
  for (const r of done) {
    await db.q("UPDATE court_sessions SET status = 'finished', ended_at = ? WHERE reservation_id = ? AND status = 'playing'", [now, r.id]);
    await db.q("UPDATE reservations SET status = 'completed' WHERE id = ?", [r.id]);
    await U.log(null, 'Booking complete', U.resCode(r.id), 'Auto: session time ended');
    // Paid extra time carries on without anyone having to check in again.
    const next = await db.one("SELECT * FROM reservations WHERE parent_id = ? AND status = 'confirmed'", [r.id]);
    if (next) await extend.startContinuation(next);
  }
}

function start() {
  const run = () => tick().catch((e) => console.error('Scheduler error:', e.message));
  setInterval(run, 15000);
  run();
}

module.exports = { start, tick };
