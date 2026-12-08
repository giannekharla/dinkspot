// Player (client) API: dashboard, availability, bookings and payments, receipts, saved refund methods,
// account closing, notifications.
const express = require('express');
const db = require('./db');
const U = require('./util');
const media = require('./media');
const money = require('./money');
const extend = require('./extend');
const accounts = require('./accounts');
const { requireRole } = require('./auth');

const router = express.Router();
router.use(requireRole('player'));
const { wrap, HttpError } = U;
const fullName = (u) => `${u.first_name} ${u.last_name}`;
const clip = (v, max) => String(v == null ? '' : v).trim().slice(0, max);

// Old queue notifications from V1 are never shown: players no longer join the queue online.
const HIDDEN_TYPES = "'queue_position','queue_called','queue_skipped','queue_removed','session_start','session_end'";

async function myReservation(req, id) {
  const row = await db.one(`${U.RES_SELECT} WHERE r.id = ? AND r.user_id = ?`, [Number(id), req.user.id]);
  if (!row) throw new HttpError(404, 'Reservation not found.');
  return row;
}
async function hydrateOne(row) {
  const s = await U.getSettings();
  return (await money.hydrate([row], s))[0];
}

/* ---------------- dashboard ---------------- */
router.get('/dashboard', wrap(async (req, res) => {
  await money.expireHolds();
  const s = await U.getSettings();
  const board = (await U.getBoard()).filter((c) => c.status === 'active');
  const hrs = U.hoursFor(s, U.todayStr());
  const avail = board.filter((c) => c.state === 'available');
  const inUse = board.filter((c) => c.state === 'occupied' || c.state === 'reserved');
  const ends = inUse.map((c) => (c.session ? c.session.expectedEnd : c.reservedNow.endAt)).sort();
  const rows = await db.q(
    `${U.RES_SELECT} WHERE r.user_id = ? AND r.status IN ('awaiting_payment','payment_submitted','confirmed','checked_in') AND r.end_at > ?
     ORDER BY r.start_at LIMIT 5`, [req.user.id, U.nowStr()]);
  const open = await money.hydrate(rows, s);
  res.json({
    firstName: req.user.first_name,
    total: board.length, available: avail.length, availableNames: avail.map((c) => c.name),
    occupied: inUse.length, nextEnd: ends[0] || null,
    hours: hrs.closed ? null : { open: hrs.open, close: hrs.close, lastStartHour: hrs.end - 1 },
    nextBooking: open.find((b) => b.status === 'confirmed' || b.status === 'checked_in') || null,
    needsPayment: open.filter((b) => b.status === 'awaiting_payment'),
    underReview: open.filter((b) => b.status === 'payment_submitted').length,
  });
}));

/* ---------------- court availability grid ---------------- */
router.get('/courts/availability', wrap(async (req, res) => {
  await money.expireHolds();
  const s = await U.getSettings();
  const today = U.todayStr();
  const date = String(req.query.date || today);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new HttpError(400, 'Choose a valid date.');
  const hrs = U.hoursFor(s, date);
  const maxDate = U.addDays(today, s.rules.horizonDays);
  const base = { date, today, maxDate, maxBookingHours: s.rules.maxBookingHours };
  if (hrs.closed) return res.json({ ...base, closed: true, hours: [], courts: [] });

  const dayStart = `${date} 00:00:00`, dayEnd = `${U.addDays(date, 1)} 00:00:00`;
  const courts = await db.q("SELECT * FROM courts WHERE status = 'active' ORDER BY id");
  const resv = await db.q(
    `SELECT court_id, start_at, end_at FROM reservations WHERE status IN (${U.HOLDING_SQL})
     AND start_at < ? AND end_at > ?`, [dayEnd, dayStart]);
  const maint = await db.q('SELECT court_id, start_at, end_at FROM maintenance_blocks WHERE start_at < ? AND end_at > ?', [dayEnd, dayStart]);
  const sess = await db.q("SELECT court_id, start_at, expected_end_at FROM court_sessions WHERE status = 'playing'");
  const now = U.nowStr(), nowM = U.toMs(now);
  const hours = [];
  for (let h = hrs.first; h < hrs.end; h++) hours.push(h);
  const overlap = (a1, a2, b1, b2) => a1 < b2 && a2 > b1;

  const out = courts.map((c) => ({
    id: c.id, name: c.name, capacity: c.capacity, notes: c.notes || '',
    slots: hours.map((h) => {
      const st = U.slotStart(date, h), en = U.fromMs(U.toMs(st) + 36e5);
      const price = U.slotPrice(c, h, s.peak);
      let state = 'available';
      if (en <= now) state = 'past';
      else if (maint.some((m) => m.court_id === c.id && overlap(st, en, m.start_at, m.end_at))) state = 'maintenance';
      else if (resv.some((r) => r.court_id === c.id && overlap(st, en, r.start_at, r.end_at))) state = 'reserved';
      else if (sess.some((x) => x.court_id === c.id && overlap(st, en, x.start_at, x.expected_end_at))) state = 'occupied';
      else if (date > maxDate) state = 'locked';
      else if (U.toMs(st) < nowM + s.rules.minLeadMinutes * 60000) state = 'past';
      return { hour: h, state, price };
    }),
  }));
  res.json({ ...base, closed: false, open: hrs.open, close: hrs.close, hours, courts: out });
}));

