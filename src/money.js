// Payments, receipts, refunds and cancellations.
//
// Rules (all numbers are admin settings):
//  - Players pay online: a down payment (default 50%) or the full price. The slot is held while they pay.
//  - Staff confirm the receipt screenshot; that is what reserves the booking.
//  - Cancelling is always allowed and there is no cancellation fee.
//  - Down payments are never refunded. A full payment is refunded at the refund rate (default 50%),
//    but only when cancelled before the cutoff (default 3 hours before the start).
//  - If the facility causes the cancellation (maintenance, retired court...), everything paid is refunded.
//  - Closing your own account cancels bookings with no refund.
const db = require('./db');
const U = require('./util');
const media = require('./media');
const { HttpError } = U;

const receiptNo = (id) => `RC-${1000 + id}`;
const refundNo = (id) => `RF-${1000 + id}`;
const KIND_LABEL = { down: 'Down payment', full: 'Full payment', balance: 'Balance payment', walkin: 'Walk-in payment' };
const sum = (rows) => U.round2(rows.reduce((a, p) => a + Number(p.amount), 0));
const clip = (v, max) => String(v == null ? '' : v).trim().slice(0, max);

/* ---------- totals ---------- */
// Re-adds the confirmed payments and refunds of a reservation.
async function refreshTotals(run, resId) {
  const [{ paid }] = await run("SELECT COALESCE(SUM(amount), 0) AS paid FROM payments WHERE reservation_id = ? AND status = 'confirmed'", [resId]);
  const [{ refunded }] = await run('SELECT COALESCE(SUM(amount), 0) AS refunded FROM refunds WHERE reservation_id = ?', [resId]);
  const [r] = await run('SELECT total_amount FROM reservations WHERE id = ?', [resId]);
  const status = paid >= Number(r.total_amount) ? 'paid' : paid > 0 ? 'partial' : 'pending';
  await run('UPDATE reservations SET paid_amount = ?, refunded_amount = ?, payment_status = ? WHERE id = ?', [paid, refunded, status, resId]);
}

/* ---------- facility payment methods ---------- */
const mapMethod = (m) => ({ id: m.id, name: m.name, details: m.details, qrUrl: media.urlFor(m.qr_file), enabled: !!m.enabled });
async function listMethods(enabledOnly) {
  const rows = await db.q(`SELECT * FROM payment_methods ${enabledOnly ? 'WHERE enabled = 1' : ''} ORDER BY id`);
  return rows.map(mapMethod);
}

/* ---------- payments ---------- */
// The player sends a screenshot of their payment. The booking waits for staff to confirm it.
async function submitPayment(resRow, user, { methodId, proof, note }) {
  const s = await U.getSettings();
  if (resRow.status !== 'awaiting_payment') {
    if (resRow.status === 'payment_submitted') throw new HttpError(409, 'Your receipt was already sent. Staff are checking it.');
    throw new HttpError(409, 'This booking is not waiting for a payment.');
  }
  if (resRow.hold_until && resRow.hold_until < U.nowStr())
    throw new HttpError(409, 'The hold on this slot ran out. Please book again.');
  const method = await db.one('SELECT * FROM payment_methods WHERE id = ? AND enabled = 1', [Number(methodId)]);
  if (!method) throw new HttpError(400, 'Choose the payment method you paid with.');
  if (!proof) throw new HttpError(400, 'Attach a screenshot of your payment receipt.');
  const m = U.mapReservation(resRow, s);
  const file = media.saveImage(proof, 'proof', user.id);
  const kind = resRow.plan === 'down' ? 'down' : 'full';
  const ins = await db.q(
    `INSERT INTO payments (reservation_id, user_id, kind, amount, channel, method_name, status, proof_file, note, created_at)
     VALUES (?, ?, ?, ?, 'online', ?, 'submitted', ?, ?, ?)`,
    [resRow.id, user.id, kind, m.dueNow, method.name, file, clip(note, 200) || null, U.nowStr()]);
  await db.q("UPDATE reservations SET status = 'payment_submitted', hold_until = NULL WHERE id = ?", [resRow.id]);
  await U.log(user, 'Payment submit', U.resCode(resRow.id), `${KIND_LABEL[kind]} ${U.peso(m.dueNow)} via ${method.name}`);
  return ins.insertId;
}

