// Login, registration, profile (with picture) and role guards.
const express = require('express');
const bcrypt = require('bcryptjs');
const db = require('./db');
const media = require('./media');
const accounts = require('./accounts');
const { wrap, HttpError, nowStr, userCode, log, getSettings } = require('./util');

const router = express.Router();

const publicUser = (u) => ({
  id: u.id, code: userCode(u.id), firstName: u.first_name, lastName: u.last_name,
  email: u.email, username: u.username, phone: u.phone || '', role: u.role,
  status: u.status, createdAt: u.created_at, avatarUrl: media.urlFor(u.avatar),
  deactivationKind: u.deactivation_kind || null, deactivatedAt: u.deactivated_at || null,
  reactivateAfter: u.reactivate_after || null, deletedAt: u.deleted_at || null,
});

// Loads the logged-in user (if any) on every request.
const loadUser = wrap(async (req, res, next) => {
  if (req.session && req.session.userId) {
    const u = await db.one('SELECT * FROM users WHERE id = ?', [req.session.userId]);
    if (u && u.status === 'active') req.user = u;
    else req.session.userId = null;
  }
  next();
});

const requireRole = (role) => (req, res, next) => {
  if (!req.user) return res.status(401).json({ error: 'Please log in first.' });
  if (req.user.role !== role) return res.status(403).json({ error: 'You do not have access to this.' });
  next();
};
const requireLogin = (req, res, next) =>
  req.user ? next() : res.status(401).json({ error: 'Please log in first.' });

const str = (v, max = 120) => String(v == null ? '' : v).trim().slice(0, max);
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

router.get('/config', wrap(async (req, res) => {
  const s = await getSettings();
  res.json({ facility: s.facility, hours: s.hours, rules: s.rules, peak: s.peak, currency: 'PHP', timezone: 'Asia/Manila' });
}));