/* ---------------- payment methods the facility accepts ---------------- */
router.get('/payment-methods', wrap(async (req, res) => {
  res.json({ methods: await money.listMethods(true) });
}));

/* ---------------- reservations ---------------- */
router.post('/reservations', wrap(async (req, res) => {
  await money.expireHolds();
  const b = req.body || {};
  const methods = await db.one('SELECT COUNT(*) AS n FROM payment_methods WHERE enabled = 1');
  if (!methods.n) throw new HttpError(409, 'Online booking is not available yet because the facility has not set up a payment method. Please ask the front desk.');
  const r = await U.createReservation({
    userId: req.user.id, customerName: fullName(req.user), courtId: Number(b.courtId), date: String(b.date),
    hour: Number(b.hour), duration: Number(b.duration) || 1, players: Number(b.players), plan: b.plan,
    actor: req.user, staff: false,
  });
  const row = await db.one(`${U.RES_SELECT} WHERE r.id = ?`, [r.id]);
  await U.log(req.user, 'Booking create', U.resCode(r.id),
    `${row.court_name}, ${U.fmt12(r.startAt)}-${U.fmt12(r.endAt)}, ${U.peso(r.total)} (${r.plan === 'down' ? 'down payment' : 'full payment'}), waiting for payment`);
  res.json({ reservation: await hydrateOne(row) });
}));

router.get('/reservations/mine', wrap(async (req, res) => {
  await money.expireHolds();
  const s = await U.getSettings();
  const rows = await db.q(`${U.RES_SELECT} WHERE r.user_id = ? ORDER BY r.start_at DESC LIMIT 200`, [req.user.id]);
  const items = await money.hydrate(rows, s);
  const groups = {
    upcoming: items.filter((x) => x.isUpcoming).sort((a, b) => a.startAt.localeCompare(b.startAt)),
    completed: items.filter((x) => ['completed', 'no_show'].includes(x.status)),
    cancelled: items.filter((x) => ['cancelled', 'expired'].includes(x.status)),
  };
  res.json({ counts: { upcoming: groups.upcoming.length, completed: groups.completed.length, cancelled: groups.cancelled.length }, groups });
}));

router.get('/reservations/:id', wrap(async (req, res) => {
  await money.expireHolds();
  res.json({ reservation: await hydrateOne(await myReservation(req, req.params.id)), now: U.nowStr() });
}));

// The player sends a screenshot of their payment; staff then confirm it.
router.post('/reservations/:id/payment', wrap(async (req, res) => {
  const row = await myReservation(req, req.params.id);
  const b = req.body || {};
  await money.submitPayment(row, req.user, { methodId: b.methodId, proof: b.proof, note: b.note });
  res.json({ reservation: await hydrateOne(await myReservation(req, req.params.id)) });
}));

// What cancelling would do to the money, shown before the player confirms.
router.get('/reservations/:id/cancel-preview', wrap(async (req, res) => {
  const row = await myReservation(req, req.params.id);
  const s = await U.getSettings();
  const quote = money.quoteRefund(row, await money.paymentsOf(row.id), 'player', s);
  const saved = await db.one('SELECT COUNT(*) AS n FROM user_payment_methods WHERE user_id = ?', [req.user.id]);
  res.json({ quote, hasSavedMethod: saved.n > 0, status: row.status });
}));

router.post('/reservations/:id/cancel', wrap(async (req, res) => {
  const row = await myReservation(req, req.params.id);
  if (row.status === 'payment_submitted')
    throw new HttpError(409, 'Staff are checking your payment. You can cancel once it is confirmed or rejected.');
  if (!['awaiting_payment', 'confirmed'].includes(row.status)) throw new HttpError(409, 'This booking can no longer be cancelled.');
  const out = await money.cancelReservation(row, { actor: req.user, cause: 'player' });
  res.json({ ok: true, refund: out.quote.amount, message: out.quote.amount > 0 ? `Cancelled. A refund of ${U.peso(out.quote.amount)} is on its way.` : `Cancelled. ${out.quote.explain}` });
}));