// Staff confirm a screenshot. This is the moment the booking becomes reserved.
async function confirmPayment(paymentId, actor) {
  const out = await db.tx(async (run) => {
    const [p] = await run('SELECT * FROM payments WHERE id = ? FOR UPDATE', [paymentId]);
    if (!p) throw new HttpError(404, 'Payment not found.');
    if (p.status !== 'submitted') throw new HttpError(409, 'This payment was already handled.');
    const [r] = await run('SELECT * FROM reservations WHERE id = ? FOR UPDATE', [p.reservation_id]);
    if (r.status !== 'payment_submitted') throw new HttpError(409, 'This booking is no longer waiting for payment.');
    if (r.end_at <= U.nowStr())
      throw new HttpError(409, 'The booking time has already passed. Reject this payment with a reason, then refund it by hand if the money arrived.');
    await run("UPDATE payments SET status = 'confirmed', confirmed_by = ?, confirmed_at = ? WHERE id = ?", [actor.id, U.nowStr(), p.id]);
    await run("UPDATE reservations SET status = 'confirmed', hold_until = NULL WHERE id = ?", [r.id]);
    await refreshTotals(run, r.id);
    return { p, r };
  });
  const { p, r } = out;
  await U.notify(p.user_id, 'payment_confirmed', 'Payment confirmed',
    `${U.resCode(r.id)}: your ${KIND_LABEL[p.kind].toLowerCase()} of ${U.peso(p.amount)} was received. Your court is reserved.`, `receipt:${p.id}`);
  await U.log(actor, 'Payment confirm', U.resCode(r.id), `${KIND_LABEL[p.kind]} ${U.peso(p.amount)} (${receiptNo(p.id)})`);
  // An extension that is paid after the first session already ended starts right away.
  if (r.parent_id) await require('./extend').startContinuationIfDue(r.id);
  return p.id;
}

async function rejectPayment(paymentId, reason, actor) {
  reason = clip(reason, 200);
  if (!reason) throw new HttpError(400, 'Enter a reason so the player knows what to fix.');
  const s = await U.getSettings();
  const out = await db.tx(async (run) => {
    const [p] = await run('SELECT * FROM payments WHERE id = ? FOR UPDATE', [paymentId]);
    if (!p) throw new HttpError(404, 'Payment not found.');
    if (p.status !== 'submitted') throw new HttpError(409, 'This payment was already handled.');
    const [r] = await run('SELECT * FROM reservations WHERE id = ? FOR UPDATE', [p.reservation_id]);
    await run("UPDATE payments SET status = 'rejected', reject_reason = ?, confirmed_by = ?, confirmed_at = ? WHERE id = ?",
      [reason, actor.id, U.nowStr(), p.id]);
    // Back to a held slot so the player can upload a better receipt.
    if (r.status === 'payment_submitted') {
      const hold = U.fromMs(Math.min(U.nowMs() + s.rules.holdMinutes * 60000, U.toMs(r.start_at)));
      await run("UPDATE reservations SET status = 'awaiting_payment', hold_until = ? WHERE id = ?", [hold, r.id]);
    }
    return { p, r };
  });
  await U.notify(out.p.user_id, 'payment_rejected', 'Payment not accepted',
    `${U.resCode(out.r.id)}: ${reason}. Please send a new receipt before the hold ends.`, `booking:${out.r.id}`);
  await U.log(actor, 'Payment reject', U.resCode(out.r.id), reason);
}

