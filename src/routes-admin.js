// Admin / staff API: dashboard, courts, queue control, reservations, users, pricing, reports, logs.
const express = require('express');
const db = require('./db');
const U = require('./util');
const Q = require('./queue');
const media = require('./media');
const money = require('./money');
const extend = require('./extend');
const courts = require('./courts');
const accounts = require('./accounts');
const { requireRole, publicUser } = require('./auth');

const router = express.Router();
router.use('/admin', requireRole('staff'));
const { wrap, HttpError } = U;

const PAGE = 10;
const str = (v, max = 120) => String(v == null ? '' : v).trim().slice(0, max);
const parseDT = (v) => {
  const m = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})/.exec(String(v || ''));
  return m ? `${m[1]} ${m[2]}:00` : null;
};
const isDate = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || ''));
const pageOf = (req) => Math.max(1, parseInt(req.query.page, 10) || 1);

/* ---------------- alerts + dashboard ---------------- */
async function moneyCounts() {
  const [{ n: payments }] = await db.q("SELECT COUNT(*) AS n FROM payments WHERE status = 'submitted' AND reservation_id IS NOT NULL");
  const [{ n: refunds }] = await db.q("SELECT COUNT(*) AS n FROM refunds WHERE status = 'pending'");
  const [{ n: issues }] = await db.q("SELECT COUNT(*) AS n FROM payment_issues WHERE status = 'under_review'");
  return { payments, refunds, issues };
}

async function getAlerts(board) {
  const alerts = [];
  const now = U.nowStr();
  const mc = await moneyCounts();
  const methods = await db.one('SELECT COUNT(*) AS n FROM payment_methods WHERE enabled = 1');
  if (!methods.n)
    alerts.push({ level: 'warn', link: '#/payments', text: 'No online payment method is set up yet, so players cannot book. Add one in Payment Methods.' });
  if (mc.payments)
    alerts.push({ level: 'warn', link: '#/reservations?tab=payments', text: `${mc.payments} payment receipt${mc.payments === 1 ? ' is' : 's are'} waiting for you to confirm.` });
  if (mc.refunds)
    alerts.push({ level: 'info', link: '#/reservations?tab=refunds', text: `${mc.refunds} refund${mc.refunds === 1 ? '' : 's'} waiting to be sent.` });
  if (mc.issues)
    alerts.push({ level: 'warn', link: '#/reservations?tab=problems', text: `${mc.issues} transaction problem${mc.issues === 1 ? '' : 's'} under review.` });
  const called = await db.q(
    `SELECT q.*, c.name AS court_name FROM queue_entries q LEFT JOIN courts c ON c.id = q.court_id WHERE q.status = 'called'`);
  called.forEach((e) => alerts.push({
    level: 'warn', link: '#/queue',
    text: `${U.queueCode(e.id)} (${e.group_name}) was called to ${e.court_name}. Waiting for a response until ${U.fmt12(e.call_deadline)}.`,
  }));
  const soon = await db.q(
    `${U.RES_SELECT} WHERE r.status = 'confirmed' AND r.start_at <= ? AND r.end_at > ? ORDER BY r.start_at`,
    [U.fromMs(U.toMs(now) + 15 * 60000), now]);
  soon.forEach((r) => alerts.push({
    level: r.start_at <= now ? 'warn' : 'info', link: '#/reservations',
    text: `${U.resCode(r.id)} (${r.customer_name}) on ${r.court_name} ${r.start_at <= now ? 'started' : 'starts'} at ${U.fmt12(r.start_at)} and is not checked in.`,
  }));
  const overdue = await db.q(
    `SELECT s.*, c.name AS court_name FROM court_sessions s JOIN courts c ON c.id = s.court_id
     WHERE s.status = 'playing' AND s.source = 'queue' AND s.expected_end_at < ?`, [now]);
  overdue.forEach((x) => alerts.push({
    level: 'warn', link: '#/queue',
    text: `${U.sessionCode(x.id)} on ${x.court_name} passed its end time (${U.fmt12(x.expected_end_at)}). Finish the session.`,
  }));
  const waiting = await Q.getWaiting();
  const free = board.filter((c) => c.eligible);
  if (waiting.length && free.length)
    alerts.push({ level: 'info', link: '#/queue', text: `${free.map((c) => c.name).join(', ')} ${free.length > 1 ? 'are' : 'is'} free and ${waiting.length} ${waiting.length === 1 ? 'group is' : 'groups are'} waiting.` });
  return alerts;
}

router.get('/admin/alerts', wrap(async (req, res) => {
  await money.expireHolds();
  res.json({ alerts: await getAlerts(await U.getBoard()), counts: await moneyCounts() });
}));

router.get('/admin/dashboard', wrap(async (req, res) => {
  await money.expireHolds();
  const s = await U.getSettings();
  const board = (await U.getBoard()).filter((c) => !c.retired);
  const today = U.todayStr(), now = U.nowStr();
  const [{ n: bookingsToday }] = await db.q(
    "SELECT COUNT(*) AS n FROM reservations WHERE DATE(start_at) = ? AND status IN ('confirmed','checked_in','completed')", [today]);
  const upcoming = await db.q(
    `${U.RES_SELECT} WHERE r.status IN ('confirmed','checked_in') AND r.end_at > ? AND DATE(r.start_at) = ? ORDER BY r.start_at LIMIT 3`, [now, today]);
  const waiting = await Q.getWaiting();
  const alerts = await getAlerts(board);
  res.json({
    now,
    counts: {
      total: board.length,
      inUse: board.filter((c) => c.state === 'occupied' || c.state === 'reserved').length,
      available: board.filter((c) => c.state === 'available').length,
      maintenance: board.filter((c) => c.state === 'maintenance').length,
      bookingsToday, queueGroups: waiting.length,
    },
    money: await moneyCounts(),
    courts: board,
    upcoming: upcoming.map((r) => U.mapReservation(r, s)),
    queue: waiting.slice(0, 3).map((e, i) => ({
      position: i + 1, code: U.queueCode(e.id), group: e.group_name, size: e.group_size,
      waitMinutes: Math.max(0, Math.floor((U.toMs(now) - U.toMs(e.joined_at)) / 60000)),
    })),
    readyCourt: board.find((c) => c.eligible) || null,
    alertCount: alerts.length,
  });
}));

/* ---------------- courts & maintenance ---------------- */
router.get('/admin/courts', wrap(async (req, res) => {
  await money.expireHolds();
  res.json({ courts: await U.getBoard(), deleted: await courts.listDeleted(), restoreDays: courts.RESTORE_DAYS, now: U.nowStr() });
}));

router.post('/admin/courts', wrap(async (req, res) => {
  const id = await courts.addCourt(req.body || {}, req.user);
  res.json({ ok: true, id });
}));

router.put('/admin/courts/:id', wrap(async (req, res) => {
  await courts.editCourt(req.params.id, req.body || {}, req.user);
  res.json({ ok: true });
}));

// The review screen: every future booking on this court and where it could go instead.
router.get('/admin/courts/:id/impact', wrap(async (req, res) => {
  await money.expireHolds();
  res.json(await courts.impact(req.params.id));
}));

router.post('/admin/courts/:id/retire', wrap(async (req, res) => {
  await courts.retireCourt(req.params.id, req.user);
  res.json({ ok: true });
}));
router.post('/admin/courts/:id/reopen', wrap(async (req, res) => {
  await courts.reopenCourt(req.params.id, req.user);
  res.json({ ok: true });
}));
router.post('/admin/courts/:id/delete', wrap(async (req, res) => {
  await courts.deleteCourt(req.params.id, (req.body || {}).name, req.user);
  res.json({ ok: true });
}));
router.post('/admin/courts/:id/restore', wrap(async (req, res) => {
  await courts.restoreCourt(req.params.id, req.user);
  res.json({ ok: true });
}));

