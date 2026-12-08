// Walk-in queue rules (staff only): calling groups, check-in, sessions with payment, skipping.
const db = require('./db');
const U = require('./util');
const money = require('./money');

const ACTIVE = ['waiting', 'called', 'checked_in', 'playing'];

const getWaiting = () => db.q("SELECT * FROM queue_entries WHERE status = 'waiting' ORDER BY joined_at, id");

async function getEntry(id) {
  const e = await db.one('SELECT * FROM queue_entries WHERE id = ?', [id]);
  if (!e) throw new U.HttpError(404, 'Queue entry not found.');
  return e;
}

// Staff can call any waiting group. Calling one ahead of an earlier group needs skipAhead (the UI asks first)
// and is noted in the activity log. Court rules still apply, so reservations are never affected.
async function callEntry(id, courtId, actor, skipAhead = false) {
  const e = await getEntry(id);
  if (e.status !== 'waiting') throw new U.HttpError(409, 'Only waiting groups can be called.');
  const waiting = await getWaiting();
  const first = waiting[0];
  const jumped = first && first.id !== e.id;
  if (jumped && !skipAhead)
    throw new U.HttpError(409, `${U.queueCode(first.id)} (${first.group_name}) has been waiting longer. Confirm to call this group first.`,
      { needsConfirm: true, first: { code: U.queueCode(first.id), group: first.group_name } });
  const board = await U.getBoard();
  const court = board.find((c) => c.id === Number(courtId));
  if (!court) throw new U.HttpError(400, 'Choose a court for this group.');
  if (!court.eligible) {
    let why = 'is not available right now';
    if (court.retired) why = 'is retired and not taking groups';
    else if (court.closedNow) why = 'is closed right now (outside operating hours)';
    else if (court.state === 'maintenance') why = 'is under maintenance';
    else if (court.state === 'occupied') why = 'has a session in progress';
    else if (court.state === 'reserved') why = 'is reserved and waiting for its players';
    else if (court.hold) why = `is already held for ${court.hold.group}`;
    else if (court.freeMinutes < 15) why = 'has a reservation starting too soon';
    throw new U.HttpError(409, `${court.name} ${why}.`);
  }
  const s = await U.getSettings();
  const now = U.nowStr();
  const deadline = U.fromMs(U.toMs(now) + s.rules.queueTimeoutMinutes * 60000);
  await db.q("UPDATE queue_entries SET status = 'called', court_id = ?, called_at = ?, call_deadline = ? WHERE id = ?",
    [court.id, now, deadline, e.id]);
  const ahead = waiting.findIndex((w) => w.id === e.id);
  await U.log(actor, 'Queue call', U.queueCode(e.id),
    `${court.name}, respond by ${U.fmt12(deadline)}${jumped ? `; called ahead of ${ahead} earlier group${ahead === 1 ? '' : 's'} (${U.queueCode(first.id)} first in line)` : ''}`);
}

async function checkInEntry(id, actor) {
  const e = await getEntry(id);
  if (e.status !== 'called') throw new U.HttpError(409, 'This group has not been called yet.');
  await db.q("UPDATE queue_entries SET status = 'checked_in' WHERE id = ?", [e.id]);
  await U.log(actor, 'Queue check-in', U.queueCode(e.id), e.group_name);
}

// Works out the session a checked-in group would get right now: court, length and the full price.
async function planStart(e) {
  if (e.status !== 'checked_in') throw new U.HttpError(409, 'Check the group in before starting the session.');
  const board = await U.getBoard();
  const court = board.find((c) => c.id === e.court_id);
  if (!court || court.state !== 'available' || court.freeMinutes < 15)
    throw new U.HttpError(409, `${court ? court.name : 'The court'} is no longer free for a session.`);
  const s = await U.getSettings();
  const length = Math.min(s.rules.maxSessionMinutes, court.freeMinutes);
  const now = U.nowStr();
  const end = U.fromMs(U.toMs(now) + length * 60000);
  const courtRow = await db.one('SELECT * FROM courts WHERE id = ?', [court.id]);
  const price = U.priceBetween(courtRow, now, end, s.peak);
  return { court, now, end, length, price };
}