// Staff record money received at the desk (cash or an online method), e.g. a balance or a staff-made booking.
async function recordOnsitePayment(resRow, { channel, methodId, note }, actor) {
  if (['cancelled', 'expired', 'no_show'].includes(resRow.status)) throw new HttpError(409, 'This booking is closed, so no payment can be recorded.');
  if (['awaiting_payment', 'payment_submitted'].includes(resRow.status))
    throw new HttpError(409, 'Wait for the online payment to be confirmed or rejected first.');
  const balance = U.round2(Number(resRow.total_amount) - Number(resRow.paid_amount));
  if (balance <= 0) throw new HttpError(409, 'This booking is already fully paid.');
  let methodName = null;
  if (channel === 'online') {
    const m = await db.one('SELECT * FROM payment_methods WHERE id = ?', [Number(methodId)]);
    if (!m) throw new HttpError(400, 'Choose the payment method used.');
    methodName = m.name;
  } else if (channel !== 'cash') throw new HttpError(400, 'Choose cash or an online method.');
  const kind = Number(resRow.paid_amount) > 0 ? 'balance' : 'full';
  const id = await db.tx(async (run) => {
    const ins = await run(
      `INSERT INTO payments (reservation_id, user_id, kind, amount, channel, method_name, status, note, confirmed_by, confirmed_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 'confirmed', ?, ?, ?, ?)`,
      [resRow.id, resRow.user_id, kind, balance, channel, methodName, clip(note, 200) || null, actor.id, U.nowStr(), U.nowStr()]);
    await refreshTotals(run, resRow.id);
    return ins.insertId;
  });
  await U.notify(resRow.user_id, 'payment_confirmed', 'Payment received',
    `${U.resCode(resRow.id)}: we received ${U.peso(balance)} (${channel === 'cash' ? 'cash' : methodName}) at the facility.`, `receipt:${id}`);
  await U.log(actor, 'Payment record', U.resCode(resRow.id), `${KIND_LABEL[kind]} ${U.peso(balance)} ${channel === 'cash' ? 'cash' : methodName}`);
  return id;
}

// Staff undo a mistaken onsite payment (not an online one a player sent).
async function reversePayment(paymentId, actor) {
  const p = await db.one('SELECT * FROM payments WHERE id = ?', [paymentId]);
  if (!p || p.status !== 'confirmed') throw new HttpError(404, 'Payment not found.');
  if (p.channel === 'online' && p.proof_file) throw new HttpError(409, 'Online receipts cannot be undone. Use a refund instead.');
  await db.tx(async (run) => {
    await run('DELETE FROM payments WHERE id = ?', [p.id]);
    if (p.reservation_id) await refreshTotals(run, p.reservation_id);
    if (p.queue_entry_id) await run('UPDATE queue_entries SET paid_amount = GREATEST(0, paid_amount - ?) WHERE id = ?', [p.amount, p.queue_entry_id]);
  });
  await U.log(actor, 'Payment undo', p.reservation_id ? U.resCode(p.reservation_id) : U.queueCode(p.queue_entry_id), `${KIND_LABEL[p.kind]} ${U.peso(p.amount)} removed`);
}

// Walk-in groups pay the full amount for their session at the desk.
async function recordWalkinPayment(entry, amount, { channel, methodId, note }, actor) {
  let methodName = null;
  if (channel === 'online') {
    const m = await db.one('SELECT * FROM payment_methods WHERE id = ?', [Number(methodId)]);
    if (!m) throw new HttpError(400, 'Choose the payment method used.');
    methodName = m.name;
  } else if (channel !== 'cash') throw new HttpError(400, 'Choose cash or an online method.');
  const ins = await db.q(
    `INSERT INTO payments (queue_entry_id, kind, amount, channel, method_name, status, note, confirmed_by, confirmed_at, created_at)
     VALUES (?, 'walkin', ?, ?, ?, 'confirmed', ?, ?, ?, ?)`,
    [entry.id, amount, channel, methodName, clip(note, 200) || null, actor.id, U.nowStr(), U.nowStr()]);
  await db.q('UPDATE queue_entries SET paid_amount = paid_amount + ? WHERE id = ?', [amount, entry.id]);
  await U.log(actor, 'Payment record', U.queueCode(entry.id), `Walk-in ${U.peso(amount)} ${channel === 'cash' ? 'cash' : methodName}`);
  return ins.insertId;
}

