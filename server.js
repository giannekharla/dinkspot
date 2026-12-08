// DinkSpot - pickleball court reservation and queue management.
require('dotenv').config();
const path = require('path');
const express = require('express');
const session = require('express-session');
const db = require('./src/db');
const media = require('./src/media');
const auth = require('./src/auth');
const playerRoutes = require('./src/routes-player');
const adminRoutes = require('./src/routes-admin');
const scheduler = require('./src/scheduler');

const app = express();
app.disable('x-powered-by');
// Images (profile pictures, QR codes, receipt screenshots) arrive as data URLs, so allow a larger body.
app.use(express.json({ limit: '8mb' }));
app.use(session({
  secret: process.env.SESSION_SECRET || 'dinkspot-dev-secret',
  resave: false,
  saveUninitialized: false,
  cookie: { httpOnly: true, sameSite: 'lax', maxAge: 1000 * 60 * 60 * 12 },
}));
app.use(auth.loadUser);
app.use('/api', (req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
app.use(media.router);

// Pages
const page = (name) => (req, res) => res.sendFile(path.join(__dirname, 'views', name));
const home = (u) => (u.role === 'staff' ? '/admin' : '/client');
app.get('/', (req, res) => res.redirect(req.user ? home(req.user) : '/login'));
app.get('/login', (req, res, next) => (req.user ? res.redirect(home(req.user)) : page('login.html')(req, res, next)));
app.get('/register', (req, res, next) => (req.user ? res.redirect(home(req.user)) : page('register.html')(req, res, next)));
app.get('/client', (req, res, next) => (!req.user ? res.redirect('/login') : req.user.role !== 'player' ? res.redirect('/admin') : page('client.html')(req, res, next)));
app.get('/admin', (req, res, next) => (!req.user ? res.redirect('/login') : req.user.role !== 'staff' ? res.redirect('/client') : page('admin.html')(req, res, next)));

app.use(express.static(path.join(__dirname, 'public')));

// API
app.use('/api', auth.router);
app.use('/api/player', playerRoutes);
app.use('/api', adminRoutes);
app.use('/api', (req, res) => res.status(404).json({ error: 'Not found.' }));

// Body problems (too large, bad JSON) get a readable message instead of an HTML error page.
app.use((err, req, res, next) => {
  if (err && err.type === 'entity.too.large') return res.status(413).json({ error: 'That image is too big. Please choose one under 5 MB.' });
  if (err && err.type === 'entity.parse.failed') return res.status(400).json({ error: 'The request could not be read.' });
  console.error(err);
  res.status(500).json({ error: 'Something went wrong on the server. Please try again.' });
});

const PORT = Number(process.env.PORT || 3000);
db.init()
  .then(() => {
    scheduler.start();
    app.listen(PORT, () => {
      console.log(`\n  DinkSpot is running at http://localhost:${PORT}\n`);
    });
  })
  .catch((err) => {
    console.error('\nCould not start DinkSpot. Is MySQL running and are the .env settings correct?\n');
    console.error(err.message);
    process.exit(1);
  });
