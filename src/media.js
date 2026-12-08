// Image uploads (profile pictures, payment QR codes, receipt screenshots, refund proofs).
// Images arrive from the browser as data URLs, are checked, and are saved as files in /uploads.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const { HttpError } = require('./util');

const DIR = path.join(__dirname, '..', 'uploads');
fs.mkdirSync(DIR, { recursive: true });

const MAX_BYTES = 5 * 1024 * 1024; // 5 MB
const EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };

// What each file prefix is for. "owner" files can be opened by the person they belong to and by staff.
//   av    profile picture            qr    facility payment-method QR
//   uqr   player's refund-method QR  proof  payment screenshot
//   rproof refund proof photo        issue  transaction-problem screenshot
const PUBLIC_PREFIXES = new Set(['av', 'qr']);

function looksLikeImage(buf, mime) {
  if (mime === 'image/jpeg') return buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  if (mime === 'image/png') return buf[0] === 0x89 && buf.toString('ascii', 1, 4) === 'PNG';
  if (mime === 'image/webp') return buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP';
  return false;
}

// Saves a data URL and returns the new file name. `owner` is the user id the file belongs to (0 = facility).
function saveImage(dataUrl, prefix, owner = 0) {
  const m = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=\s]+)$/.exec(String(dataUrl || ''));
  if (!m) throw new HttpError(400, 'Please choose a JPG, PNG or WEBP image.');
  const buf = Buffer.from(m[2], 'base64');
  if (!buf.length) throw new HttpError(400, 'That image is empty.');
  if (buf.length > MAX_BYTES) throw new HttpError(400, 'Images can be at most 5 MB.');
  if (!looksLikeImage(buf, m[1])) throw new HttpError(400, 'That file is not a valid image.');
  const name = `${prefix}-${Number(owner) || 0}-${crypto.randomBytes(8).toString('hex')}.${EXT[m[1]]}`;
  fs.writeFileSync(path.join(DIR, name), buf);
  return name;
}

// Optional image: returns null when nothing was sent.
const saveOptional = (dataUrl, prefix, owner) => (dataUrl ? saveImage(dataUrl, prefix, owner) : null);

function removeFile(name) {
  if (!name || !/^[a-z]+-\d+-[a-f0-9]{16}\.(jpg|png|webp)$/.test(name)) return;
  fs.unlink(path.join(DIR, name), () => {});
}

const urlFor = (name) => (name ? `/media/${name}` : null);

const router = express.Router();
router.get('/media/:name', (req, res) => {
  const m = /^([a-z]+)-(\d+)-[a-f0-9]{16}\.(?:jpg|png|webp)$/.exec(req.params.name);
  if (!req.user) return res.status(401).json({ error: 'Please log in first.' });
  if (!m) return res.status(404).json({ error: 'Not found.' });
  const [, prefix, owner] = m;
  const allowed = PUBLIC_PREFIXES.has(prefix) || req.user.role === 'staff' || Number(owner) === req.user.id;
  if (!allowed) return res.status(403).json({ error: 'You do not have access to this image.' });
  const file = path.join(DIR, req.params.name);
  if (!fs.existsSync(file)) return res.status(404).json({ error: 'Not found.' });
  res.set('Cache-Control', 'private, max-age=86400');
  res.sendFile(file);
});

module.exports = { router, saveImage, saveOptional, removeFile, urlFor, DIR };