/* ---------- refunds ---------- */
// What would a cancellation pay back? Pure calculation; nothing is changed.
// cause: 'player' (the customer cancels), 'staff' (the facility cancels), 'deactivate' (account closed)
function quoteRefund(resRow, payments, cause, s) {
  const confirmed = payments.filter((p) => p.status === 'confirmed');
  const paidAll = sum(confirmed);
  const paidFull = sum(confirmed.filter((p) => p.kind === 'full'));
  const out = (amount, explain, extra = {}) => ({ amount: U.round2(amount), paid: paidAll, explain, ...extra });
  if (cause === 'staff') {
    return paidAll > 0
      ? out(paidAll, `The facility is cancelling, so everything paid (${U.peso(paidAll)}) is refunded.`)
      : out(0, 'Nothing was paid, so there is nothing to refund.');
  }
  if (cause === 'deactivate')
    return paidAll > 0 ? out(0, 'Closing your account gives no refund.') : out(0, 'Nothing was paid, so there is nothing to refund.');
  if (paidAll === 0) return out(0, 'Nothing was paid, so there is nothing to refund.');
  if (paidFull === 0) return out(0, 'Down payments are not refundable.');
  const cutoffAt = U.fromMs(U.toMs(resRow.start_at) - s.rules.refundCutoffHours * 36e5);
  if (U.nowStr() > cutoffAt)
    return out(0, `Refunds close ${s.rules.refundCutoffHours} hour${s.rules.refundCutoffHours === 1 ? '' : 's'} before the start time.`, { pastCutoff: true });
  const pct = s.rules.refundPercent;
  return out(U.round2((paidFull * pct) / 100), `${pct}% of your ${U.peso(paidFull)} full payment is refunded.`, { percent: pct });
}

async function paymentsOf(resId) {
  return db.q('SELECT * FROM payments WHERE reservation_id = ? ORDER BY id', [resId]);
}

// Cancels a booking, releases the slot and creates a refund when one is owed.
async function cancelReservation(r, { actor, cause = 'player', note } = {}) {
  const s = await U.getSettings();
  if (!['awaiting_payment', 'payment_submitted', 'confirmed'].includes(r.status))
    throw new HttpError(409, 'This booking can no longer be cancelled.');
  const pays = await paymentsOf(r.id);
  const quote = quoteRefund(r, pays, cause, s);
  const clean = clip(note, 200) || null;
  const refundId = await db.tx(async (run) => {
    await run("UPDATE reservations SET status = 'cancelled', cancelled_at = ?, cancel_note = ?, cancel_cause = ?, hold_until = NULL WHERE id = ?",
      [U.nowStr(), clean, cause, r.id]);
    // Money that was sent but never confirmed is not accepted.
    await run("UPDATE payments SET status = 'rejected', reject_reason = 'Booking was cancelled' WHERE reservation_id = ? AND status = 'submitted'", [r.id]);
    let id = null;
    if (quote.amount > 0) {
      const ins = await run(
        'INSERT INTO refunds (reservation_id, user_id, amount, cause, reason, created_at) VALUES (?, ?, ?, ?, ?, ?)',
        [r.id, r.user_id, quote.amount, cause, clip(quote.explain, 200), U.nowStr()]);
      id = ins.insertId;
    }
    await refreshTotals(run, r.id);
    return id;
  });
  if (r.user_id) {
    let tail = '';
    if (quote.amount > 0) tail = ` A refund of ${U.peso(quote.amount)} is on its way to your payment method.`;
    else if (quote.paid > 0) tail = ` ${quote.explain}`;
    await U.notify(r.user_id, 'booking_cancelled', 'Booking cancelled',
      `${U.resCode(r.id)} on ${r.start_at.slice(0, 10)} at ${U.fmt12(r.start_at)} was cancelled.${clean && cause !== 'player' ? ' ' + clean : ''}${tail}`.slice(0, 300),
      `booking:${r.id}`);
  }
  await U.log(actor, 'Booking cancel', U.resCode(r.id),
    `${cause === 'staff' ? 'By facility' : cause === 'deactivate' ? 'Account closed' : 'By customer'}${clean ? ': ' + clean : ''}; refund ${U.peso(quote.amount)}`);
  return { refundId, quote };
}