/* ---------------- extra time ---------------- */
router.get('/reservations/:id/extension', wrap(async (req, res) => {
  const row = await myReservation(req, req.params.id);
  res.json({ extension: await extend.extensionInfo(row, await U.getSettings()) });
}));

router.post('/reservations/:id/extend', wrap(async (req, res) => {
  const row = await myReservation(req, req.params.id);
  const made = await extend.requestExtension(row, req.user, req.body && req.body.plan);
  const fresh = await db.one(`${U.RES_SELECT} WHERE r.id = ?`, [made.id]);
  res.json({ reservation: await hydrateOne(fresh) });
}));

/* ---------------- transaction problems ---------------- */
router.post('/reservations/:id/problem', wrap(async (req, res) => {
  const row = await myReservation(req, req.params.id);
  const b = req.body || {};
  const message = clip(b.message, 500);
  if (message.length < 5) throw new HttpError(400, 'Tell us what went wrong (at least a few words).');
  const open = await db.one("SELECT id FROM payment_issues WHERE reservation_id = ? AND status = 'under_review'", [row.id]);
  if (open) throw new HttpError(409, 'You already have a report under review for this booking.');
  const file = b.proof ? media.saveImage(b.proof, 'issue', req.user.id) : null;
  await db.q('INSERT INTO payment_issues (user_id, reservation_id, message, proof_file, created_at) VALUES (?, ?, ?, ?, ?)',
    [req.user.id, row.id, message, file, U.nowStr()]);
  await U.log(req.user, 'Payment problem', U.resCode(row.id), message.slice(0, 120));
  res.json({ reservation: await hydrateOne(await myReservation(req, row.id)) });
}));

/* ---------------- receipts ---------------- */
router.get('/receipts/payment/:id', wrap(async (req, res) => {
  const rc = await money.paymentReceipt(Number(req.params.id));
  if (!rc || rc.userId !== req.user.id) throw new HttpError(404, 'Receipt not found.');
  res.json({ receipt: rc });
}));
router.get('/receipts/refund/:id', wrap(async (req, res) => {
  const rc = await money.refundReceipt(Number(req.params.id));
  if (!rc || rc.userId !== req.user.id) throw new HttpError(404, 'Receipt not found. Refund receipts appear once staff send the refund.');
  res.json({ receipt: rc });
}));

/* ---------------- saved payment methods (where refunds are sent) ---------------- */
const mapSaved = (m) => ({ id: m.id, name: m.name, details: m.details, qrUrl: media.urlFor(m.qr_file) });

router.get('/my-methods', wrap(async (req, res) => {
  const rows = await db.q('SELECT * FROM user_payment_methods WHERE user_id = ? ORDER BY id', [req.user.id]);
  res.json({ methods: rows.map(mapSaved) });
}));

function methodFields(b) {
  const name = clip(b.name, 60), details = clip(b.details, 300);
  if (name.length < 2) throw new HttpError(400, 'Enter the name of the payment method (for example GCash).');
  return { name, details };
}

router.post('/my-methods', wrap(async (req, res) => {
  const f = methodFields(req.body || {});
  const [{ n }] = await db.q('SELECT COUNT(*) AS n FROM user_payment_methods WHERE user_id = ?', [req.user.id]);
  if (n >= 5) throw new HttpError(409, 'You can save up to 5 payment methods. Remove one first.');
  if (!f.details && !(req.body || {}).qr) throw new HttpError(400, 'Add your account details or a QR code so we can send your refund.');
  const file = req.body.qr ? media.saveImage(req.body.qr, 'uqr', req.user.id) : null;
  await db.q('INSERT INTO user_payment_methods (user_id, name, details, qr_file, created_at) VALUES (?, ?, ?, ?, ?)',
    [req.user.id, f.name, f.details, file, U.nowStr()]);
  const rows = await db.q('SELECT * FROM user_payment_methods WHERE user_id = ? ORDER BY id', [req.user.id]);
  res.json({ methods: rows.map(mapSaved) });
}));

router.put('/my-methods/:id', wrap(async (req, res) => {
  const m = await db.one('SELECT * FROM user_payment_methods WHERE id = ? AND user_id = ?', [Number(req.params.id), req.user.id]);
  if (!m) throw new HttpError(404, 'Payment method not found.');
  const b = req.body || {};
  const f = methodFields(b);
  let file = m.qr_file;
  if (b.qr) { file = media.saveImage(b.qr, 'uqr', req.user.id); media.removeFile(m.qr_file); }
  else if (b.removeQr) { media.removeFile(m.qr_file); file = null; }
  if (!f.details && !file) throw new HttpError(400, 'Add your account details or a QR code so we can send your refund.');
  await db.q('UPDATE user_payment_methods SET name = ?, details = ?, qr_file = ? WHERE id = ?', [f.name, f.details, file, m.id]);
  const rows = await db.q('SELECT * FROM user_payment_methods WHERE user_id = ? ORDER BY id', [req.user.id]);
  res.json({ methods: rows.map(mapSaved) });
}));