router.get('/admin/courts/:id/schedule', wrap(async (req, res) => {
  const s = await U.getSettings();
  const court = await courts.getCourt(req.params.id);
  const date = isDate(req.query.date) ? req.query.date : U.todayStr();
  const hrs = U.hoursFor(s, date);
  const dayStart = `${date} 00:00:00`, dayEnd = `${U.addDays(date, 1)} 00:00:00`;
  const resv = await db.q(`${U.RES_SELECT} WHERE r.court_id = ? AND r.status IN (${U.HOLDING_SQL}) AND r.start_at < ? AND r.end_at > ?`, [court.id, dayEnd, dayStart]);
  const maint = await db.q('SELECT * FROM maintenance_blocks WHERE court_id = ? AND start_at < ? AND end_at > ? ORDER BY start_at', [court.id, dayEnd, dayStart]);
  const sess = await db.q("SELECT * FROM court_sessions WHERE court_id = ? AND start_at < ? AND COALESCE(ended_at, expected_end_at) > ?", [court.id, dayEnd, dayStart]);
  const rows = [];
  if (!hrs.closed) {
    for (let h = hrs.first; h < hrs.end; h++) {
      const st = U.slotStart(date, h), en = U.fromMs(U.toMs(st) + 36e5);
      const ov = (a, b) => a < en && b > st;
      const m = maint.find((x) => ov(x.start_at, x.end_at));
      const r = resv.find((x) => ov(x.start_at, x.end_at));
      const x = sess.find((y) => ov(y.start_at, y.ended_at || y.expected_end_at));
      const rate = U.slotPrice(court, h, s.peak);
      let state = 'available', label = 'No booking';
      if (m) { state = 'maintenance'; label = `Maintenance: ${m.reason}`; }
      else if (r) {
        state = 'reserved';
        label = `${U.resCode(r.id)}: ${r.customer_name}${r.status === 'awaiting_payment' ? ' (waiting for payment)' : r.status === 'payment_submitted' ? ' (payment to confirm)' : ''}`;
      }
      else if (x) { state = 'occupied'; label = `${U.sessionCode(x.id)}: ${x.label}`; }
      rows.push({ hour: h, startAt: st, state, label, rate });
    }
  }
  const upcomingBlocks = await db.q('SELECT * FROM maintenance_blocks WHERE court_id = ? AND end_at > ? ORDER BY start_at', [court.id, U.nowStr()]);
  res.json({
    court: { id: court.id, name: court.name, status: court.status, offpeakRate: court.offpeak_rate, peakRate: court.peak_rate },
    date, closed: hrs.closed, peak: s.peak, buffer: s.rules.bufferMinutes, rows,
    blocks: upcomingBlocks.map((b) => ({ id: b.id, startAt: b.start_at, endAt: b.end_at, reason: b.reason })),
  });
}));