async function quoteStart(id) {
  const e = await getEntry(id);
  const p = await planStart(e);
  return { courtName: p.court.name, minutes: p.length, endAt: p.end, price: p.price };
}

// payment: { mode: 'cash' | 'online' | 'pending', methodId, note }. Walk-ins pay the full amount.
async function startEntry(id, actor, payment = {}) {
  const e = await getEntry(id);
  if (e.status !== 'checked_in') throw new U.HttpError(409, 'Check the group in before starting the session.');
  const mode = payment.mode;
  if (!['cash', 'online', 'pending'].includes(mode))
    throw new U.HttpError(400, 'Choose how the group is paying: cash, an online method, or pay later.');
  if (mode === 'online' && !(await db.one('SELECT id FROM payment_methods WHERE id = ?', [Number(payment.methodId)])))
    throw new U.HttpError(400, 'Choose the online payment method used.');
  const { court, now, end, price } = await planStart(e);
  const r = await db.q(
    `INSERT INTO court_sessions (court_id, source, queue_entry_id, label, players, start_at, expected_end_at)
     VALUES (?, 'queue', ?, ?, ?, ?, ?)`, [court.id, e.id, e.group_name, e.group_size, now, end]);
  await db.q("UPDATE queue_entries SET status = 'playing', amount_due = ? WHERE id = ?", [price, e.id]);
  if (mode !== 'pending') await money.recordWalkinPayment(e, price, { channel: mode, methodId: payment.methodId, note: payment.note }, actor);
  await U.log(actor, 'Session start', U.sessionCode(r.insertId), `${court.name} for ${U.queueCode(e.id)}, ${U.peso(price)} ${mode === 'pending' ? 'pending' : 'paid'}`);
}

// Records the rest of what a walk-in group owes (when they chose "pay later").
async function payEntry(id, actor, payment = {}) {
  const e = await getEntry(id);
  const owed = U.round2(Number(e.amount_due) - Number(e.paid_amount));
  if (owed <= 0) throw new U.HttpError(409, 'This group has nothing left to pay.');
  await money.recordWalkinPayment(e, owed, { channel: payment.mode, methodId: payment.methodId, note: payment.note }, actor);
}

async function finishEntry(id, actor) {
  const e = await getEntry(id);
  if (e.status !== 'playing') throw new U.HttpError(409, 'Only playing sessions can be finished.');
  const owed = U.round2(Number(e.amount_due) - Number(e.paid_amount));
  if (owed > 0) throw new U.HttpError(409, `This group still owes ${U.peso(owed)}. Record the payment before finishing.`, { owed });
  const sess = await db.one("SELECT * FROM court_sessions WHERE queue_entry_id = ? AND status = 'playing'", [e.id]);
  if (sess) await db.q("UPDATE court_sessions SET status = 'finished', ended_at = ? WHERE id = ?", [U.nowStr(), sess.id]);
  await db.q("UPDATE queue_entries SET status = 'completed' WHERE id = ?", [e.id]);
  await U.log(actor, 'Session end', sess ? U.sessionCode(sess.id) : U.queueCode(e.id), U.queueCode(e.id));
}

// reason: 'skipped' | 'removed' | 'left'
async function closeEntry(id, reason, actor, note) {
  const e = await getEntry(id);
  if (!['waiting', 'called', 'checked_in'].includes(e.status))
    throw new U.HttpError(409, e.status === 'playing' ? 'This group is playing. Finish the session first.' : 'This queue entry is already closed.');
  await db.q('UPDATE queue_entries SET status = ? WHERE id = ?', [reason, e.id]);
  const label = { skipped: 'Queue skip / no-show', removed: 'Queue remove', left: 'Queue remove' }[reason];
  await U.log(actor, label, U.queueCode(e.id), note || e.group_name);
}

// Called by the scheduler: skip groups that did not respond in time.
async function expireCalls() {
  const late = await db.q("SELECT * FROM queue_entries WHERE status = 'called' AND call_deadline < ?", [U.nowStr()]);
  for (const e of late) await closeEntry(e.id, 'skipped', null, 'No response after deadline');
}

module.exports = { ACTIVE, getWaiting, getEntry, callEntry, checkInEntry, quoteStart, startEntry, payEntry, finishEntry, closeEntry, expireCalls };
