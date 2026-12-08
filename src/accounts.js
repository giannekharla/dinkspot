// Account lifecycle: deactivate, delete (soft), reactivate.
//  - A player can close their own account. Their open bookings are cancelled with no refund,
//    and they wait 7 days before they can reactivate it themselves.
//  - Staff can deactivate or delete an account (bookings are cancelled and fully refunded, since the facility caused it).
//    A deleted account can be restored by the player for 30 days; after that only staff can restore it.
//  - A player can also delete their own account (no refunds, like deactivating). They can restore it for 30 days.
//  - Staff can reactivate any account at any time.
//  - Closed accounts keep their username and email, so nobody else can take them.
const db = require('./db');
const U = require('./util');
const money = require('./money');
const Q = require('./queue');
const { HttpError } = U;

const COOLDOWN_DAYS = 7;
const RESTORE_DAYS = 30;
const OPEN_STATUSES = "'awaiting_payment','payment_submitted','confirmed','checked_in'";

async function openBookings(userId) {
  return db.q(`${U.RES_SELECT} WHERE r.user_id = ? AND r.status IN (${OPEN_STATUSES}) AND r.end_at > ? ORDER BY r.start_at`, [userId, U.nowStr()]);
}

async function legacyQueueEntry(userId) {
  return db.one("SELECT * FROM queue_entries WHERE user_id = ? AND status IN ('waiting','called','checked_in','playing') LIMIT 1", [userId]);
}

// kind: 'self' (player deactivates) | 'selfdel' (player deletes) | 'staff' (deactivated by staff) | 'deleted' (deleted by staff)
async function closeAccount(u, { kind, actor }) {
  const byPlayer = kind === 'self' || kind === 'selfdel';
  const open = await openBookings(u.id);
  const entry = await legacyQueueEntry(u.id);
  if (open.some((r) => r.status === 'checked_in') || (entry && entry.status === 'playing'))
    throw new HttpError(409, byPlayer ? 'You are on a court right now. Finish your session first.' : 'This player is on a court right now. Finish the session first.');
  // The player's own choice means no refunds; staff closing an account refunds everything.
  const cause = byPlayer ? 'deactivate' : 'staff';
  const note = {
    self: 'Your account was deactivated.', selfdel: 'Your account was deleted.',
    deleted: 'Your account was deleted by staff.', staff: 'Your account was deactivated by staff.',
  }[kind];
  for (const r of open) await money.cancelReservation(r, { actor, cause, note });
  if (entry) await Q.closeEntry(entry.id, 'removed', actor, 'Account closed');
  const now = U.nowStr();
  if (kind === 'deleted' || kind === 'selfdel') {
    await db.q("UPDATE users SET status = 'deleted', deleted_at = ?, deactivation_kind = ?, reactivate_after = NULL WHERE id = ?", [now, kind, u.id]);
  } else {
    await db.q('UPDATE users SET status = ?, deactivated_at = ?, deactivation_kind = ?, reactivate_after = ? WHERE id = ?',
      ['inactive', now, kind, kind === 'self' ? U.fromMs(U.toMs(now) + COOLDOWN_DAYS * 864e5) : null, u.id]);
  }
  return open.length;
}

// What a closed account owner is allowed to do from the login page.
function reactivationState(u) {
  const now = U.nowStr();
  if (u.status === 'active') return { canReactivate: true };
  const fmtDay = (s) => `${U.whenText(s)}`;
  if (u.role !== 'player') return { canReactivate: false, reason: 'Staff accounts are restored by another staff member.' };
  if (u.status === 'deleted') {
    const until = U.fromMs(U.toMs(u.deleted_at) + RESTORE_DAYS * 864e5);
    if (now <= until) return { canReactivate: true, until };
    return { canReactivate: false, reason: `Accounts can only be restored on your own for ${RESTORE_DAYS} days. Please contact the facility to restore this one.` };
  }
  if (u.deactivation_kind === 'staff')
    return { canReactivate: false, reason: 'This account was deactivated by staff. Please contact the facility.' };
  if (u.reactivate_after && now < u.reactivate_after)
    return { canReactivate: false, availableAt: u.reactivate_after, reason: `You can reactivate on ${u.reactivate_after.slice(0, 10)} at ${U.fmt12(u.reactivate_after)}, ${COOLDOWN_DAYS} days after deactivating.` };
  return { canReactivate: true };
}

async function activate(u, actor, how) {
  await db.q(
    "UPDATE users SET status = 'active', deactivated_at = NULL, deactivation_kind = NULL, reactivate_after = NULL, deleted_at = NULL WHERE id = ?", [u.id]);
  await U.log(actor || { ...u, id: u.id, role: u.role }, 'Account reactivation', U.userCode(u.id), how);
}

module.exports = { COOLDOWN_DAYS, RESTORE_DAYS, openBookings, closeAccount, reactivationState, activate };