router.delete('/my-methods/:id', wrap(async (req, res) => {
  const m = await db.one('SELECT * FROM user_payment_methods WHERE id = ? AND user_id = ?', [Number(req.params.id), req.user.id]);
  if (!m) throw new HttpError(404, 'Payment method not found.');
  media.removeFile(m.qr_file);
  await db.q('DELETE FROM user_payment_methods WHERE id = ?', [m.id]);
  const rows = await db.q('SELECT * FROM user_payment_methods WHERE user_id = ? ORDER BY id', [req.user.id]);
  res.json({ methods: rows.map(mapSaved) });
}));

/* ---------------- closing your own account ---------------- */
router.get('/account/deactivate-preview', wrap(async (req, res) => {
  const s = await U.getSettings();
  const rows = await accounts.openBookings(req.user.id);
  const items = await money.hydrate(rows, s);
  res.json({
    bookings: items.map((b) => ({ id: b.id, code: b.code, courtName: b.courtName, startAt: b.startAt, status: b.status, paid: b.paid })),
    paidTotal: U.round2(items.reduce((a, b) => a + b.paid, 0)),
    cooldownDays: accounts.COOLDOWN_DAYS,
    onCourt: items.some((b) => b.status === 'checked_in'),
  });
}));

router.post('/account/deactivate', wrap(async (req, res) => {
  const n = await accounts.closeAccount(req.user, { kind: 'self', actor: req.user });
  await U.log(req.user, 'Account deactivation', U.userCode(req.user.id), `By the player; ${n} booking(s) cancelled, no refunds`);
  req.session.destroy(() => res.json({ ok: true, cancelled: n }));
}));

// Deleting your own account: same as deactivating (no refunds), but the player types their username to confirm,
// and they can restore it themselves for 30 days.
router.post('/account/delete', wrap(async (req, res) => {
  const typed = String((req.body || {}).username || '').trim().toLowerCase();
  if (!typed || typed !== String(req.user.username).toLowerCase())
    throw new HttpError(400, 'Type your username exactly to confirm.');
  const n = await accounts.closeAccount(req.user, { kind: 'selfdel', actor: req.user });
  await U.log(req.user, 'Account deletion', U.userCode(req.user.id), `By the player; ${n} booking(s) cancelled, no refunds`);
  req.session.destroy(() => res.json({ ok: true, cancelled: n, restoreDays: accounts.RESTORE_DAYS }));
}));

/* ---------------- notifications ---------------- */
router.get('/notifications', wrap(async (req, res) => {
  const filter = req.query.filter === 'unread' ? 'unread' : 'all';
  const visible = `user_id = ? AND type NOT IN (${HIDDEN_TYPES})`;
  const rows = await db.q(
    `SELECT * FROM notifications WHERE ${visible} ${filter === 'unread' ? 'AND is_read = 0' : ''} ORDER BY id DESC LIMIT 100`, [req.user.id]);
  const [{ unread }] = await db.q(`SELECT COUNT(*) AS unread FROM notifications WHERE ${visible} AND is_read = 0`, [req.user.id]);
  const [{ total }] = await db.q(`SELECT COUNT(*) AS total FROM notifications WHERE ${visible}`, [req.user.id]);
  res.json({
    counts: { all: total, unread },
    items: rows.map((n) => ({ id: n.id, type: n.type, title: n.title, body: n.body, target: n.ref, isRead: !!n.is_read, createdAt: n.created_at })),
  });
}));

router.get('/notifications/summary', wrap(async (req, res) => {
  const visible = `user_id = ? AND type NOT IN (${HIDDEN_TYPES})`;
  const [{ unread }] = await db.q(`SELECT COUNT(*) AS unread FROM notifications WHERE ${visible} AND is_read = 0`, [req.user.id]);
  const latest = await db.one(`SELECT id, title, body, type FROM notifications WHERE ${visible} AND is_read = 0 ORDER BY id DESC LIMIT 1`, [req.user.id]);
  res.json({ unread, latest });
}));

router.post('/notifications/read-all', wrap(async (req, res) => {
  await db.q('UPDATE notifications SET is_read = 1 WHERE user_id = ?', [req.user.id]);
  res.json({ ok: true });
}));

router.post('/notifications/:id/read', wrap(async (req, res) => {
  await db.q('UPDATE notifications SET is_read = 1 WHERE id = ? AND user_id = ?', [Number(req.params.id), req.user.id]);
  res.json({ ok: true });
}));

module.exports = router;