router.post('/auth/register', wrap(async (req, res) => {
  const b = req.body || {};
  const firstName = str(b.firstName, 60), lastName = str(b.lastName, 60);
  const email = str(b.email), username = str(b.username, 30);
  if (!firstName || !lastName) throw new HttpError(400, 'Enter your first and last name.');
  if (!EMAIL.test(email)) throw new HttpError(400, 'Enter a valid email address.');
  if (!/^[A-Za-z0-9_.]{3,30}$/.test(username))
    throw new HttpError(400, 'Username must be 3-30 characters: letters, numbers, dots or underscores.');
  if (String(b.password || '').length < 8) throw new HttpError(400, 'Password must be at least 8 characters.');
  if (b.password !== b.confirm) throw new HttpError(400, 'Passwords do not match.');

  let role = 'player';
  if (b.staff) {
    const code = process.env.STAFF_ACCESS_CODE || 'DINKSPOT-STAFF';
    if (str(b.staffCode, 80) !== code) throw new HttpError(403, 'That staff access code is not correct.');
    role = 'staff';
  }
  const hash = await bcrypt.hash(String(b.password), 10);
  let id;
  try {
    const r = await db.q(
      'INSERT INTO users (first_name, last_name, email, username, password_hash, role, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [firstName, lastName, email, username, hash, role, nowStr()]);
    id = r.insertId;
  } catch (e) {
    if (e.code === 'ER_DUP_ENTRY') {
      const which = /email/i.test(e.message) ? 'email' : 'username';
      const owner = await db.one(`SELECT status FROM users WHERE ${which === 'email' ? 'email' : 'username'} = ?`, [which === 'email' ? email : username]);
      const closed = owner && owner.status !== 'active' ? ' It belongs to a closed account, which can be reactivated from the login page.' : '';
      throw new HttpError(409, `${which === 'email' ? 'That email is already registered.' : 'That username is already taken.'}${closed}`);
    }
    throw e;
  }
  const user = await db.one('SELECT * FROM users WHERE id = ?', [id]);
  await log(user, 'Account register', userCode(id), `${role} account created`);
  req.session.userId = id;
  res.json({ role, redirect: role === 'staff' ? '/admin' : '/client' });
}));

async function checkLogin(body) {
  const ident = str(body.username, 120), password = String(body.password || '');
  if (!ident || !password) throw new HttpError(400, 'Enter your username and password.');
  const u = await db.one('SELECT * FROM users WHERE username = ? OR email = ?', [ident, ident]);
  if (!u || !(await bcrypt.compare(password, u.password_hash)))
    throw new HttpError(401, 'Incorrect username or password.');
  return u;
}

router.post('/auth/login', wrap(async (req, res) => {
  const u = await checkLogin(req.body || {});
  if (u.status !== 'active') {
    const st = accounts.reactivationState(u);
    const msg = st.canReactivate
      ? (u.status === 'deleted' ? 'This account was deleted, but you can still restore it.' : 'This account is deactivated. You can reactivate it now.')
      : st.reason || 'This account is inactive. Please contact the facility.';
    throw new HttpError(403, msg, { closed: u.status, canReactivate: !!st.canReactivate });
  }
  req.session.userId = u.id;
  res.json({ role: u.role, redirect: u.role === 'staff' ? '/admin' : '/client' });
}));

// A player brings their own closed account back (after the cooldown, or within 30 days of a deletion).
router.post('/auth/reactivate', wrap(async (req, res) => {
  const u = await checkLogin(req.body || {});
  if (u.status === 'active') throw new HttpError(409, 'This account is already active. Just log in.');
  const st = accounts.reactivationState(u);
  if (!st.canReactivate) throw new HttpError(403, st.reason || 'Please contact the facility to reactivate this account.');
  await accounts.activate(u, null, u.status === 'deleted' ? 'Restored by the player' : 'Reactivated by the player');
  req.session.userId = u.id;
  res.json({ role: u.role, redirect: '/client' });
}));

router.post('/auth/logout', (req, res) => {
  req.session.destroy(() => res.json({ ok: true }));
});

router.get('/auth/me', requireLogin, (req, res) => res.json({ user: publicUser(req.user) }));

/* ----- profile (players and staff) ----- */
router.get('/profile', requireLogin, wrap(async (req, res) => {
  const s = await getSettings();
  res.json({ user: publicUser(req.user), facility: s.facility });
}));

router.put('/profile', requireLogin, wrap(async (req, res) => {
  const b = req.body || {};
  const firstName = str(b.firstName, 60), lastName = str(b.lastName, 60), email = str(b.email), phone = str(b.phone, 30);
  // An account created without a last name (like the demo accounts) may keep it empty.
  if (!firstName || (!lastName && req.user.last_name)) throw new HttpError(400, 'Enter your first and last name.');
  if (!EMAIL.test(email)) throw new HttpError(400, 'Enter a valid email address.');
  if (phone && !/^[0-9+()\-\s]{7,30}$/.test(phone)) throw new HttpError(400, 'Enter a valid phone number.');
  try {
    await db.q('UPDATE users SET first_name = ?, last_name = ?, email = ?, phone = ? WHERE id = ?',
      [firstName, lastName, email, phone || null, req.user.id]);
  } catch (e) {
    if (e.code === 'ER_DUP_ENTRY') throw new HttpError(409, 'That email is already registered.');
    throw e;
  }
  const u = await db.one('SELECT * FROM users WHERE id = ?', [req.user.id]);
  if (u.role === 'staff') await log(u, 'Profile update', userCode(u.id), 'Staff profile updated');
  res.json({ user: publicUser(u) });
}));

// Profile picture: the browser crops it to a square first; the server only checks type and the 5 MB limit.
router.put('/profile/avatar', requireLogin, wrap(async (req, res) => {
  const file = media.saveImage((req.body || {}).image, 'av', req.user.id);
  media.removeFile(req.user.avatar);
  await db.q('UPDATE users SET avatar = ? WHERE id = ?', [file, req.user.id]);
  if (req.user.role === 'staff') await log(req.user, 'Profile update', userCode(req.user.id), 'Profile picture changed');
  res.json({ user: publicUser(await db.one('SELECT * FROM users WHERE id = ?', [req.user.id])) });
}));

router.delete('/profile/avatar', requireLogin, wrap(async (req, res) => {
  media.removeFile(req.user.avatar);
  await db.q('UPDATE users SET avatar = NULL WHERE id = ?', [req.user.id]);
  res.json({ user: publicUser(await db.one('SELECT * FROM users WHERE id = ?', [req.user.id])) });
}));

router.put('/profile/password', requireLogin, wrap(async (req, res) => {
  const b = req.body || {};
  if (!(await bcrypt.compare(String(b.current || ''), req.user.password_hash)))
    throw new HttpError(400, 'Your current password is not correct.');
  if (String(b.password || '').length < 8) throw new HttpError(400, 'New password must be at least 8 characters.');
  if (b.password !== b.confirm) throw new HttpError(400, 'New passwords do not match.');
  await db.q('UPDATE users SET password_hash = ? WHERE id = ?', [await bcrypt.hash(String(b.password), 10), req.user.id]);
  if (req.user.role === 'staff') await log(req.user, 'Password change', userCode(req.user.id), 'Staff password changed');
  res.json({ ok: true });
}));

module.exports = { router, loadUser, requireRole, requireLogin, publicUser };