router.post('/admin/courts/:id/maintenance', wrap(async (req, res) => {
  const court = await courts.getCourt(req.params.id);
  const b = req.body || {};
  const now = U.nowStr();
  let start = parseDT(b.start) || now, end = parseDT(b.end);
  const reason = str(b.reason, 200);
  if (!end) throw new HttpError(400, 'Choose when the maintenance ends.');
  if (!reason) throw new HttpError(400, 'Enter a maintenance reason.');
  if (start < now) start = now;
  if (end <= start) throw new HttpError(400, 'The end time must be after the start time.');

  const live = await db.one("SELECT id FROM court_sessions WHERE court_id = ? AND status = 'playing' AND start_at < ?", [court.id, end]);
  if (live && start <= now) throw new HttpError(409, `${court.name} has a session in progress. Finish it before starting maintenance.`);
  const held = await db.one("SELECT id FROM queue_entries WHERE court_id = ? AND status IN ('called','checked_in')", [court.id]);
  if (held && start <= now) throw new HttpError(409, `A walk-in group is heading to ${court.name}. Skip or remove them first.`);

  const conflicts = await db.q(
    `${U.RES_SELECT} WHERE r.court_id = ? AND r.status IN ('awaiting_payment','payment_submitted','confirmed','checked_in') AND r.start_at < ? AND r.end_at > ? ORDER BY r.start_at`,
    [court.id, end, start]);
  if (conflicts.some((c) => c.status === 'checked_in'))
    throw new HttpError(409, `A reservation on ${court.name} is currently being played. Complete it first.`);
  const list = conflicts.map((c) => ({ code: U.resCode(c.id), customer: c.customer_name, startAt: c.start_at, endAt: c.end_at, paid: c.paid_amount }));
  if (conflicts.length && !b.force)
    throw new HttpError(409, `${conflicts.length} ${conflicts.length === 1 ? 'booking is' : 'bookings are'} affected. They will be cancelled and fully refunded.`, { conflicts: list });
  if (b.dryRun) return res.json({ ok: true, conflicts: [] });

  for (const c of conflicts)
    await money.cancelReservation(c, { actor: req.user, cause: 'staff', note: `${court.name} is under maintenance (${reason}).` });
  await db.q('INSERT INTO maintenance_blocks (court_id, start_at, end_at, reason, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    [court.id, start, end, reason, req.user.id, now]);
  await U.log(req.user, 'Court status change', court.name, `Open to Maintenance (${reason}), ${U.fmt12(start)}-${U.fmt12(end)}`);
  res.json({ ok: true, cancelled: list.length });
}));

router.post('/admin/courts/:id/available', wrap(async (req, res) => {
  const court = await courts.getCourt(req.params.id);
  const now = U.nowStr();
  const r = await db.q('UPDATE maintenance_blocks SET end_at = ? WHERE court_id = ? AND start_at <= ? AND end_at > ?', [now, court.id, now, now]);
  if (!r.affectedRows) throw new HttpError(409, `${court.name} is not under maintenance.`);
  await U.log(req.user, 'Court status change', court.name, 'Maintenance to Open');
  res.json({ ok: true });
}));

router.delete('/admin/maintenance/:id', wrap(async (req, res) => {
  const b = await db.one('SELECT m.*, c.name FROM maintenance_blocks m JOIN courts c ON c.id = m.court_id WHERE m.id = ?', [Number(req.params.id)]);
  if (!b) throw new HttpError(404, 'Maintenance block not found.');
  const now = U.nowStr();
  if (b.start_at <= now) await db.q('UPDATE maintenance_blocks SET end_at = ? WHERE id = ?', [now, b.id]);
  else await db.q('DELETE FROM maintenance_blocks WHERE id = ?', [b.id]);
  await U.log(req.user, 'Court status change', b.name, 'Maintenance block removed');
  res.json({ ok: true });
}));

/* ---------------- queue control (walk-ins) ---------------- */
router.get('/admin/queue', wrap(async (req, res) => {
  const s = await U.getSettings();
  const board = await U.getBoard();
  const rows = await db.q(
    `SELECT q.*, c.name AS court_name FROM queue_entries q
     LEFT JOIN courts c ON c.id = q.court_id
     WHERE q.status IN ('waiting','called','checked_in','playing') ORDER BY q.joined_at, q.id`);
  const now = U.toMs(U.nowStr());
  const rank = { playing: 0, checked_in: 1, called: 2, waiting: 3 };
  let pos = 0;
  const entries = [];
  for (const e of rows) {
    const owed = Math.max(0, U.round2(Number(e.amount_due) - Number(e.paid_amount)));
    let extension = null;
    if (e.status === 'playing') {
      const info = await extend.walkinExtensionInfo(e);
      extension = { allowed: info.allowed, reason: info.reason, price: info.price };
    }
    entries.push({
      id: e.id, code: U.queueCode(e.id), groupName: e.group_name, groupSize: e.group_size,
      format: e.group_size === 2 ? 'Singles' : 'Doubles', status: e.status, courtId: e.court_id, courtName: e.court_name,
      joinedAt: e.joined_at, deadline: e.call_deadline,
      waitMinutes: Math.max(0, Math.floor((now - U.toMs(e.joined_at)) / 60000)),
      amountDue: Number(e.amount_due), paid: Number(e.paid_amount), owed, extension,
      position: e.status === 'waiting' ? ++pos : null,
    });
  }
  entries.sort((a, b) => rank[a.status] - rank[b.status] || (a.position || 0) - (b.position || 0));
  res.json({
    entries,
    courts: board.filter((c) => !c.retired).map((c) => ({ id: c.id, name: c.name, state: c.state, eligible: c.eligible, closedNow: c.closedNow, freeMinutes: c.freeMinutes >= 9999 ? null : c.freeMinutes, scheduleText: c.scheduleText, hold: c.hold })),
    timeout: s.rules.queueTimeoutMinutes, sessionMinutes: s.rules.maxSessionMinutes,
    methods: await money.listMethods(true),
  });
}));

router.post('/admin/queue/walkin', wrap(async (req, res) => {
  const size = Number(req.body.groupSize);
  if (![2, 4].includes(size)) throw new HttpError(400, 'Choose 2 players (singles) or 4 players (doubles).');
  const name = str(req.body.groupName, 80) || 'Walk-in group';
  const r = await db.q('INSERT INTO queue_entries (user_id, group_name, group_size, joined_at, created_by) VALUES (NULL, ?, ?, ?, ?)',
    [name, size, U.nowStr(), req.user.id]);
  await U.log(req.user, 'Queue add', U.queueCode(r.insertId), `${name}, ${size} players`);
  res.json({ ok: true });
}));

const qAction = (fn) => wrap(async (req, res) => { await fn(Number(req.params.id), req); res.json({ ok: true }); });
router.post('/admin/queue/:id/call', qAction((id, req) => Q.callEntry(id, Number(req.body.courtId), req.user, !!req.body.skipAhead)));
router.post('/admin/queue/:id/checkin', qAction((id, req) => Q.checkInEntry(id, req.user)));
router.get('/admin/queue/:id/quote', wrap(async (req, res) => { res.json({ quote: await Q.quoteStart(Number(req.params.id)) }); }));
router.post('/admin/queue/:id/start', qAction((id, req) => Q.startEntry(id, req.user, (req.body || {}).payment || {})));
router.post('/admin/queue/:id/pay', qAction((id, req) => Q.payEntry(id, req.user, (req.body || {}).payment || {})));
router.post('/admin/queue/:id/finish', qAction((id, req) => Q.finishEntry(id, req.user)));
router.post('/admin/queue/:id/skip', qAction(async (id, req) => {
  const e = await Q.getEntry(id);
  if (e.status !== 'called') throw new HttpError(409, 'Only a called group can be skipped.');
  await Q.closeEntry(id, 'skipped', req.user, 'Skipped by staff');
}));
router.post('/admin/queue/:id/remove', qAction((id, req) => Q.closeEntry(id, 'removed', req.user, 'Removed by staff')));

// One more hour for a walk-in group. Walk-ins pay for it in full, right away.
router.post('/admin/queue/:id/extend', qAction(async (id, req) => {
  const e = await Q.getEntry(id);
  if (e.status !== 'playing') throw new HttpError(409, 'Only a group that is playing can add time.');
  const info = await extend.walkinExtensionInfo(e);
  if (!info.allowed) throw new HttpError(409, info.reason);
  const pay = (req.body || {}).payment || {};
  if (!['cash', 'online'].includes(pay.mode))
    throw new HttpError(400, 'Walk-in groups pay for extra time in full. Choose cash or an online method.');
  if (pay.mode === 'online' && !(await db.one('SELECT id FROM payment_methods WHERE id = ?', [Number(pay.methodId)])))
    throw new HttpError(400, 'Choose the online payment method used.');
  await db.q('UPDATE queue_entries SET amount_due = amount_due + ? WHERE id = ?', [info.price, e.id]);
  await money.recordWalkinPayment(e, info.price, { channel: pay.mode, methodId: pay.methodId, note: pay.note }, req.user);
  const end = U.fromMs(U.toMs(info.session.expected_end_at) + 36e5);
  await db.q('UPDATE court_sessions SET expected_end_at = ? WHERE id = ?', [end, info.session.id]);
  await U.log(req.user, 'Session extend', U.sessionCode(info.session.id), `+1 hour until ${U.fmt12(end)}, ${U.peso(info.price)} paid`);
}));

/* ---------------- reservations ---------------- */
router.get('/admin/players', wrap(async (req, res) => {
  const rows = await db.q("SELECT id, first_name, last_name, email FROM users WHERE role = 'player' AND status = 'active' ORDER BY first_name, last_name");
  res.json({ players: rows.map((u) => ({ id: u.id, name: `${u.first_name} ${u.last_name}`, email: u.email })) });
}));

const RES_STATUSES = ['awaiting_payment', 'payment_submitted', 'confirmed', 'checked_in', 'completed', 'cancelled', 'no_show', 'expired'];

router.get('/admin/reservations', wrap(async (req, res) => {
  await money.expireHolds();
  const s = await U.getSettings();
  const where = [], params = [];
  const q = str(req.query.q);
  if (q) {
    const m = /^pb-?(\d+)$/i.exec(q);
    if (m) { where.push('r.id = ?'); params.push(Number(m[1]) - 2000); }
    else { where.push('(r.customer_name LIKE ? OR u.email LIKE ?)'); params.push(`%${q}%`, `%${q}%`); }
  }
  if (isDate(req.query.date)) { where.push('DATE(r.start_at) = ?'); params.push(req.query.date); }
  if (Number(req.query.courtId)) { where.push('r.court_id = ?'); params.push(Number(req.query.courtId)); }
  if (RES_STATUSES.includes(req.query.status)) { where.push('r.status = ?'); params.push(req.query.status); }
  if (['pending', 'partial', 'paid'].includes(req.query.pay)) {
    where.push('r.payment_status = ?'); params.push(req.query.pay);
    where.push("r.status IN ('confirmed','checked_in','completed')");
  }
  const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const [{ n }] = await db.q(`SELECT COUNT(*) AS n FROM reservations r LEFT JOIN users u ON u.id = r.user_id ${w}`, params);
  const page = pageOf(req);
  const order = isDate(req.query.date) ? 'ASC' : 'DESC';
  const rows = await db.q(`${U.RES_SELECT} ${w} ORDER BY r.start_at ${order}, r.id LIMIT ? OFFSET ?`, [...params, PAGE, (page - 1) * PAGE]);
  res.json({
    items: await money.hydrate(rows, s), total: n, page, pages: Math.max(1, Math.ceil(n / PAGE)), pageSize: PAGE,
    methods: await money.listMethods(true), counts: await moneyCounts(),
  });
}));

router.get('/admin/reservations/:id', wrap(async (req, res) => {
  const s = await U.getSettings();
  const row = await db.one(`${U.RES_SELECT} WHERE r.id = ?`, [Number(req.params.id) - 0]);
  if (!row) throw new HttpError(404, 'Reservation not found.');
  res.json({ reservation: (await money.hydrate([row], s))[0], methods: await money.listMethods(true) });
}));

// Staff-made bookings are confirmed straight away. Payment can be left pending, or taken now in cash or online.
router.post('/admin/reservations', wrap(async (req, res) => {
  const b = req.body || {};
  let userId = null, name = str(b.customerName, 120);
  if (Number(b.userId)) {
    const u = await db.one("SELECT * FROM users WHERE id = ? AND role = 'player' AND status = 'active'", [Number(b.userId)]);
    if (!u) throw new HttpError(400, 'That player account was not found or is inactive.');
    userId = u.id; name = `${u.first_name} ${u.last_name}`;
  }
  if (name.length < 2) throw new HttpError(400, 'Choose a player account or enter the customer name.');
  const pay = b.payment || { mode: 'pending' };
  if (!['pending', 'cash', 'online'].includes(pay.mode)) throw new HttpError(400, 'Choose how this booking is paid.');
  if (pay.mode === 'online' && !(await db.one('SELECT id FROM payment_methods WHERE id = ?', [Number(pay.methodId)])))
    throw new HttpError(400, 'Choose the online payment method used.');
  const r = await U.createReservation({
    userId, customerName: name, courtId: Number(b.courtId), date: String(b.date), hour: Number(b.hour),
    duration: Number(b.duration) || 1, players: Number(b.players), actor: req.user, staff: true,
  });
  if (pay.mode !== 'pending') {
    const row = await db.one(`${U.RES_SELECT} WHERE r.id = ?`, [r.id]);
    await money.recordOnsitePayment(row, { channel: pay.mode, methodId: pay.methodId, note: pay.note }, req.user);
  }
  await U.notify(userId, 'booking_confirmed', 'Booking confirmed',
    `${U.resCode(r.id)}: ${r.court.name}, ${r.startAt.slice(0, 10)}, ${U.fmt12(r.startAt)} to ${U.fmt12(r.endAt)}. Total ${U.peso(r.total)}, ${pay.mode === 'pending' ? 'pay at the facility' : 'paid'}.`, `booking:${r.id}`);
  await U.log(req.user, 'Booking create', U.resCode(r.id), `${name}, ${r.court.name}, ${U.fmt12(r.startAt)}-${U.fmt12(r.endAt)}, ${pay.mode === 'pending' ? 'payment pending' : 'paid ' + pay.mode}`);
  res.json({ ok: true, code: U.resCode(r.id) });
}));

// Change court/time. A booking that already has money paid keeps the price it was sold at.
router.put('/admin/reservations/:id', wrap(async (req, res) => {
  const id = Number(req.params.id);
  const b = req.body || {};
  const old = await db.one(`${U.RES_SELECT} WHERE r.id = ?`, [id]);
  if (!old) throw new HttpError(404, 'Reservation not found.');
  if (old.status !== 'confirmed') throw new HttpError(409, 'Only confirmed reservations can be changed.');
  const out = await db.tx(async (run) => {
    await run('SELECT id FROM courts WHERE id = ? FOR UPDATE', [Number(b.courtId)]);
    const v = await U.validateSlot(run, {
      courtId: Number(b.courtId), date: String(b.date), hour: Number(b.hour), duration: Number(b.duration), staff: true, excludeId: id,
    });
    if (v.error) throw new HttpError(409, v.error);
    const locked = Number(old.paid_amount) > 0;
    const total = locked ? Number(old.total_amount) : v.total;
    if (b.dryRun) return { v, total, locked, saved: false };
    const players = Math.min(v.court.capacity || 4, Math.max(1, Number(b.players) || old.players));
    await run('UPDATE reservations SET court_id = ?, start_at = ?, end_at = ?, duration_hours = ?, players = ?, total_amount = ?, reminder_sent = 0 WHERE id = ?',
      [v.court.id, v.startAt, v.endAt, v.duration, players, total, id]);
    await money.refreshTotals(run, id);
    return { v, total, locked, saved: true };
  });
  const v = out.v;
  const summary = {
    oldTotal: old.total_amount, newTotal: out.total, priceChanged: old.total_amount !== out.total, priceLocked: out.locked,
    court: v.court.name, startAt: v.startAt, endAt: v.endAt,
  };
  if (!out.saved) return res.json({ ok: true, preview: true, ...summary });
  await U.notify(old.user_id, 'booking_changed', 'Booking changed',
    `${U.resCode(id)}: your reservation is now ${v.court.name}, ${v.startAt.slice(0, 10)}, ${U.fmt12(v.startAt)} to ${U.fmt12(v.endAt)}. Total ${U.peso(out.total)}.`, `booking:${id}`);
  await U.log(req.user, 'Booking update', U.resCode(id),
    `${old.court_name} ${U.fmt12(old.start_at)} (${U.peso(old.total_amount)}) to ${v.court.name} ${U.fmt12(v.startAt)} (${U.peso(out.total)})`);
  res.json({ ok: true, preview: false, ...summary });
}));

router.post('/admin/reservations/:id/move', wrap(async (req, res) => {
  await courts.moveBooking(req.params.id, Number((req.body || {}).courtId), req.user);
  res.json({ ok: true });
}));

async function loadRes(req) {
  const row = await db.one(`${U.RES_SELECT} WHERE r.id = ?`, [Number(req.params.id)]);
  if (!row) throw new HttpError(404, 'Reservation not found.');
  return row;
}

// cause 'player' = the customer asked, so the refund policy applies; 'staff' = the facility cancels, full refund.
router.get('/admin/reservations/:id/cancel-preview', wrap(async (req, res) => {
  const row = await loadRes(req);
  const s = await U.getSettings();
  const pays = await money.paymentsOf(row.id);
  res.json({
    player: money.quoteRefund(row, pays, 'player', s),
    staff: money.quoteRefund(row, pays, 'staff', s),
  });
}));

router.post('/admin/reservations/:id/cancel', wrap(async (req, res) => {
  const row = await loadRes(req);
  if (!['awaiting_payment', 'payment_submitted', 'confirmed'].includes(row.status))
    throw new HttpError(409, 'Only upcoming reservations can be cancelled.');
  const cause = req.body && req.body.cause === 'staff' ? 'staff' : 'player';
  const note = str(req.body && req.body.note, 150) || (cause === 'staff' ? 'Cancelled by the facility.' : 'Cancelled at the customer\'s request.');
  const out = await money.cancelReservation(row, { actor: req.user, cause, note });
  res.json({ ok: true, refund: out.quote.amount, message: out.quote.explain });
}));

router.post('/admin/reservations/:id/checkin', wrap(async (req, res) => {
  const s = await U.getSettings();
  const row = await loadRes(req);
  const m = U.mapReservation(row, s);
  if (!m.canCheckIn) throw new HttpError(409, row.status !== 'confirmed' ? 'This reservation is not waiting for check-in (it may still be waiting for payment).' : 'Check-in opens 15 minutes before the start time.');
  const board = await U.getBoard();
  const court = board.find((c) => c.id === row.court_id);
  if (court.state === 'occupied') throw new HttpError(409, `${court.name} still has a session in progress. Finish it first.`);
  if (court.state === 'maintenance') throw new HttpError(409, `${court.name} is under maintenance.`);
  const now = U.nowStr();
  const r = await db.q(
    `INSERT INTO court_sessions (court_id, source, reservation_id, label, players, start_at, expected_end_at) VALUES (?, 'reservation', ?, ?, ?, ?, ?)`,
    [row.court_id, row.id, row.customer_name, row.players, now < row.start_at ? now : row.start_at, row.end_at]);
  await db.q("UPDATE reservations SET status = 'checked_in' WHERE id = ?", [row.id]);
  await U.notify(row.user_id, 'booking_checkin', 'Checked in', `${U.resCode(row.id)}: you are checked in on ${row.court_name}. Have a great game!`, `booking:${row.id}`);
  await U.log(req.user, 'Booking check-in', U.resCode(row.id), `${row.court_name}, session ${U.sessionCode(r.insertId)}`);
  res.json({ ok: true, balance: m.balance });
}));

router.post('/admin/reservations/:id/noshow', wrap(async (req, res) => {
  const s = await U.getSettings();
  const row = await loadRes(req);
  if (!U.mapReservation(row, s).canNoShow) throw new HttpError(409, 'A no-show can be recorded 15 minutes after the start time.');
  await db.q("UPDATE reservations SET status = 'no_show' WHERE id = ?", [row.id]);
  await U.notify(row.user_id, 'booking_noshow', 'Marked as no-show', `${U.resCode(row.id)}: your group did not arrive, so no refund applies.`, `booking:${row.id}`);
  await U.log(req.user, 'Booking no-show', U.resCode(row.id), row.customer_name);
  res.json({ ok: true });
}));

router.post('/admin/reservations/:id/complete', wrap(async (req, res) => {
  const row = await loadRes(req);
  if (row.status !== 'checked_in') throw new HttpError(409, 'Only checked-in reservations can be completed.');
  await db.q("UPDATE court_sessions SET status = 'finished', ended_at = ? WHERE reservation_id = ? AND status = 'playing'", [U.nowStr(), row.id]);
  await db.q("UPDATE reservations SET status = 'completed' WHERE id = ?", [row.id]);
  await U.log(req.user, 'Booking complete', U.resCode(row.id), row.court_name);
  res.json({ ok: true });
}));

// Money received at the desk for the rest of what a booking costs (cash or online).
router.post('/admin/reservations/:id/pay', wrap(async (req, res) => {
  const row = await loadRes(req);
  const b = req.body || {};
  const id = await money.recordOnsitePayment(row, { channel: b.channel, methodId: b.methodId, note: b.note }, req.user);
  res.json({ ok: true, paymentId: id });
}));

/* ---------------- online payments to confirm ---------------- */
router.get('/admin/payments', wrap(async (req, res) => {
  const status = ['submitted', 'confirmed', 'rejected'].includes(req.query.status) ? req.query.status : 'submitted';
  const page = pageOf(req);
  const [{ n }] = await db.q('SELECT COUNT(*) AS n FROM payments WHERE status = ? AND reservation_id IS NOT NULL', [status]);
  const rows = await db.q(
    `SELECT p.*, r.start_at, r.end_at, r.total_amount, r.paid_amount, r.customer_name, r.status AS res_status, r.plan, r.parent_id, c.name AS court_name
     FROM payments p JOIN reservations r ON r.id = p.reservation_id JOIN courts c ON c.id = r.court_id
     WHERE p.status = ? ORDER BY p.id ${status === 'submitted' ? 'ASC' : 'DESC'} LIMIT ? OFFSET ?`, [status, PAGE, (page - 1) * PAGE]);
  res.json({
    items: rows.map((p) => ({
      ...money.mapPayment(p), userId: p.user_id,
      confirmLabel: p.kind === 'down' ? 'Confirm down payment' : 'Confirm full payment',
      reservation: { id: p.reservation_id, code: U.resCode(p.reservation_id), customer: p.customer_name, courtName: p.court_name, startAt: p.start_at, endAt: p.end_at, total: p.total_amount, paid: p.paid_amount, status: p.res_status, extensionOf: p.parent_id ? U.resCode(p.parent_id) : null },
    })),
    total: n, page, pages: Math.max(1, Math.ceil(n / PAGE)),
  });
}));

router.post('/admin/payments/:id/confirm', wrap(async (req, res) => {
  const id = await money.confirmPayment(Number(req.params.id), req.user);
  res.json({ ok: true, paymentId: id });
}));
router.post('/admin/payments/:id/reject', wrap(async (req, res) => {
  await money.rejectPayment(Number(req.params.id), (req.body || {}).reason, req.user);
  res.json({ ok: true });
}));
router.post('/admin/payments/:id/undo', wrap(async (req, res) => {
  await money.reversePayment(Number(req.params.id), req.user);
  res.json({ ok: true });
}));

/* ---------------- refunds ---------------- */
router.get('/admin/refunds', wrap(async (req, res) => {
  const status = ['pending', 'sent'].includes(req.query.status) ? req.query.status : 'pending';
  const page = pageOf(req);
  const [{ n }] = await db.q('SELECT COUNT(*) AS n FROM refunds WHERE status = ?', [status]);
  const rows = await db.q(
    `SELECT f.*, r.start_at, r.end_at, r.customer_name, c.name AS court_name FROM refunds f
     JOIN reservations r ON r.id = f.reservation_id JOIN courts c ON c.id = r.court_id
     WHERE f.status = ? ORDER BY f.id ${status === 'pending' ? 'ASC' : 'DESC'} LIMIT ? OFFSET ?`, [status, PAGE, (page - 1) * PAGE]);
  const items = [];
  for (const f of rows) {
    const saved = f.user_id ? await db.q('SELECT * FROM user_payment_methods WHERE user_id = ? ORDER BY id', [f.user_id]) : [];
    items.push({
      ...money.mapRefund(f), userId: f.user_id,
      reservation: { id: f.reservation_id, code: U.resCode(f.reservation_id), customer: f.customer_name, courtName: f.court_name, startAt: f.start_at, endAt: f.end_at },
      savedMethods: saved.map((m) => ({ id: m.id, name: m.name, details: m.details, qrUrl: media.urlFor(m.qr_file) })),
    });
  }
  res.json({ items, total: n, page, pages: Math.max(1, Math.ceil(n / PAGE)) });
}));

router.post('/admin/refunds/:id/send', wrap(async (req, res) => {
  const b = req.body || {};
  await money.markRefundSent(Number(req.params.id), { methodId: b.methodId, methodName: b.methodName, details: b.details, proof: b.proof }, req.user);
  res.json({ ok: true });
}));

/* ---------------- transaction problems ("under review") ---------------- */
router.get('/admin/issues', wrap(async (req, res) => {
  const s = await U.getSettings();
  const status = ['under_review', 'resolved', 'dismissed'].includes(req.query.status) ? req.query.status : 'under_review';
  const page = pageOf(req);
  const [{ n }] = await db.q('SELECT COUNT(*) AS n FROM payment_issues WHERE status = ?', [status]);
  const rows = await db.q(
    `SELECT i.*, u.first_name, u.last_name FROM payment_issues i JOIN users u ON u.id = i.user_id
     WHERE i.status = ? ORDER BY i.id ${status === 'under_review' ? 'ASC' : 'DESC'} LIMIT ? OFFSET ?`, [status, PAGE, (page - 1) * PAGE]);
  const items = [];
  for (const i of rows) {
    const rr = i.reservation_id ? await db.one(`${U.RES_SELECT} WHERE r.id = ?`, [i.reservation_id]) : null;
    items.push({
      ...money.mapIssue(i), player: `${i.first_name} ${i.last_name}`, userId: i.user_id,
      reservation: rr ? (await money.hydrate([rr], s))[0] : null,
    });
  }
  res.json({ items, total: n, page, pages: Math.max(1, Math.ceil(n / PAGE)) });
}));

router.post('/admin/issues/:id/resolve', wrap(async (req, res) => {
  const i = await db.one('SELECT * FROM payment_issues WHERE id = ?', [Number(req.params.id)]);
  if (!i) throw new HttpError(404, 'Report not found.');
  if (i.status !== 'under_review') throw new HttpError(409, 'This report was already closed.');
  const b = req.body || {};
  const outcome = b.outcome === 'dismissed' ? 'dismissed' : 'resolved';
  const note = str(b.note, 300);
  if (!note) throw new HttpError(400, 'Write a short note so the player knows what happened.');
  await db.q('UPDATE payment_issues SET status = ?, admin_note = ?, resolved_by = ?, resolved_at = ? WHERE id = ?',
    [outcome, note, req.user.id, U.nowStr(), i.id]);
  await U.notify(i.user_id, 'issue_resolved', outcome === 'resolved' ? 'Payment problem resolved' : 'Payment problem reviewed',
    `${i.reservation_id ? U.resCode(i.reservation_id) + ': ' : ''}${note}`.slice(0, 300), i.reservation_id ? `booking:${i.reservation_id}` : null);
  await U.log(req.user, 'Payment problem', i.reservation_id ? U.resCode(i.reservation_id) : `Report ${i.id}`, `${outcome}: ${note}`.slice(0, 200));
  res.json({ ok: true });
}));

/* ---------------- receipts (for the .jpg download) ---------------- */
router.get('/admin/receipts/payment/:id', wrap(async (req, res) => {
  const rc = await money.paymentReceipt(Number(req.params.id));
  if (!rc) throw new HttpError(404, 'Receipt not found.');
  res.json({ receipt: rc });
}));
router.get('/admin/receipts/refund/:id', wrap(async (req, res) => {
  const rc = await money.refundReceipt(Number(req.params.id));
  if (!rc) throw new HttpError(404, 'Receipt not found. It is created when the refund is marked as sent.');
  res.json({ receipt: rc });
}));

/* ---------------- payment methods the facility accepts ---------------- */
router.get('/admin/payment-methods', wrap(async (req, res) => {
  res.json({ methods: await money.listMethods(false) });
}));

function methodBody(b) {
  const name = str(b.name, 60), details = str(b.details, 300);
  if (name.length < 2) throw new HttpError(400, 'Enter a name for the payment method (for example GCash).');
  if (!details && !b.qr) throw new HttpError(400, 'Add the account details or a QR code so players know where to pay.');
  return { name, details };
}

router.post('/admin/payment-methods', wrap(async (req, res) => {
  const b = req.body || {};
  const f = methodBody(b);
  const file = b.qr ? media.saveImage(b.qr, 'qr', 0) : null;
  const r = await db.q('INSERT INTO payment_methods (name, details, qr_file, enabled, created_at) VALUES (?, ?, ?, ?, ?)',
    [f.name, f.details, file, b.enabled === false ? 0 : 1, U.nowStr()]);
  await U.log(req.user, 'Payment method add', f.name, 'Added');
  res.json({ ok: true, id: r.insertId, methods: await money.listMethods(false) });
}));

router.put('/admin/payment-methods/:id', wrap(async (req, res) => {
  const m = await db.one('SELECT * FROM payment_methods WHERE id = ?', [Number(req.params.id)]);
  if (!m) throw new HttpError(404, 'Payment method not found.');
  const b = req.body || {};
  // A quick on/off switch sends only { enabled }.
  if (Object.keys(b).length === 1 && 'enabled' in b) {
    await db.q('UPDATE payment_methods SET enabled = ? WHERE id = ?', [b.enabled ? 1 : 0, m.id]);
    await U.log(req.user, 'Payment method edit', m.name, b.enabled ? 'Enabled' : 'Disabled');
    return res.json({ ok: true, methods: await money.listMethods(false) });
  }
  const f = methodBody({ ...b, qr: b.qr || (b.removeQr ? null : m.qr_file) });
  let file = m.qr_file;
  if (b.qr) { file = media.saveImage(b.qr, 'qr', 0); media.removeFile(m.qr_file); }
  else if (b.removeQr) { media.removeFile(m.qr_file); file = null; }
  await db.q('UPDATE payment_methods SET name = ?, details = ?, qr_file = ?, enabled = ? WHERE id = ?',
    [f.name, f.details, file, b.enabled === false ? 0 : 1, m.id]);
  await U.log(req.user, 'Payment method edit', f.name, 'Updated');
  res.json({ ok: true, methods: await money.listMethods(false) });
}));

router.delete('/admin/payment-methods/:id', wrap(async (req, res) => {
  const m = await db.one('SELECT * FROM payment_methods WHERE id = ?', [Number(req.params.id)]);
  if (!m) throw new HttpError(404, 'Payment method not found.');
  media.removeFile(m.qr_file);
  await db.q('DELETE FROM payment_methods WHERE id = ?', [m.id]);
  await U.log(req.user, 'Payment method delete', m.name, 'Removed');
  res.json({ ok: true, methods: await money.listMethods(false) });
}));

/* ---------------- user accounts ---------------- */
async function commitmentsOf(userId) {
  const res = await accounts.openBookings(userId);
  const entry = await db.one("SELECT * FROM queue_entries WHERE user_id = ? AND status IN ('waiting','called','checked_in','playing') LIMIT 1", [userId]);
  return { res, entry };
}

router.get('/admin/users', wrap(async (req, res) => {
  const where = [], params = [];
  const q = str(req.query.q);
  if (q) {
    const m = /^u-?(\d+)$/i.exec(q);
    if (m) { where.push('u.id = ?'); params.push(Number(m[1])); }
    else { where.push('(u.first_name LIKE ? OR u.last_name LIKE ? OR CONCAT(u.first_name, " ", u.last_name) LIKE ? OR u.email LIKE ? OR u.username LIKE ?)'); params.push(...Array(5).fill(`%${q}%`)); }
  }
  if (['active', 'inactive', 'deleted'].includes(req.query.status)) { where.push('u.status = ?'); params.push(req.query.status); }
  if (['player', 'staff'].includes(req.query.role)) { where.push('u.role = ?'); params.push(req.query.role); }
  const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const [{ n }] = await db.q(`SELECT COUNT(*) AS n FROM users u ${w}`, params);
  const page = pageOf(req);
  const rows = await db.q(
    `SELECT u.*, (SELECT COUNT(*) FROM reservations r WHERE r.user_id = u.id) AS bookings FROM users u ${w}
     ORDER BY u.created_at DESC, u.id DESC LIMIT ? OFFSET ?`, [...params, PAGE, (page - 1) * PAGE]);
  res.json({
    items: rows.map((u) => ({ ...publicUser(u), bookings: u.bookings, isSelf: u.id === req.user.id })),
    total: n, page, pages: Math.max(1, Math.ceil(n / PAGE)), pageSize: PAGE,
  });
}));

router.get('/admin/users/:id', wrap(async (req, res) => {
  const s = await U.getSettings();
  const u = await db.one('SELECT * FROM users WHERE id = ?', [Number(req.params.id)]);
  if (!u) throw new HttpError(404, 'Account not found.');
  const c = await commitmentsOf(u.id);
  const [{ n }] = await db.q('SELECT COUNT(*) AS n FROM reservations WHERE user_id = ?', [u.id]);
  const st = accounts.reactivationState(u);
  res.json({
    user: { ...publicUser(u), bookings: n, isSelf: u.id === req.user.id },
    commitments: {
      reservations: c.res.map((r) => ({ ...U.mapReservation(r, s) })),
      queue: c.entry ? { code: U.queueCode(c.entry.id), status: c.entry.status, groupName: c.entry.group_name } : null,
    },
    selfReactivation: st,
  });
}));

router.put('/admin/users/:id', wrap(async (req, res) => {
  const b = req.body || {};
  const u = await db.one('SELECT * FROM users WHERE id = ?', [Number(req.params.id)]);
  if (!u) throw new HttpError(404, 'Account not found.');
  const firstName = str(b.firstName, 60), lastName = str(b.lastName, 60), email = str(b.email), phone = str(b.phone, 30);
  if (!firstName || (!lastName && u.last_name)) throw new HttpError(400, 'Enter a first and last name.');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HttpError(400, 'Enter a valid email address.');
  if (phone && !/^[0-9+()\-\s]{7,30}$/.test(phone)) throw new HttpError(400, 'Enter a valid phone number.');
  try {
    await db.q('UPDATE users SET first_name = ?, last_name = ?, email = ?, phone = ? WHERE id = ?', [firstName, lastName, email, phone || null, u.id]);
  } catch (e) {
    if (e.code === 'ER_DUP_ENTRY') throw new HttpError(409, 'That email is already registered.');
    throw e;
  }
  await U.log(req.user, 'Account edit', U.userCode(u.id), 'Profile details updated, no password access');
  res.json({ ok: true });
}));

// Shared checks for deactivating or deleting someone else's account.
async function guardClose(req, u) {
  if (!u) throw new HttpError(404, 'Account not found.');
  if (u.id === req.user.id) throw new HttpError(400, 'You cannot close your own account from here. Use Profile instead.');
  if (u.status !== 'active') throw new HttpError(409, `This account is already ${u.status === 'deleted' ? 'deleted' : 'inactive'}.`);
  if (u.role === 'staff') {
    const [{ n }] = await db.q("SELECT COUNT(*) AS n FROM users WHERE role = 'staff' AND status = 'active' AND id <> ?", [u.id]);
    if (!n) throw new HttpError(409, 'This is the last active staff account, so it cannot be closed.');
  }
  const c = await commitmentsOf(u.id);
  if (c.res.some((r) => r.status === 'checked_in') || (c.entry && c.entry.status === 'playing'))
    throw new HttpError(409, 'This player is on a court right now. Finish the session first.');
  const items = {
    reservations: c.res.map((r) => ({ code: U.resCode(r.id), startAt: r.start_at, courtName: r.court_name, paid: r.paid_amount })),
    queue: c.entry ? { code: U.queueCode(c.entry.id), status: c.entry.status } : null,
  };
  if ((c.res.length || c.entry) && !req.body.force)
    throw new HttpError(409, 'Upcoming bookings will be cancelled and fully refunded.', { commitments: items });
  return c;
}

router.post('/admin/users/:id/deactivate', wrap(async (req, res) => {
  const u = await db.one('SELECT * FROM users WHERE id = ?', [Number(req.params.id)]);
  const c = await guardClose(req, u);
  await accounts.closeAccount(u, { kind: 'staff', actor: req.user });
  await U.log(req.user, 'Account deactivation', U.userCode(u.id), c.res.length || c.entry ? 'Active items cancelled and refunded first' : 'No active items');
  res.json({ ok: true });
}));

// Soft delete: the data stays, the username and email stay reserved, and the player can restore it for 30 days.
router.post('/admin/users/:id/delete', wrap(async (req, res) => {
  const u = await db.one('SELECT * FROM users WHERE id = ?', [Number(req.params.id)]);
  const c = await guardClose(req, u);
  await accounts.closeAccount(u, { kind: 'deleted', actor: req.user });
  await U.log(req.user, 'Account delete', U.userCode(u.id), `${c.res.length || c.entry ? 'Active items cancelled and refunded; ' : ''}can be restored for ${accounts.RESTORE_DAYS} days`);
  res.json({ ok: true });
}));

// Staff can bring back any closed account at any time, with no cooldown.
router.post('/admin/users/:id/reactivate', wrap(async (req, res) => {
  const u = await db.one('SELECT * FROM users WHERE id = ?', [Number(req.params.id)]);
  if (!u) throw new HttpError(404, 'Account not found.');
  if (u.status === 'active') throw new HttpError(409, 'This account is already active.');
  await accounts.activate(u, req.user, u.status === 'deleted' ? 'Restored by staff' : 'Reactivated by staff');
  res.json({ ok: true });
}));

/* ---------------- scheduling & pricing ---------------- */
router.get('/admin/schedule', wrap(async (req, res) => {
  const s = await U.getSettings();
  const list = await db.q("SELECT * FROM courts WHERE status <> 'deleted' ORDER BY id");
  res.json({ hours: s.hours, rules: s.rules, peak: s.peak, courts: list.map((c) => ({ id: c.id, name: c.name, status: c.status, offpeak: c.offpeak_rate, peak: c.peak_rate })) });
}));

router.put('/admin/schedule', wrap(async (req, res) => {
  const b = req.body || {};
  const s = await U.getSettings();
  const hours = {};
  for (let d = 0; d < 7; d++) {
    const h = (b.hours || {})[d] || {};
    const closed = !!h.closed;
    if (!closed) {
      if (!/^\d{2}:\d{2}$/.test(h.open || '') || !/^\d{2}:\d{2}$/.test(h.close || '')) throw new HttpError(400, 'Enter opening and closing times for every open day.');
      if (U.hm(h.open) >= U.hm(h.close)) throw new HttpError(400, 'Closing time must be after opening time.');
    }
    hours[d] = { open: h.open || '09:00', close: h.close || '21:00', closed };
  }
  const limits = {
    maxBookingHours: [1, 2], minLeadMinutes: [0, 240], horizonDays: [1, 60], maxFuture: [1, 10],
    bufferMinutes: [0, 30], queueTimeoutMinutes: [1, 15], maxSessionMinutes: [15, 120],
    holdMinutes: [5, 240], downPaymentPercent: [10, 90], refundPercent: [0, 100], refundCutoffHours: [0, 72],
  };
  const rules = {};
  for (const [k, [lo, hi]] of Object.entries(limits)) {
    const v = Number((b.rules || {})[k]);
    if (!Number.isInteger(v) || v < lo || v > hi) throw new HttpError(400, `${k} must be a whole number from ${lo} to ${hi}.`);
    rules[k] = v;
  }
  const peak = { start: Number((b.peak || {}).start), end: Number((b.peak || {}).end) };
  if (!Number.isInteger(peak.start) || !Number.isInteger(peak.end) || peak.start < 0 || peak.end > 24 || peak.start >= peak.end)
    throw new HttpError(400, 'Peak hours must be a valid range, like 17 to 21.');
  const rates = Array.isArray(b.courts) ? b.courts : [];
  for (const c of rates) {
    const o = Number(c.offpeak), p = Number(c.peak);
    if (!(o >= 0 && o <= 100000) || !(p >= 0 && p <= 100000)) throw new HttpError(400, 'Rates must be between ₱0 and ₱100,000.');
  }
  const old = await db.q("SELECT * FROM courts WHERE status <> 'deleted'");
  let priceChanged = false;
  for (const c of rates) {
    const prev = old.find((x) => x.id === Number(c.id));
    if (!prev) continue;
    if (prev.offpeak_rate !== Number(c.offpeak) || prev.peak_rate !== Number(c.peak)) {
      priceChanged = true;
      await db.q('UPDATE courts SET offpeak_rate = ?, peak_rate = ? WHERE id = ?', [Number(c.offpeak), Number(c.peak), prev.id]);
      await U.log(req.user, 'Pricing update', prev.name, `Off-peak ${U.peso(prev.offpeak_rate)} to ${U.peso(c.offpeak)}, peak ${U.peso(prev.peak_rate)} to ${U.peso(c.peak)}`);
    }
  }
  if (s.peak.start !== peak.start || s.peak.end !== peak.end) {
    priceChanged = true;
    await U.log(req.user, 'Pricing update', 'Peak hours', `${peak.start}:00 to ${peak.end}:00`);
  }
  await U.saveSetting('hours', hours);
  await U.saveSetting('rules', rules);
  await U.saveSetting('peak', peak);
  await U.log(req.user, 'Schedule update', 'Rules', 'Operating hours and booking rules saved');
  res.json({ ok: true, priceChanged });
}));

router.get('/admin/facility', wrap(async (req, res) => {
  const s = await U.getSettings();
  res.json({ facility: s.facility });
}));

router.put('/admin/facility', wrap(async (req, res) => {
  const b = req.body || {};
  const f = { name: str(b.name, 80), address: str(b.address, 160), phone: str(b.phone, 30), email: str(b.email, 120) };
  if (!f.name) throw new HttpError(400, 'Enter the facility name.');
  if (f.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(f.email)) throw new HttpError(400, 'Enter a valid contact email.');
  await U.saveSetting('facility', f);
  await U.log(req.user, 'Settings update', 'Facility', 'Facility details saved');
  res.json({ ok: true });
}));

/* ---------------- reports ---------------- */
router.get('/admin/reports', wrap(async (req, res) => {
  const s = await U.getSettings();
  const today = U.todayStr();
  let to = isDate(req.query.to) ? req.query.to : today;
  let from = isDate(req.query.from) ? req.query.from : U.addDays(to, -6);
  if (from > to) [from, to] = [to, from];
  if (U.toMs(to) - U.toMs(from) > 92 * 864e5) from = U.addDays(to, -92);
  const courtId = Number(req.query.courtId) || 0;
  const allCourts = await db.q("SELECT * FROM courts WHERE status <> 'deleted' ORDER BY id");
  const useCourts = courtId ? allCourts.filter((c) => c.id === courtId) : allCourts;

  const cw = courtId ? ' AND court_id = ?' : '';
  const cp = courtId ? [courtId] : [];
  const rows = await db.q(
    `SELECT id, court_id, DATE(start_at) AS d, HOUR(start_at) AS h, duration_hours, status, paid_amount, refunded_amount
     FROM reservations WHERE DATE(start_at) BETWEEN ? AND ?${cw}`, [from, to, ...cp]);

  const days = {};
  for (let d = from; d <= to; d = U.addDays(d, 1)) days[d] = { date: d, reservations: 0, completed: 0, cancelled: 0, noShow: 0, revenue: 0 };
  let bookedHours = 0, refunded = 0;
  const counted = ['confirmed', 'checked_in', 'completed'];
  rows.forEach((r) => {
    const day = days[r.d];
    if (!day) return;
    // Bookings that never got paid (expired holds) are not real reservations.
    if (['expired', 'awaiting_payment'].includes(r.status)) return;
    day.reservations++;
    if (r.status === 'completed') day.completed++;
    if (r.status === 'cancelled') day.cancelled++;
    if (r.status === 'no_show') day.noShow++;
    // Money kept = what was paid minus what is being refunded (forfeited down payments count as income).
    day.revenue += Number(r.paid_amount) - Number(r.refunded_amount);
    refunded += Number(r.refunded_amount);
    if (counted.includes(r.status)) bookedHours += r.duration_hours;
  });
  const walkRows = await db.q(
    `SELECT DATE(joined_at) AS d, paid_amount FROM queue_entries WHERE paid_amount > 0 AND DATE(joined_at) BETWEEN ? AND ?${courtId ? ' AND court_id = ?' : ''}`,
    [from, to, ...cp]);
  walkRows.forEach((w) => { if (days[w.d]) days[w.d].revenue += Number(w.paid_amount); });

  const sess = await db.q(
    `SELECT court_id, TIMESTAMPDIFF(MINUTE, start_at, ended_at) AS mins FROM court_sessions
     WHERE source = 'queue' AND status = 'finished' AND DATE(start_at) BETWEEN ? AND ?${cw}`, [from, to, ...cp]);
  const walkHours = sess.reduce((a, b) => a + (b.mins || 0), 0) / 60;

  let openHours = 0, minFirst = 24, maxEnd = 0;
  for (let d = from; d <= to; d = U.addDays(d, 1)) {
    const h = U.hoursFor(s, d);
    if (!h.closed) { openHours += (h.end - h.first) * useCourts.length; minFirst = Math.min(minFirst, h.first); maxEnd = Math.max(maxEnd, h.end); }
  }
  if (minFirst >= maxEnd) { minFirst = 9; maxEnd = 21; }
  const utilization = openHours ? Math.min(100, Math.round(((bookedHours + walkHours) / openHours) * 100)) : 0;

  const peakBuckets = [];
  for (let st = minFirst; st < maxEnd; st += 3) peakBuckets.push({ start: st, end: Math.min(st + 3, maxEnd), count: 0 });
  rows.filter((r) => counted.includes(r.status) || r.status === 'completed' || r.status === 'no_show').forEach((r) => {
    const b = peakBuckets.find((x) => r.h >= x.start && r.h < x.end);
    if (b) b.count++;
  });

  const perCourt = useCourts.map((c) => {
    const mine = rows.filter((r) => r.court_id === c.id && counted.includes(r.status));
    let oh = 0;
    for (let d = from; d <= to; d = U.addDays(d, 1)) { const h = U.hoursFor(s, d); if (!h.closed) oh += h.end - h.first; }
    const hrs = mine.reduce((a, b) => a + b.duration_hours, 0);
    return { id: c.id, name: c.name, reservations: mine.length, utilization: oh ? Math.min(100, Math.round((hrs / oh) * 100)) : 0 };
  });

  const qrows = await db.q(
    `SELECT status, TIMESTAMPDIFF(MINUTE, joined_at, called_at) AS wait FROM queue_entries WHERE DATE(joined_at) BETWEEN ? AND ?`, [from, to]);
  const waits = qrows.filter((x) => x.wait != null).map((x) => x.wait);
  const sessAll = await db.q(
    `SELECT TIMESTAMPDIFF(MINUTE, start_at, ended_at) AS mins FROM court_sessions WHERE source = 'queue' AND status = 'finished' AND DATE(start_at) BETWEEN ? AND ?`, [from, to]);
  const avg = (a) => (a.length ? Math.round(a.reduce((x, y) => x + y, 0) / a.length) : 0);

  const list = Object.values(days);
  const sum = (k) => list.reduce((a, b) => a + b[k], 0);
  res.json({
    from, to, courtId, courts: allCourts.map((c) => ({ id: c.id, name: c.name })),
    kpi: {
      reservations: sum('reservations'), completed: sum('completed'), cancelled: sum('cancelled'), noShow: sum('noShow'),
      utilization, revenue: U.round2(sum('revenue')), refunded: U.round2(refunded),
      avgQueueWait: avg(waits), groupsServed: qrows.filter((x) => x.status === 'completed').length,
      avgSession: avg(sessAll.map((x) => x.mins || 0)),
    },
    days: list,
    peak: peakBuckets,
    perCourt,
  });
}));

/* ---------------- activity log ---------------- */
router.get('/admin/logs', wrap(async (req, res) => {
  const where = [], params = [];
  if (isDate(req.query.from)) { where.push('created_at >= ?'); params.push(`${req.query.from} 00:00:00`); }
  if (isDate(req.query.to)) { where.push('created_at < ?'); params.push(`${U.addDays(req.query.to, 1)} 00:00:00`); }
  const actor = str(req.query.actor);
  if (actor) { where.push('actor_name LIKE ?'); params.push(`%${actor}%`); }
  const action = str(req.query.action);
  if (action) { where.push('action = ?'); params.push(action); }
  const item = str(req.query.item);
  if (item) { where.push('item LIKE ?'); params.push(`%${item}%`); }
  const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const [{ n }] = await db.q(`SELECT COUNT(*) AS n FROM activity_logs ${w}`, params);
  const page = pageOf(req);
  const size = 15;
  const rows = await db.q(`SELECT * FROM activity_logs ${w} ORDER BY id DESC LIMIT ? OFFSET ?`, [...params, size, (page - 1) * size]);
  const actions = (await db.q('SELECT DISTINCT action FROM activity_logs ORDER BY action')).map((x) => x.action);
  res.json({
    items: rows.map((l) => ({ id: l.id, time: l.created_at, actor: l.actor_name, role: l.actor_role, action: l.action, item: l.item, details: l.details })),
    total: n, page, pages: Math.max(1, Math.ceil(n / size)), actions,
  });
}));

module.exports = router;
