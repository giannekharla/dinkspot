// Shared helpers for every DinkSpot page.
(function () {
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const raw = (s) => ({ __raw: String(s) });
  function render(v) {
    if (v == null || v === false || v === true) return '';
    if (Array.isArray(v)) return v.map(render).join('');
    if (typeof v === 'object' && '__raw' in v) return v.__raw;
    return esc(v);
  }
  // Tagged template: every value is escaped unless it came from another html`` call.
  function html(strings, ...vals) {
    let out = '';
    strings.forEach((s, i) => { out += s; if (i < vals.length) out += render(vals[i]); });
    return raw(out);
  }
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
  const mount = (el, tpl) => { el.innerHTML = render(tpl); return el; };
  const debounce = (fn, ms = 300) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };

  /* ---------- API ---------- */
  async function api(path, opts = {}) {
    const { method = 'GET', body } = opts;
    const r = await fetch('/api' + path, {
      method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined,
    });
    let data = {};
    try { data = await r.json(); } catch (e) { /* empty */ }
    if (r.status === 401 && !location.pathname.startsWith('/login')) { location.href = '/login'; throw new Error('Please log in.'); }
    if (!r.ok) { const err = new Error(data.error || 'Something went wrong.'); err.data = data; err.status = r.status; throw err; }
    return data;
  }
  const qs = (o) => {
    const p = Object.entries(o).filter(([, v]) => v !== '' && v != null).map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`);
    return p.length ? '?' + p.join('&') : '';
  };

  /* ---------- formatting (all times are Philippine time, plain text) ---------- */
  const parse = (s) => { s = String(s); return new Date(s.length === 10 ? `${s}T00:00:00Z` : `${s.replace(' ', 'T')}Z`); };
  const fmtDate = (s, o) => new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', ...o }).format(parse(s));
  const dateShort = (s) => fmtDate(s, { weekday: 'short', month: 'short', day: 'numeric' });
  const dateLong = (s) => fmtDate(s, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
  const dateMid = (s) => fmtDate(s, { month: 'short', day: 'numeric', year: 'numeric' });
  function time12(s) {
    const t = String(s).length > 8 ? String(s).slice(11, 16) : String(s).slice(0, 5);
    let [h, m] = t.split(':').map(Number);
    const ap = h >= 12 ? 'PM' : 'AM';
    h = h % 12 || 12;
    return `${h}:${String(m).padStart(2, '0')} ${ap}`;
  }
  const hourLabel = (h) => `${h % 12 || 12} ${h >= 12 && h < 24 ? 'PM' : 'AM'}`;
  const dateTime = (s) => `${dateShort(s)}, ${time12(s)}`;
  const php = (n) => '₱' + Number(n).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const phpShort = (n) => '₱' + Number(n).toLocaleString('en-PH', { maximumFractionDigits: 2 });
  const msOf = (s) => parse(s).getTime();
  const addDays = (d, n) => new Date(parse(d).getTime() + n * 864e5).toISOString().slice(0, 10);
  const pluralize = (n, one, many) => `${n} ${n === 1 ? one : many || one + 's'}`;
  const manilaNow = () => new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 19).replace('T', ' ');
  const when = (s) => {
    const d = s.slice(0, 10), t = manilaNow().slice(0, 10);
    return d === t ? time12(s) : d === addDays(t, 1) ? `tomorrow ${time12(s)}` : `${dateShort(d)}, ${time12(s)}`;
  };
  const greeting = () => { const h = new Date().getHours(); return h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening'; };

  const RES_PILL = {
    awaiting_payment: ['amber', 'Awaiting payment'], payment_submitted: ['blue', 'Payment under review'],
    confirmed: ['blue', 'Confirmed'], checked_in: ['green', 'Checked in'], completed: ['green', 'Completed'],
    cancelled: ['', 'Cancelled'], no_show: ['red', 'No-show'], expired: ['', 'Expired'],
  };
  const resPill = (st) => html`<span class="pill ${RES_PILL[st][0]}">${RES_PILL[st][1]}</span>`;
  // Payment summary for a booking: what has been paid so far and what is left.
  const payPill = (r) => {
    if (['cancelled', 'expired'].includes(r.status)) return r.paid ? html`<span class="pill">Paid ${php(r.paid)}</span>` : html`<span class="muted">Nothing paid</span>`;
    if (r.status === 'awaiting_payment') return html`<span class="pill amber">Unpaid</span> ${php(r.total)}`;
    if (r.status === 'payment_submitted') return html`<span class="pill blue">Being checked</span> ${php(r.total)}`;
    if (r.paymentStatus === 'paid') return html`<span class="pill green">Paid</span> ${php(r.total)}`;
    if (r.paymentStatus === 'partial') return html`<span class="pill amber">Down payment paid</span> <span class="muted">${php(r.paid)} of ${php(r.total)}</span>`;
    return html`<span class="pill amber">Pending</span> ${php(r.total)}`;
  };
  const STATE_LABEL = { available: 'Available', occupied: 'Occupied', reserved: 'Reserved', maintenance: 'Maintenance' };

  const ball = () => html`<svg class="ball" viewBox="0 0 40 40" aria-hidden="true"><circle cx="20" cy="20" r="19" fill="#d5e93c" stroke="#1f5c43" stroke-width="2"/><g fill="#1f5c43"><circle cx="13" cy="14" r="2.4"/><circle cx="22" cy="11" r="2.4"/><circle cx="28" cy="18" r="2.4"/><circle cx="24" cy="27" r="2.4"/><circle cx="14" cy="26" r="2.4"/><circle cx="20" cy="19" r="2.4"/></g></svg>`;

  /* ---------- toast ---------- */
  function toast(msg, type = 'good') {
    let box = $('.toasts');
    if (!box) { box = document.createElement('div'); box.className = 'toasts'; box.setAttribute('role', 'status'); document.body.appendChild(box); }
    const t = document.createElement('div');
    t.className = `toast ${type}`;
    t.textContent = msg;
    box.appendChild(t);
    setTimeout(() => t.remove(), type === 'bad' ? 5200 : 3200);
  }

  /* ---------- modal ---------- */
  const stack = [];
  function modal(title, body, opts = {}) {
    const ov = document.createElement('div');
    ov.className = 'overlay';
    mount(ov, html`<div class="modal ${opts.wide ? 'wide' : ''}" role="dialog" aria-modal="true" aria-label="${title}">
      <div class="modal-head"><h2>${title}</h2><button class="modal-x" data-close type="button" aria-label="Close">×</button></div>
      <div class="modal-body">${body}</div></div>`);
    const close = () => { const i = stack.indexOf(handle); if (i >= 0) stack.splice(i, 1); ov.remove(); if (opts.onClose) opts.onClose(); };
    const handle = { el: ov, close, body: $('.modal-body', ov) };
    ov.addEventListener('mousedown', (e) => { if (e.target === ov) close(); });
    ov.addEventListener('click', (e) => { if (e.target.closest('[data-close]')) close(); });
    document.body.appendChild(ov);
    stack.push(handle);
    const first = $('input:not([readonly]), select, textarea', ov);
    if (first && !opts.noFocus) first.focus();
    if (opts.onMount) opts.onMount(handle);
    return handle;
  }
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && stack.length) stack[stack.length - 1].close(); });
  const closeAllModals = () => { while (stack.length) stack[stack.length - 1].close(); };

  function confirmDialog({ title = 'Are you sure?', message, confirmText = 'Confirm', cancelText = 'Keep unchanged', danger = false }) {
    return new Promise((resolve) => {
      let answered = false;
      const done = (v) => { if (!answered) { answered = true; resolve(v); } };
      const m = modal(title, html`<p>${message}</p>
        <div class="modal-foot"><button class="btn ghost" data-close type="button">${cancelText}</button>
        <button class="btn ${danger ? 'danger' : ''}" data-yes type="button">${confirmText}</button></div>`,
      { onClose: () => done(false), noFocus: true });
      $('[data-yes]', m.el).addEventListener('click', () => { done(true); m.close(); });
    });
  }

  /* ---------- global click actions: <button data-act="name"> ---------- */
  const A = {};
  document.addEventListener('click', async (e) => {
    const el = e.target.closest('[data-act]');
    if (!el || !A[el.dataset.act]) return;
    e.preventDefault();
    if (el.disabled || el.dataset.busy) return;
    el.dataset.busy = '1';
    try { await A[el.dataset.act](el, e); } catch (err) { toast(err.message || 'Something went wrong.', 'bad'); } finally { delete el.dataset.busy; }
  });

  /* ---------- polling + router ---------- */
  let polls = [];
  const poll = (fn, ms) => { polls.push(setInterval(() => { if (!document.hidden) fn().catch(() => {}); }, ms)); };
  const stopPolls = () => { polls.forEach(clearInterval); polls = []; };

  function router({ routes, def, outlet, onRoute }) {
    async function go() {
      stopPolls();
      const full = location.hash.replace(/^#\/?/, '') || def;
      const [path, query = ''] = full.split('?');
      const [name, ...rest] = path.split('/');
      const fn = routes[name] ? name : def;
      const params = Object.fromEntries(new URLSearchParams(query));
      if (onRoute) onRoute(fn, rest, params);
      window.scrollTo(0, 0);
      try { await routes[fn](outlet, rest, params); } catch (err) {
        mount(outlet, html`<div class="note bad">${err.message}</div>`);
      }
    }
    window.addEventListener('hashchange', go);
    return go();
  }

  function pager(p, label = 'items') {
    return html`<div class="pager"><span class="muted small">${p.total === 0 ? `No ${label}` : `Showing ${(p.page - 1) * p.pageSize + 1}-${Math.min(p.page * p.pageSize, p.total)} of ${p.total} ${label}`}</span>
      <span class="row"><button class="btn ghost sm" data-act="page" data-page="${p.page - 1}" ${p.page <= 1 ? 'disabled' : ''}>Previous</button>
      <span class="muted small">Page ${p.page} of ${p.pages}</span>
      <button class="btn ghost sm" data-act="page" data-page="${p.page + 1}" ${p.page >= p.pages ? 'disabled' : ''}>Next</button></span></div>`;
  }


  /* ---------- profile pictures ---------- */
  const initials = (u) => `${(u.firstName || '?')[0]}${(u.lastName || '')[0] || ''}`.toUpperCase();
  const avatar = (u, cls = '') => (u.avatarUrl
    ? html`<img class="avatar ${cls}" src="${u.avatarUrl}" alt="">`
    : html`<span class="avatar ${cls}" aria-hidden="true">${initials(u)}</span>`);

  /* ---------- images: checking, shrinking, cropping ---------- */
  const MAX_IMAGE = 5 * 1024 * 1024;
  function checkImage(file) {
    if (!/^image\/(jpeg|png|webp)$/.test(file.type)) throw new Error('Please choose a JPG, PNG or WEBP image.');
    if (file.size > MAX_IMAGE) throw new Error('That image is bigger than 5 MB. Please choose a smaller one.');
  }
  function loadImage(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('That image could not be opened.')); };
      img.src = url;
    });
  }
  // Screenshots and QR codes: keep them sharp but small enough to send quickly.
  async function shrinkImage(file, max = 1400) {
    checkImage(file);
    const img = await loadImage(file);
    const k = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement('canvas');
    c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);
    const g = c.getContext('2d');
    g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
    g.drawImage(img, 0, 0, c.width, c.height);
    return c.toDataURL('image/jpeg', 0.9);
  }
  // <input type="file" data-img="previewId"> turns the chosen file into input._img (a data URL) and shows a preview.
  document.addEventListener('change', async (e) => {
    const el = e.target;
    if (!(el instanceof HTMLInputElement) || el.type !== 'file' || !el.hasAttribute('data-img')) return;
    const prev = el.dataset.img ? document.getElementById(el.dataset.img) : null;
    el._img = null;
    if (prev) prev.innerHTML = '';
    const f = el.files && el.files[0];
    if (!f) return;
    try {
      el._img = await shrinkImage(f);
      if (prev) prev.innerHTML = `<img class="preview" src="${el._img}" alt="Chosen image">`;
    } catch (err) { el.value = ''; toast(err.message, 'bad'); }
  });
  const imgOf = (root, name) => { const el = root.querySelector(`input[type=file][name="${name}"]`); return (el && el._img) || null; };

  // Square crop (1:1) with drag and zoom. Resolves with a data URL, or null if cancelled.
  function cropImage(file, out = 512) {
    return new Promise(async (resolve) => {
      let img;
      try { checkImage(file); img = await loadImage(file); } catch (err) { toast(err.message, 'bad'); return resolve(null); }
      const VIEW = 280;
      const cover = Math.max(VIEW / img.naturalWidth, VIEW / img.naturalHeight);
      let zoom = 1, ox = 0, oy = 0, result = null;
      const m = modal('Adjust your photo', html`<div class="stack" style="text-align:center">
        <canvas id="cropCv" width="${VIEW}" height="${VIEW}" class="cropcv" aria-label="Drag to move the photo"></canvas>
        <label class="field"><span>Zoom</span><input type="range" id="cropZoom" min="1" max="3" step="0.01" value="1"></label>
        <p class="muted small">Drag the picture to position it. It is saved as a square and shown as a circle.</p>
        <div class="modal-foot"><button class="btn ghost" data-close type="button">Cancel</button><button class="btn" id="cropOk" type="button">Use this photo</button></div></div>`,
      { onClose: () => resolve(result), noFocus: true });
      const cv = $('#cropCv', m.el), g = cv.getContext('2d');
      const clamp = () => {
        const w = img.naturalWidth * cover * zoom, h = img.naturalHeight * cover * zoom;
        ox = Math.max(-(w - VIEW) / 2, Math.min((w - VIEW) / 2, ox));
        oy = Math.max(-(h - VIEW) / 2, Math.min((h - VIEW) / 2, oy));
      };
      const draw = () => {
        clamp();
        const w = img.naturalWidth * cover * zoom, h = img.naturalHeight * cover * zoom;
        g.clearRect(0, 0, VIEW, VIEW);
        g.drawImage(img, VIEW / 2 - w / 2 + ox, VIEW / 2 - h / 2 + oy, w, h);
        g.fillStyle = 'rgba(15,32,23,0.55)';
        g.beginPath(); g.rect(0, 0, VIEW, VIEW); g.arc(VIEW / 2, VIEW / 2, VIEW / 2 - 6, 0, Math.PI * 2, true); g.fill('evenodd');
        g.strokeStyle = '#fff'; g.lineWidth = 2; g.beginPath(); g.arc(VIEW / 2, VIEW / 2, VIEW / 2 - 6, 0, Math.PI * 2); g.stroke();
      };
      let drag = null;
      cv.addEventListener('pointerdown', (e) => { drag = { x: e.clientX, y: e.clientY, ox, oy }; cv.setPointerCapture(e.pointerId); });
      cv.addEventListener('pointermove', (e) => { if (!drag) return; ox = drag.ox + (e.clientX - drag.x); oy = drag.oy + (e.clientY - drag.y); draw(); });
      cv.addEventListener('pointerup', () => { drag = null; });
      $('#cropZoom', m.el).addEventListener('input', (e) => { zoom = Number(e.target.value); draw(); });
      $('#cropOk', m.el).addEventListener('click', () => {
        const o = document.createElement('canvas'); o.width = o.height = out;
        const k = out / VIEW, x = o.getContext('2d');
        const w = img.naturalWidth * cover * zoom * k, h = img.naturalHeight * cover * zoom * k;
        x.fillStyle = '#fff'; x.fillRect(0, 0, out, out);
        x.drawImage(img, out / 2 - w / 2 + ox * k, out / 2 - h / 2 + oy * k, w, h);
        result = o.toDataURL('image/jpeg', 0.9);
        m.close();
      });
      draw();
    });
  }

  /* ---------- receipts: drawn on a canvas so they can be saved as a .jpg ---------- */
  async function drawReceipt(rc) {
    if (document.fonts && document.fonts.ready) { try { await document.fonts.ready; } catch (e) { /* fine */ } }
    const W = 760, PAD = 52, S = 2;
    const cv = document.createElement('canvas');
    cv.width = W * S; cv.height = 2400 * S;
    const g = cv.getContext('2d');
    g.scale(S, S);
    const FONT = '"Figtree","Segoe UI",system-ui,sans-serif', HEAD = '"Bricolage Grotesque","Trebuchet MS",sans-serif';
    g.fillStyle = '#fff'; g.fillRect(0, 0, W, 2400);
    g.fillStyle = '#1f5c43'; g.fillRect(0, 0, W, 96);
    g.fillStyle = '#d5e93c'; g.beginPath(); g.arc(PAD + 18, 48, 18, 0, Math.PI * 2); g.fill();
    g.fillStyle = '#fff'; g.font = `700 30px ${HEAD}`; g.textBaseline = 'middle';
    g.fillText(rc.facility.name || 'DinkSpot', PAD + 48, 48);
    let y = 96 + 52;
    g.textBaseline = 'alphabetic';
    g.fillStyle = '#14251c'; g.font = `700 34px ${HEAD}`; g.fillText(rc.title, PAD, y); y += 34;
    g.fillStyle = '#5b6d61'; g.font = `600 20px ${FONT}`;
    g.fillText(`${rc.number}   |   ${dateMid(rc.date)}, ${time12(rc.date)}`, PAD, y); y += 22;
    const rule = () => { g.strokeStyle = '#dbe4dc'; g.lineWidth = 1.5; g.beginPath(); g.moveTo(PAD, y); g.lineTo(W - PAD, y); g.stroke(); y += 30; };
    y += 10; rule();
    const wrapText = (text, max) => {
      const words = String(text).split(' '), lines = []; let line = '';
      words.forEach((w) => { const t = line ? `${line} ${w}` : w; if (g.measureText(t).width > max && line) { lines.push(line); line = w; } else line = t; });
      if (line) lines.push(line);
      return lines;
    };
    const row = (label, value, bold) => {
      g.font = `600 20px ${FONT}`; g.fillStyle = '#5b6d61'; g.fillText(label, PAD, y);
      g.font = `${bold ? 700 : 600} 21px ${FONT}`; g.fillStyle = '#14251c';
      const lines = wrapText(value, W - PAD * 2 - 190);
      lines.forEach((ln, i) => { g.textAlign = 'right'; g.fillText(ln, W - PAD, y + i * 27); g.textAlign = 'left'; });
      y += Math.max(1, lines.length) * 27 + 12;
    };
    row('Customer', rc.customer);
    rc.lines.forEach((l) => row(l.label, l.value));
    y += 4; rule();
    g.fillStyle = '#5b6d61'; g.font = `600 20px ${FONT}`; g.fillText(rc.kind === 'refund' ? 'Amount refunded' : 'Amount received', PAD, y);
    y += 56; g.fillStyle = '#1f5c43'; g.font = `800 56px ${HEAD}`; g.fillText(php(rc.amount), PAD, y); y += 38;
    row(rc.kind === 'refund' ? 'Sent to' : 'Paid by', rc.method);
    if (rc.handledBy) row(rc.kind === 'refund' ? 'Sent by' : 'Received by', rc.handledBy);
    if (rc.summary) {
      y += 2; rule();
      row('Booking total', php(rc.summary.total)); row('Paid so far', php(rc.summary.paid));
      row('Balance to pay at the facility', php(rc.summary.balance), true);
    }
    y += 6; rule();
    g.fillStyle = '#5b6d61'; g.font = `500 17px ${FONT}`;
    const foot = rc.kind === 'refund' ? 'Keep this receipt as proof that your refund was sent.' : 'Please show this receipt at the front desk. Thank you for playing at DinkSpot!';
    wrapText(foot, W - PAD * 2).forEach((ln) => { g.fillText(ln, PAD, y); y += 24; });
    y += 28;
    const out = document.createElement('canvas');
    out.width = W * S; out.height = Math.ceil(y * S);
    out.getContext('2d').drawImage(cv, 0, 0);
    return out;
  }
  // Opens a receipt in a pop-up with a "Download .jpg" button. `path` is the receipt API path.
  async function showReceipt(path) {
    const { receipt } = await api(path);
    const cv = await drawReceipt(receipt);
    const url = cv.toDataURL('image/jpeg', 0.92);
    const file = `${receipt.number}.jpg`;
    const m = modal(receipt.title, html`<div class="stack"><img class="receipt-img" src="${url}" alt="${receipt.title} ${receipt.number}">
      <div class="modal-foot"><button class="btn ghost" data-close type="button">Close</button><button class="btn" id="dlRc" type="button">Download .jpg</button></div></div>`, { noFocus: true });
    $('#dlRc', m.el).addEventListener('click', () => {
      const a = document.createElement('a'); a.href = url; a.download = file; document.body.appendChild(a); a.click(); a.remove();
      toast(`Saved ${file}`);
    });
  }
  // Large view of a payment QR code or a receipt screenshot.
  const viewImage = (src, title = 'Image') => modal(title, html`<img class="receipt-img" src="${src}" alt="${title}"><div class="modal-foot"><button class="btn ghost" data-close type="button">Close</button></div>`, { noFocus: true });
  // Time left until a moment, like "12:34".
  const countdown = (until, nowMs) => {
    const s = Math.max(0, Math.ceil((msOf(until) - nowMs) / 1000));
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  };

  A.logout = async () => { await api('/auth/logout', { method: 'POST' }); location.href = '/login'; };

  window.DS = {
    esc, raw, html, render, $, $$, mount, debounce, api, qs, parse, dateShort, dateLong, dateMid, time12, hourLabel, dateTime, php, phpShort,
    msOf, addDays, pluralize, greeting, manilaNow, when, resPill, payPill, STATE_LABEL, ball, toast, modal, closeAllModals, confirmDialog, A, poll, stopPolls, router, pager,
    initials, avatar, shrinkImage, cropImage, imgOf, drawReceipt, showReceipt, viewImage, countdown,
  };
})();