// Staff press "Mark refund sent". The player's saved method (or one given at the desk) is recorded with the receipt.
async function markRefundSent(refundId, { methodId, methodName, details, proof }, actor) {
  const rf = await db.one('SELECT * FROM refunds WHERE id = ?', [refundId]);
  if (!rf) throw new HttpError(404, 'Refund not found.');
  if (rf.status === 'sent') throw new HttpError(409, 'This refund was already marked as sent.');
  let name = clip(methodName, 60), info = clip(details, 300);
  if (Number(methodId)) {
    const m = await db.one('SELECT * FROM user_payment_methods WHERE id = ? AND user_id = ?', [Number(methodId), rf.user_id || 0]);
    if (!m) throw new HttpError(400, 'That saved payment method was not found.');
    name = m.name; info = m.details;
  }
  if (!name) throw new HttpError(400, 'Choose or enter where the refund was sent (for example GCash, or Cash at the desk).');
  const file = proof ? media.saveImage(proof, 'rproof', rf.user_id || 0) : null;
  await db.tx(async (run) => {
    await run("UPDATE refunds SET status = 'sent', method_name = ?, method_details = ?, proof_file = ?, sent_by = ?, sent_at = ? WHERE id = ?",
      [name, info || null, file, actor.id, U.nowStr(), rf.id]);
  });
  const r = await db.one('SELECT id FROM reservations WHERE id = ?', [rf.reservation_id]);
  await U.notify(rf.user_id, 'refund_sent', 'Refund sent',
    `${U.resCode(r.id)}: your refund of ${U.peso(rf.amount)} was sent to ${name}.`, `refund:${rf.id}`);
  await U.log(actor, 'Refund sent', U.resCode(r.id), `${U.peso(rf.amount)} to ${name} (${refundNo(rf.id)})`);
}

/* ---------- unpaid holds ---------- */
// Frees slots whose payment window ran out.
async function expireHolds() {
  const late = await db.q("SELECT * FROM reservations WHERE status = 'awaiting_payment' AND hold_until IS NOT NULL AND hold_until < ?", [U.nowStr()]);
  for (const r of late) {
    const done = await db.q(
      "UPDATE reservations SET status = 'expired', cancelled_at = ?, cancel_cause = 'expired', cancel_note = 'Payment was not received in time.', hold_until = NULL WHERE id = ? AND status = 'awaiting_payment'",
      [U.nowStr(), r.id]);
    if (!done.affectedRows) continue;
    await U.notify(r.user_id, 'booking_expired', 'Slot released',
      `${U.resCode(r.id)}: we did not receive a payment in time, so the slot was released. You can book again anytime.`, `booking:${r.id}`);
    await U.log(null, 'Booking expire', U.resCode(r.id), 'Auto: unpaid hold ran out');
  }
}

/* ---------- receipts ---------- */
const fullName = (u) => (u ? `${u.first_name} ${u.last_name}` : null);

async function paymentReceipt(id) {
  const p = await db.one('SELECT * FROM payments WHERE id = ?', [id]);
  if (!p || p.status !== 'confirmed') return null;
  const s = await U.getSettings();
  const staff = p.confirmed_by ? await db.one('SELECT first_name, last_name FROM users WHERE id = ?', [p.confirmed_by]) : null;
  const lines = [];
  let customer = 'Walk-in guest', userId = null, summary = null;
  if (p.reservation_id) {
    const r = await db.one(`${U.RES_SELECT} WHERE r.id = ?`, [p.reservation_id]);
    customer = r.customer_name; userId = r.user_id;
    lines.push({ label: 'Booking', value: U.resCode(r.id) }, { label: 'Court', value: r.court_name },
      { label: 'Date', value: r.start_at.slice(0, 10) }, { label: 'Time', value: `${U.fmt12(r.start_at)} to ${U.fmt12(r.end_at)}` });
    summary = { total: Number(r.total_amount), paid: Number(r.paid_amount), balance: Math.max(0, U.round2(Number(r.total_amount) - Number(r.paid_amount))) };
  } else {
    const e = await db.one('SELECT q.*, c.name AS court_name FROM queue_entries q LEFT JOIN courts c ON c.id = q.court_id WHERE q.id = ?', [p.queue_entry_id]);
    customer = e.group_name;
    lines.push({ label: 'Walk-in', value: U.queueCode(e.id) });
    if (e.court_name) lines.push({ label: 'Court', value: e.court_name });
    lines.push({ label: 'Players', value: String(e.group_size) });
  }
  return {
    kind: 'payment', number: receiptNo(p.id), title: `${KIND_LABEL[p.kind]} Receipt`, facility: s.facility,
    customer, lines, amount: Number(p.amount), method: p.channel === 'cash' ? 'Cash' : p.method_name,
    date: p.confirmed_at, handledBy: fullName(staff), summary, userId,
  };
}

