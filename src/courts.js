// Court lifecycle: add, retire, reopen, delete (30-day restore) and moving bookings off a court.
const db = require('./db');
const U = require('./util');
const { HttpError } = U;

const RESTORE_DAYS = 30;
const clip = (v, max) => String(v == null ? '' : v).trim().slice(0, max);

async function getCourt(id) {
  const c = await db.one('SELECT * FROM courts WHERE id = ?', [Number(id)]);
  if (!c || c.status === 'deleted') throw new HttpError(404, 'Court not found.');
  return c;
}

function checkFields(b) {
  const name = clip(b.name, 30);
  if (name.length < 2) throw new HttpError(400, 'Enter a court name (at least 2 characters).');
  const capacity = b.capacity === undefined || b.capacity === '' ? 4 : Number(b.capacity);
  if (!Number.isInteger(capacity) || capacity < 1 || capacity > 8) throw new HttpError(400, 'Player capacity must be a whole number from 1 to 8.');
  return { name, capacity, notes: clip(b.notes, 200) || null };
}

async function assertNameFree(name, exceptId = 0) {
  const dup = await db.one("SELECT id FROM courts WHERE LOWER(name) = LOWER(?) AND status <> 'deleted' AND id <> ?", [name, exceptId]);
  if (dup) throw new HttpError(409, `There is already a court called "${name}".`);
}

