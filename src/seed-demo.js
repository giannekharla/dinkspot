// Optional demo data: npm run seed
// Adds the group's example accounts (one admin, three players), two payment methods, a week of booking history
// (for the reports page), tomorrow's bookings in different payment states, and two walk-in groups. Safe to run once.
require('dotenv').config();
const bcrypt = require('bcryptjs');
const db = require('./db');
const U = require('./util');

(async () => {
  await db.init();
  if (await db.one("SELECT id FROM users WHERE username IN ('Reinard', 'admin') LIMIT 1")) {
    console.log('Demo data already exists. Nothing to do.');
    process.exit(0);
  }
  const now = U.nowStr();
  const add = async (first, last, username, role, pw) => (await db.q(
    'INSERT INTO users (first_name, last_name, email, username, password_hash, role, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    [first, last, `${username}@example.com`, username, await bcrypt.hash(pw, 10), role, now])).insertId;

  const staffId = await add('Reinard', '', 'Reinard', 'staff', 'admin1234');
  // players[0] Carl, players[1] MarJustin, players[2] Gianne (no last names)
  const players = [];
  for (const [f, u] of [['Carl Ethan', 'Carl'], ['MarJustin', 'MarJustin'], ['Gianne Kharla', 'Gianne']])
    players.push({ id: await add(f, '', u, 'player', 'player1234'), name: f });

  // Payment methods players can pay to (add QR images from the Payment Methods page)
  await db.q('INSERT INTO payment_methods (name, details, enabled, created_at) VALUES (?, ?, 1, ?)',
    ['GCash', 'Account name: DinkSpot Courts\n0917 000 0000', now]);
  await db.q('INSERT INTO payment_methods (name, details, enabled, created_at) VALUES (?, ?, 1, ?)',
    ['Bank transfer', 'DinkSpot Courts\nSample Bank, account 0000 0000 00', now]);
  await db.q('INSERT INTO user_payment_methods (user_id, name, details, created_at) VALUES (?, ?, ?, ?)',
    [players[0].id, 'GCash', 'Carl Ethan, 0917 111 1111', now]);

  const s = await U.getSettings();
  const courts = await db.q("SELECT * FROM courts WHERE status = 'active' ORDER BY id");
  const today = U.todayStr();
  const payRow = (resId, userId, kind, amount, channel, at) => db.q(
    `INSERT INTO payments (reservation_id, user_id, kind, amount, channel, method_name, status, confirmed_by, confirmed_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, 'confirmed', ?, ?, ?)`,
    [resId, userId, kind, amount, channel, channel === 'online' ? 'GCash' : null, staffId, at, at]);
  const insertRes = async (o) => (await db.q(
    `INSERT INTO reservations (user_id, customer_name, court_id, start_at, end_at, duration_hours, players, total_amount, status,
      payment_status, plan, source, hold_until, paid_amount, created_by, created_at, reminder_sent)
     VALUES (?, ?, ?, ?, ?, 1, 4, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [o.who.id, o.who.name, o.court.id, o.start, U.fromMs(U.toMs(o.start) + 36e5), o.price, o.status, o.payStatus, o.plan || null,
      o.source || 'online', o.hold || null, o.paid || 0, o.who.id, o.createdAt || now, o.reminder || 0])).insertId;

  // A week of history so the reports page has something to show
  for (let back = 7; back >= 1; back--) {
    const date = U.addDays(today, -back);
    for (const c of courts) {
      for (let h = 9; h < 21; h++) {
        if (Math.random() > 0.3) continue;
        const roll = Math.random();
        const who = players[Math.floor(Math.random() * players.length)];
        const price = U.slotPrice(c, h, s.peak);
        const start = U.slotStart(date, h);
        const createdAt = `${U.addDays(date, -1)} 12:00:00`;
        const base = { who, court: c, start, price, createdAt, reminder: 1 };
        if (roll < 0.78) {
          const id = await insertRes({ ...base, status: 'completed', payStatus: 'paid', plan: 'full', paid: price });
          await payRow(id, who.id, 'full', price, Math.random() < 0.7 ? 'online' : 'cash', createdAt);
        } else if (roll < 0.9) {
          await insertRes({ ...base, status: 'cancelled', payStatus: 'pending' });
        } else {
          // a no-show forfeits the down payment
          const down = U.downAmount(price, s);
          const id = await insertRes({ ...base, status: 'no_show', payStatus: 'partial', plan: 'down', paid: down });
          await payRow(id, who.id, 'down', down, 'online', createdAt);
        }
      }
    }
  }

  // Tomorrow: bookings in each payment state
  const tomorrow = U.addDays(today, 1);
  const slot = (h) => U.slotStart(tomorrow, h);
  const hold = U.fromMs(U.nowMs() + s.rules.holdMinutes * 60000);
  const c = (i) => courts[i % courts.length];
  const p0 = U.slotPrice(c(0), 10, s.peak), p1 = U.slotPrice(c(1), 17, s.peak), p2 = U.slotPrice(c(2), 18, s.peak);
  const p3 = U.slotPrice(c(0), 19, s.peak), p4 = U.slotPrice(c(2), 14, s.peak);

  // Carl: down payment confirmed (balance due at the facility) and a booking paid in full
  const down0 = U.downAmount(p0, s);
  const r0 = await insertRes({ who: players[0], court: c(0), start: slot(10), price: p0, status: 'confirmed', payStatus: 'partial', plan: 'down', paid: down0 });
  await payRow(r0, players[0].id, 'down', down0, 'online', now);
  const r1 = await insertRes({ who: players[0], court: c(1), start: slot(17), price: p1, status: 'confirmed', payStatus: 'paid', plan: 'full', paid: p1 });
  await payRow(r1, players[0].id, 'full', p1, 'online', now);
  // MarJustin: one waiting for payment (slot held) and one with a receipt waiting for staff to confirm
  await insertRes({ who: players[1], court: c(2), start: slot(18), price: p2, status: 'awaiting_payment', payStatus: 'pending', plan: 'down', hold });
  const r3 = await insertRes({ who: players[1], court: c(0), start: slot(19), price: p3, status: 'payment_submitted', payStatus: 'pending', plan: 'full', hold });
  await db.q(
    `INSERT INTO payments (reservation_id, user_id, kind, amount, channel, method_name, status, note, created_at)
     VALUES (?, ?, 'full', ?, 'online', 'GCash', 'submitted', 'Ref 1234 5678', ?)`, [r3, players[1].id, p3, now]);
  // Gianne: paid in full
  const r4 = await insertRes({ who: players[2], court: c(2), start: slot(14), price: p4, status: 'confirmed', payStatus: 'paid', plan: 'full', paid: p4 });
  await payRow(r4, players[2].id, 'full', p4, 'online', now);

  // Two walk-in groups waiting (added by staff)
  await db.q("INSERT INTO queue_entries (user_id, group_name, group_size, joined_at, created_by) VALUES (NULL, 'Group A', 2, ?, ?)", [now, staffId]);
  await db.q("INSERT INTO queue_entries (user_id, group_name, group_size, joined_at, created_by) VALUES (NULL, 'Group C', 4, ?, ?)", [now, staffId]);

  console.log('\nDemo data added.\n');
  console.log('  Admin:   Reinard / admin1234');
  console.log('  Players: Carl, MarJustin, Gianne / player1234');
  console.log('  Payment methods: GCash and Bank transfer (add QR images on the Payment Methods page)\n');
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