async function refundReceipt(id) {
  const rf = await db.one('SELECT * FROM refunds WHERE id = ?', [id]);
  if (!rf || rf.status !== 'sent') return null;
  const s = await U.getSettings();
  const r = await db.one(`${U.RES_SELECT} WHERE r.id = ?`, [rf.reservation_id]);
  const staff = rf.sent_by ? await db.one('SELECT first_name, last_name FROM users WHERE id = ?', [rf.sent_by]) : null;
  return {
    kind: 'refund', number: refundNo(rf.id), title: 'Refund Receipt', facility: s.facility,
    customer: r.customer_name, userId: rf.user_id,
    lines: [
      { label: 'Booking', value: U.resCode(r.id) }, { label: 'Court', value: r.court_name },
      { label: 'Date', value: r.start_at.slice(0, 10) }, { label: 'Time', value: `${U.fmt12(r.start_at)} to ${U.fmt12(r.end_at)}` },
      ...(rf.reason ? [{ label: 'Reason', value: rf.reason }] : []),
    ],
    amount: Number(rf.amount), method: rf.method_name + (rf.method_details ? ` (${rf.method_details})` : ''),
    date: rf.sent_at, handledBy: fullName(staff), summary: null,
  };
}

/* ---------- loading money data next to reservations ---------- */
const mapPayment = (p) => ({
  id: p.id, kind: p.kind, kindLabel: KIND_LABEL[p.kind], amount: Number(p.amount), channel: p.channel,
  method: p.channel === 'cash' ? 'Cash' : p.method_name, status: p.status,
  receiptNo: p.status === 'confirmed' ? receiptNo(p.id) : null,
  createdAt: p.created_at, confirmedAt: p.confirmed_at, rejectReason: p.reject_reason, note: p.note,
  proofUrl: media.urlFor(p.proof_file),
});
const mapRefund = (f) => ({
  id: f.id, number: f.status === 'sent' ? refundNo(f.id) : null, amount: Number(f.amount), status: f.status, cause: f.cause,
  reason: f.reason, method: f.method_name, details: f.method_details, sentAt: f.sent_at, createdAt: f.created_at,
  proofUrl: media.urlFor(f.proof_file),
});
const mapIssue = (i) => ({
  id: i.id, message: i.message, status: i.status, adminNote: i.admin_note, createdAt: i.created_at,
  resolvedAt: i.resolved_at, proofUrl: media.urlFor(i.proof_file),
});

// Turns reservation rows into API objects that include their payments, refunds and problem reports.
async function hydrate(rows, s) {
  const items = rows.map((r) => U.mapReservation(r, s));
  if (!items.length) return items;
  const ids = items.map((i) => i.id);
  const pays = await db.q('SELECT * FROM payments WHERE reservation_id IN (?) ORDER BY id', [ids]);
  const refs = await db.q('SELECT * FROM refunds WHERE reservation_id IN (?) ORDER BY id', [ids]);
  const iss = await db.q('SELECT * FROM payment_issues WHERE reservation_id IN (?) ORDER BY id', [ids]);
  items.forEach((it) => {
    it.payments = pays.filter((p) => p.reservation_id === it.id).map(mapPayment);
    it.refunds = refs.filter((f) => f.reservation_id === it.id).map(mapRefund);
    it.issues = iss.filter((x) => x.reservation_id === it.id).map(mapIssue);
    it.underReview = it.issues.some((x) => x.status === 'under_review');
    const pending = it.payments.find((p) => p.status === 'submitted');
    it.pendingPaymentId = pending ? pending.id : null;
    it.rejectedNote = it.status === 'awaiting_payment'
      ? ([...it.payments].reverse().find((p) => p.status === 'rejected') || {}).rejectReason || null : null;
  });
  return items;
}

module.exports = {
  receiptNo, refundNo, KIND_LABEL, refreshTotals, listMethods, mapMethod, submitPayment, confirmPayment, rejectPayment,
  recordOnsitePayment, reversePayment, recordWalkinPayment, quoteRefund, paymentsOf, cancelReservation, markRefundSent,
  expireHolds, paymentReceipt, refundReceipt, mapPayment, mapRefund, mapIssue, hydrate,
};