async function addCourt(b, actor) {
  const f = checkFields(b);
  await assertNameFree(f.name);
  // New courts start with the same prices as the first open court; staff adjust them in Scheduling & Pricing.
  const ref = await db.one("SELECT offpeak_rate, peak_rate FROM courts WHERE status = 'active' ORDER BY id LIMIT 1");
  const status = b.status === 'retired' ? 'retired' : 'active';
  const r = await db.q(
    'INSERT INTO courts (name, offpeak_rate, peak_rate, status, capacity, notes, retired_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    [f.name, ref ? ref.offpeak_rate : 300, ref ? ref.peak_rate : 400, status, f.capacity, f.notes, status === 'retired' ? U.nowStr() : null]);
  await U.log(actor, 'Court add', f.name, `${status === 'active' ? 'Open' : 'Not open yet'}, ${f.capacity} players`);
  return r.insertId;
}

async function editCourt(id, b, actor) {
  const c = await getCourt(id);
  const f = checkFields(b);
  await assertNameFree(f.name, c.id);
  await db.q('UPDATE courts SET name = ?, capacity = ?, notes = ? WHERE id = ?', [f.name, f.capacity, f.notes, c.id]);
  await U.log(actor, 'Court edit', f.name, `Details updated${c.name !== f.name ? ` (was ${c.name})` : ''}`);
}

// Every future booking on a court, with the other courts that could take it.
async function impact(id) {
  const c = await getCourt(id);
  const now = U.nowStr();
  const rows = await db.q(
    `${U.RES_SELECT} WHERE r.court_id = ? AND r.status IN ('awaiting_payment','payment_submitted','confirmed','checked_in') AND r.end_at > ?
     ORDER BY r.start_at`, [c.id, now]);
  const others = await db.q("SELECT id, name FROM courts WHERE status = 'active' AND id <> ? ORDER BY id", [c.id]);
  const s = await U.getSettings();
  const bookings = [];
  for (const r of rows) {
    const alternatives = [];
    if (r.status !== 'checked_in') {
      for (const o of others) {
        const v = await U.validateSlot(db.q, {
          courtId: o.id, date: r.start_at.slice(0, 10), hour: Number(r.start_at.slice(11, 13)), duration: r.duration_hours,
          staff: true, excludeId: r.id,
        });
        if (!v.error) alternatives.push({ id: o.id, name: o.name });
      }
    }
    bookings.push({ ...U.mapReservation(r, s), alternatives });
  }
  const session = await db.one("SELECT * FROM court_sessions WHERE court_id = ? AND status = 'playing'", [c.id]);
  const hold = await db.one("SELECT id FROM queue_entries WHERE court_id = ? AND status IN ('called','checked_in')", [c.id]);
  return {
    court: { id: c.id, name: c.name, status: c.status },
    bookings, sessionRunning: !!session, queueHold: !!hold,
  };
}

// Moves one booking to another court at the same time. The player keeps the price they agreed to.
async function moveBooking(resId, toCourtId, actor) {
  const r = await db.one(`${U.RES_SELECT} WHERE r.id = ?`, [Number(resId)]);
  if (!r) throw new HttpError(404, 'Booking not found.');
  if (!['awaiting_payment', 'payment_submitted', 'confirmed'].includes(r.status)) throw new HttpError(409, 'Only upcoming bookings can be moved.');
  const target = await getCourt(toCourtId);
  await db.tx(async (run) => {
    await run('SELECT id FROM courts WHERE id = ? FOR UPDATE', [target.id]);
    const v = await U.validateSlot(run, {
      courtId: target.id, date: r.start_at.slice(0, 10), hour: Number(r.start_at.slice(11, 13)), duration: r.duration_hours,
      staff: true, excludeId: r.id,
    });
    if (v.error) throw new HttpError(409, v.error);
    await run('UPDATE reservations SET court_id = ? WHERE id = ?', [target.id, r.id]);
  });
  await U.notify(r.user_id, 'booking_changed', 'Court changed',
    `${U.resCode(r.id)}: your booking on ${r.start_at.slice(0, 10)} at ${U.fmt12(r.start_at)} moved from ${r.court_name} to ${target.name}. Same time, same price.`,
    `booking:${r.id}`);
  await U.log(actor, 'Booking move', U.resCode(r.id), `${r.court_name} to ${target.name}`);
}

async function retireCourt(id, actor) {
  const c = await getCourt(id);
  if (c.status === 'retired') throw new HttpError(409, `${c.name} is already retired.`);
  await db.q("UPDATE courts SET status = 'retired', retired_at = ? WHERE id = ?", [U.nowStr(), c.id]);
  await U.log(actor, 'Court retire', c.name, 'No new bookings; existing bookings kept');
}

async function reopenCourt(id, actor) {
  const c = await getCourt(id);
  if (c.status !== 'retired') throw new HttpError(409, `${c.name} is already open.`);
  await db.q("UPDATE courts SET status = 'active', retired_at = NULL WHERE id = ?", [c.id]);
  await U.log(actor, 'Court reopen', c.name, 'Taking bookings again');
}

async function deleteCourt(id, typedName, actor) {
  const c = await getCourt(id);
  if (c.status !== 'retired') throw new HttpError(409, 'Retire the court first. Only a retired court can be deleted.');
  if (clip(typedName, 30).toLowerCase() !== c.name.toLowerCase()) throw new HttpError(400, `Type "${c.name}" exactly to confirm.`);
  const session = await db.one("SELECT id FROM court_sessions WHERE court_id = ? AND status = 'playing'", [c.id]);
  if (session) throw new HttpError(409, `${c.name} has a session running. Finish it first.`);
  const hold = await db.one("SELECT id FROM queue_entries WHERE court_id = ? AND status IN ('called','checked_in')", [c.id]);
  if (hold) throw new HttpError(409, `A walk-in group is heading to ${c.name}. Skip or remove them first.`);
  const future = await db.one(
    "SELECT COUNT(*) AS n FROM reservations WHERE court_id = ? AND status IN ('awaiting_payment','payment_submitted','confirmed','checked_in') AND end_at > ?",
    [c.id, U.nowStr()]);
  if (future.n) throw new HttpError(409, `${c.name} still has ${future.n} upcoming booking${future.n === 1 ? '' : 's'}. Move or cancel them first.`);
  await db.q("UPDATE courts SET status = 'deleted', deleted_at = ? WHERE id = ?", [U.nowStr(), c.id]);
  await db.q('DELETE FROM maintenance_blocks WHERE court_id = ? AND end_at > ?', [c.id, U.nowStr()]);
  await U.log(actor, 'Court delete', c.name, `Can be restored for ${RESTORE_DAYS} days`);
}

async function listDeleted() {
  const rows = await db.q("SELECT * FROM courts WHERE status = 'deleted' ORDER BY deleted_at DESC");
  const now = U.toMs(U.nowStr());
  return rows.map((c) => {
    const left = Math.ceil((U.toMs(c.deleted_at) + RESTORE_DAYS * 864e5 - now) / 864e5);
    return { id: c.id, name: c.name, deletedAt: c.deleted_at, daysLeft: Math.max(0, left), canRestore: left > 0 };
  });
}

async function restoreCourt(id, actor) {
  const c = await db.one('SELECT * FROM courts WHERE id = ?', [Number(id)]);
  if (!c || c.status !== 'deleted') throw new HttpError(404, 'Deleted court not found.');
  if (U.toMs(U.nowStr()) - U.toMs(c.deleted_at) > RESTORE_DAYS * 864e5)
    throw new HttpError(409, `Courts can only be restored within ${RESTORE_DAYS} days of deleting them.`);
  await assertNameFree(c.name, c.id);
  await db.q("UPDATE courts SET status = 'retired', deleted_at = NULL WHERE id = ?", [c.id]);
  await U.log(actor, 'Court restore', c.name, 'Restored as retired');
}

module.exports = { addCourt, editCourt, impact, moveBooking, retireCourt, reopenCourt, deleteCourt, listDeleted, restoreCourt, getCourt, RESTORE_DAYS };
