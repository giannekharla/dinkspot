// DinkSpot player app: dashboard, reservation flow, payment, My Bookings pop-out, notifications, profile.
(function () {
  const { html, mount, $, $$, api, A, toast, modal, confirmDialog, poll, router, qs, avatar, showReceipt, viewImage, imgOf } = DS;
  const { dateShort, dateLong, dateMid, dateTime, time12, hourLabel, php, phpShort, resPill, payPill, msOf, addDays } = DS;
  const view = $('#view');
  let me = null;
  let cfg = null;
  const state = { date: null, hour: null, courtId: null, pending: null, notifFilter: 'all', bookTab: 'upcoming', calMonth: null, hl: null };

  const plural = (n, a, b) => `${n} ${n === 1 ? a : b || a + 's'}`;
  const R = () => cfg.rules;
  // Down payment, worked out the same way the server does it.
  const downOf = (total) => Math.min(total, Math.ceil((total * R().downPaymentPercent) / 100));

  /* ================= header: avatar menu ================= */
  function paintWho() {
    mount($('#whoAvatar'), avatar(me, 'xs'));
    $('#whoName').textContent = me.firstName;
    $('#popName').textContent = `${me.firstName} ${me.lastName}`;
    $('#popUser').textContent = `@${me.username}`;
  }
  function closeUserMenu() { $('#userPop').classList.add('hidden'); $('#userBtn').setAttribute('aria-expanded', 'false'); }
  A.usermenu = () => {
    const open = $('#userPop').classList.toggle('hidden') === false;
    $('#userBtn').setAttribute('aria-expanded', String(open));
  };
  document.addEventListener('click', (e) => { if (!e.target.closest('#userMenu') || e.target.closest('#userPop a, #userPop button')) closeUserMenu(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeUserMenu(); });

  /* ================= dashboard ================= */
  const statsHtml = (d) => html`
    <div class="stats">
      <div class="stat"><div class="label">Available courts</div><div class="value">${d.available} / ${d.total}</div>
        <div class="sub">${d.available ? d.availableNames.join(', ') + (d.available === 1 ? ' is free now' : ' are free now') : 'No court is free right now'}</div></div>
      <div class="stat"><div class="label">Occupied courts</div><div class="value">${d.occupied} / ${d.total}</div>
        <div class="sub">${d.nextEnd ? `Next session ends at ${time12(d.nextEnd)}` : 'No sessions in progress'}</div></div>
      <div class="stat"><div class="label">Today's opening hours</div>
        <div class="value">${d.hours ? `${time12(d.hours.open)} to ${time12(d.hours.close)}` : 'Closed'}</div>
        <div class="sub">${d.hours ? `Last booking starts at ${hourLabel(d.hours.lastStartHour)}` : 'See you tomorrow'}</div></div>
    </div>
    ${d.nextBooking && html`<div class="card section row between">
      <div><h3>Your next booking</h3><p class="muted">${d.nextBooking.courtName}, ${dateShort(d.nextBooking.startAt)}, ${time12(d.nextBooking.startAt)} to ${time12(d.nextBooking.endAt)} (${d.nextBooking.code})</p></div>
      <button class="btn ghost sm" data-act="openbookings" data-id="${d.nextBooking.id}">View my bookings</button></div>`}`;

  async function dashboard() {
    const d = await api('/player/dashboard');
    mount(view, html`
      ${d.needsPayment.map((b) => html`<div class="note warn row between" style="margin-bottom:12px">
        <span><b>${b.code}</b> is waiting for your ${php(b.dueNow)} payment. Your slot is held until <b>${time12(b.holdUntil)}</b>.</span>
        <a class="btn sm" href="#/pay/${b.id}">Pay now</a></div>`)}
      ${d.underReview ? html`<div class="note" style="margin-bottom:12px">Staff are checking ${plural(d.underReview, 'payment')}. You'll get a notification once it is confirmed.</div>` : ''}
      <section class="hero"><h1>${DS.greeting()}, ${d.firstName}.</h1>
        <p>Reserve a court ahead of time and pay online. Walk-in groups are handled by our front desk.</p></section>
      <div class="hero-actions">
        <div class="card"><h2>Reserve your court</h2>
          <p>Pick a day, a start time and a court. Pay a ${R().downPaymentPercent}% down payment or the full price online to lock in your hour.</p>
          <a class="btn" href="#/reserve">Book a Court</a></div>
        <div class="card"><h2>Here for a walk-in game?</h2>
          <p>Walk-ins are added to the queue by our front desk. Just let the staff know your group size when you arrive.</p>
          <button class="btn ghost" data-act="openbookings">My Bookings</button></div>
      </div>
      <div class="section" id="dashStats">${statsHtml(d)}</div>`);
    poll(async () => { mount($('#dashStats'), statsHtml(await api('/player/dashboard'))); }, 10000);
  }

  /* ================= reservation: date, time, court ================= */
  let grid = null;
  const todayStr = () => (grid ? grid.today : DS.manilaNow().slice(0, 10));
  const maxDateStr = () => (grid ? grid.maxDate : addDays(todayStr(), R().horizonDays));
  const dowOf = (d) => new Date(`${d}T00:00:00Z`).getUTCDay();
  const dayClosed = (d) => !!(cfg.hours[dowOf(d)] || {}).closed;

  function calendarHtml() {
    const [y, m] = state.calMonth.split('-').map(Number);
    const first = new Date(Date.UTC(y, m - 1, 1));
    const lead = first.getUTCDay();
    const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
    const today = todayStr(), max = maxDateStr();
    const prev = `${m === 1 ? y - 1 : y}-${String(m === 1 ? 12 : m - 1).padStart(2, '0')}`;
    const next = `${m === 12 ? y + 1 : y}-${String(m === 12 ? 1 : m + 1).padStart(2, '0')}`;
    const title = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', month: 'long', year: 'numeric' }).format(first);
    return html`<div class="cal">
      <div class="cal-head"><button class="btn ghost sm" data-act="calmonth" data-m="${prev}" ${prev < today.slice(0, 7) ? 'disabled' : ''} aria-label="Previous month">‹</button>
        <b>${title}</b>
        <button class="btn ghost sm" data-act="calmonth" data-m="${next}" ${next > max.slice(0, 7) ? 'disabled' : ''} aria-label="Next month">›</button></div>
      <div class="cal-grid">${['S', 'M', 'T', 'W', 'T', 'F', 'S'].map((d) => html`<span class="dow">${d}</span>`)}
        ${Array.from({ length: lead }, () => html`<span></span>`)}
        ${Array.from({ length: days }, (_, i) => {
    const d = `${state.calMonth}-${String(i + 1).padStart(2, '0')}`;
    const off = d < today || d > max || dayClosed(d);
    return html`<button class="cal-day ${d === today ? 'today' : ''} ${d === state.date ? 'on' : ''}" data-act="calpick" data-d="${d}" ${off ? 'disabled' : ''} aria-label="${dateLong(d)}">${i + 1}</button>`;
  })}</div></div>`;
  }

  const slotAt = (c, hour) => c.slots.find((s) => s.hour === hour);

  function timesHtml() {
    if (!grid) return html`<p class="muted">Loading...</p>`;
    if (grid.closed) return html`<p class="muted">The facility is closed on this day. Pick another date.</p>`;
    return html`<div class="chips">${grid.hours.map((h) => {
      const free = grid.courts.map((c) => slotAt(c, h)).filter((s) => s && s.state === 'available');
      const from = free.length ? Math.min(...free.map((s) => s.price)) : null;
      return html`<button class="chip ${state.hour === h ? 'on' : ''}" data-act="timepick" data-h="${h}" ${free.length ? '' : 'disabled'}>${hourLabel(h)}<small>${free.length ? `from ${phpShort(from)}` : 'Full'}</small></button>`;
    })}</div>`;
  }

  const reasonOf = { reserved: 'Already reserved', occupied: 'In use', maintenance: 'Under maintenance', past: 'Not available', locked: 'Not open yet' };
  function courtsHtml() {
    if (!grid || grid.closed) return html`<p class="muted">Choose a date and start time first.</p>`;
    if (state.hour == null) return html`<p class="muted">Pick a start time to see which courts are open.</p>`;
    if (!grid.courts.length) return html`<p class="muted">No courts are open for booking yet.</p>`;
    return html`<div class="court-list">${grid.courts.map((c) => {
      const s = slotAt(c, state.hour);
      const ok = s && s.state === 'available';
      return html`<button class="court-row ${state.courtId === c.id ? 'on' : ''}" data-act="courtpick" data-c="${c.id}" ${ok ? '' : 'disabled'}>
        <span><b>${c.name}</b><small>${ok ? `Up to ${c.capacity} players` : reasonOf[s ? s.state : 'past']}</small>${c.notes ? html`<small class="court-note">${c.notes}</small>` : ''}</span>
        <span class="price">${ok ? phpShort(s.price) : ''}</span></button>`;
    })}</div>`;
  }

  function selectedHtml() {
    const c = grid && state.courtId ? grid.courts.find((x) => x.id === state.courtId) : null;
    const s = c && state.hour != null ? slotAt(c, state.hour) : null;
    const ready = !!(c && s && s.state === 'available');
    return html`<h2>Selected slot</h2>
      <dl class="kv" style="margin:12px 0">
        <dt>Date</dt><dd>${state.date ? dateLong(state.date) : 'Not chosen'}</dd>
        <dt>Start time</dt><dd>${state.hour != null ? hourLabel(state.hour) : 'Not chosen'}</dd>
        <dt>Court</dt><dd>${c ? c.name : 'Not chosen'}</dd>
        ${c && c.notes ? html`<dt>Court notes</dt><dd>${c.notes}</dd>` : ''}
        <dt>Price</dt><dd>${ready ? `${php(s.price)} for 1 hour` : '-'}</dd></dl>
      ${ready ? '' : html`<p class="muted small" style="margin-bottom:12px">Choose a date, a start time and a court to continue.</p>`}
      <button class="btn block" data-act="toreview" ${ready ? '' : 'disabled'}>Continue</button>`;
  }

  function paintPicker() {
    mount($('#cal'), calendarHtml());
    mount($('#times'), timesHtml());
    mount($('#courts'), courtsHtml());
    mount($('#selected'), selectedHtml());
  }

  async function loadGrid(date) {
    grid = await api('/player/courts/availability' + qs({ date }));
    state.date = grid.date;
    // keep the picks only while they are still open
    if (state.hour != null && !(grid.courts.some((c) => { const s = slotAt(c, state.hour); return s && s.state === 'available'; }))) { state.hour = null; state.courtId = null; }
    if (state.courtId) {
      const c = grid.courts.find((x) => x.id === state.courtId), s = c && slotAt(c, state.hour);
      if (!s || s.state !== 'available') state.courtId = null;
    }
    paintPicker();
  }

  async function reserve(v, rest) {
    if (rest[0] === 'review') return review();
    state.calMonth = (state.date || DS.manilaNow().slice(0, 10)).slice(0, 7);
    mount(view, html`
      <div class="page-head"><div><h1>Reserve a court</h1><p>Pick a date, a start time and a court. You pay online to lock in your hour.</p></div></div>
      <p class="steps"><b>1 Date</b><span>2 Time</span><span>3 Court</span><span>4 Review</span><span>5 Pay</span></p>
      <div class="grid2">
        <div class="stack">
          <div class="card"><h2>1. Choose a date</h2><div style="margin-top:12px" id="cal"></div></div>
          <div class="card"><h2>2. Choose a start time</h2><div style="margin-top:12px" id="times"></div></div>
          <div class="card"><h2>3. Choose a court</h2><div style="margin-top:12px" id="courts"></div></div>
        </div>
        <div class="card sticky-sum" id="selected"></div>
      </div>`);
    paintPicker();
    await loadGrid(state.date || undefined);
    poll(() => loadGrid(state.date), 20000);
  }

  A.calmonth = (el) => { state.calMonth = el.dataset.m; paintPicker(); };
  A.calpick = async (el) => { state.date = el.dataset.d; state.hour = null; state.courtId = null; await loadGrid(state.date); };
  A.timepick = (el) => { state.hour = +el.dataset.h; state.courtId = null; paintPicker(); };
  A.courtpick = (el) => { state.courtId = +el.dataset.c; paintPicker(); };
  A.toreview = () => {
    const c = grid.courts.find((x) => x.id === state.courtId);
    const run = [];
    for (const slot of c.slots.filter((x) => x.hour >= state.hour)) {
      if (slot.state !== 'available' || slot.hour !== state.hour + run.length) break;
      run.push(slot);
    }
    state.pending = {
      courtId: c.id, courtName: c.name, courtNotes: c.notes || '', capacity: c.capacity, date: grid.date, hour: state.hour,
      prices: run.map((x) => ({ hour: x.hour, price: x.price })), maxDur: Math.max(1, Math.min(grid.maxBookingHours, run.length)), duration: 1, plan: 'down',
    };
    location.hash = '#/reserve/review';
  };

  /* ================= reservation: review ================= */
  function review() {
    const p = state.pending;
    if (!p) { location.hash = '#/reserve'; return; }
    const paint = () => {
      const prices = p.prices.slice(0, p.duration);
      const total = prices.reduce((a, b) => a + b.price, 0);
      const down = downOf(total);
      const r = R();
      mount(view, html`
        <div class="page-head"><div><h1>Review your booking</h1><p>Check the details, choose how to pay, then send your payment.</p></div></div>
        <p class="steps"><span>1 Date</span><span>2 Time</span><span>3 Court</span><b>4 Review</b><span>5 Pay</span></p>
        <div class="grid2">
          <div class="card stack"><h2>Reservation details</h2>
            <dl class="kv"><dt>Facility</dt><dd>${cfg.facility.name}</dd><dt>Court</dt><dd>${p.courtName}</dd>${p.courtNotes ? html`<dt>Court notes</dt><dd>${p.courtNotes}</dd>` : ''}<dt>Date</dt><dd>${dateLong(p.date)}</dd>
              <dt>Time</dt><dd>${hourLabel(p.hour)} to ${hourLabel(p.hour + p.duration)}</dd></dl>
            ${p.maxDur > 1 ? html`<label class="field"><span>Length</span><select id="dur">${Array.from({ length: p.maxDur }, (_, i) => html`<option value="${i + 1}" ${p.duration === i + 1 ? 'selected' : ''}>${plural(i + 1, 'hour')}</option>`)}</select></label>` : html`<p class="muted small">Bookings are 1 hour long.</p>`}
            <a href="#/reserve">Change slot</a>
          </div>
          <div class="card stack"><h2>How would you like to pay?</h2>
            <label class="opt"><input type="radio" name="plan" value="down" ${p.plan === 'down' ? 'checked' : ''}><span class="grow"><b>Down payment: ${php(down)} now</b>
              <span class="muted">${r.downPaymentPercent}% now. The remaining ${php(total - down)} is paid at the facility. Down payments are not refundable.</span></span></label>
            <label class="opt"><input type="radio" name="plan" value="full" ${p.plan === 'full' ? 'checked' : ''}><span class="grow"><b>Full payment: ${php(total)} now</b>
              <span class="muted">Nothing left to pay at the facility.</span></span></label>
            <div class="row between" style="border-top:1px solid var(--line);padding-top:10px"><b>Court total</b><b style="font-size:1.3rem">${php(total)}</b></div>
            <div class="note"><b>Good to know</b>
              <ul style="margin:6px 0 0;padding-left:18px">
                <li>Your slot is held for <b>${r.holdMinutes} minutes</b> while you pay.</li>
                <li>Cancelling is free. A full payment is refunded <b>${r.refundPercent}%</b> if you cancel at least <b>${plural(r.refundCutoffHours, 'hour')}</b> before the start, and not after.</li>
                <li>Down payments are never refunded.</li></ul></div>
            <label class="check"><input type="checkbox" id="agree"><span>I understand the payment and refund rules.</span></label>
            <div id="err" class="form-error hidden" role="alert"></div>
            <button class="btn block" id="confirm" data-act="confirm" disabled>Continue to payment</button>
          </div>
        </div>`);
      const dur = $('#dur');
      if (dur) dur.addEventListener('change', (e) => { p.duration = +e.target.value; paint(); });
      $$('input[name=plan]').forEach((i) => i.addEventListener('change', (e) => { p.plan = e.target.value; }));
      $('#agree').addEventListener('change', (e) => { $('#confirm').disabled = !e.target.checked; });
    };
    paint();
  }

  A.confirm = async () => {
    const p = state.pending;
    const err = $('#err');
    err.classList.add('hidden');
    try {
      const out = await api('/player/reservations', { method: 'POST', body: { courtId: p.courtId, date: p.date, hour: p.hour, duration: p.duration, plan: p.plan } });
      state.pending = null; state.hour = null; state.courtId = null;
      location.hash = `#/pay/${out.reservation.id}`;
    } catch (e) {
      err.innerHTML = DS.render(html`${e.message} <a href="#/reserve">Choose another slot</a>`);
      err.classList.remove('hidden');
    }
  };

  /* ================= payment page ================= */
  async function pay(v, rest) {
    const id = Number(rest[0]);
    let r = null, methods = [], skew = 0;
    const load = async () => {
      const out = await api(`/player/reservations/${id}`);
      skew = out.now ? msOf(out.now) - Date.now() : msOf(DS.manilaNow()) - Date.now();
      return out.reservation;
    };
    r = await load();
    methods = (await api('/player/payment-methods')).methods;
    let shown = '';

    const summary = (b) => html`<dl class="kv">
      <dt>Reference</dt><dd>${b.code}${b.parentCode ? html` <span class="muted">(extra hour after ${b.parentCode})</span>` : ''}</dd>
      <dt>Court</dt><dd>${b.courtName}</dd>${b.courtNotes ? html`<dt>Court notes</dt><dd>${b.courtNotes}</dd>` : ''}<dt>Date</dt><dd>${dateLong(b.startAt)}</dd>
      <dt>Time</dt><dd>${time12(b.startAt)} to ${time12(b.endAt)}</dd>
      <dt>Court total</dt><dd>${php(b.total)}</dd></dl>`;

    const draw = () => {
      shown = `${r.status}:${r.payments.length}:${r.payments.map((p) => p.status).join(',')}`;
      if (r.status === 'awaiting_payment') {
        mount(view, html`
          <div class="page-head"><div><h1>Pay to reserve your court</h1><p>Send your payment, then upload a screenshot of the receipt.</p></div></div>
          <p class="steps"><span>1 Date</span><span>2 Time</span><span>3 Court</span><span>4 Review</span><b>5 Pay</b></p>
          ${r.rejectedNote ? html`<div class="note bad" style="margin-bottom:14px"><b>Your last receipt was not accepted.</b> ${r.rejectedNote}. Please send a new one.</div>` : ''}
          <div class="grid2">
            <div class="card stack"><h2>Your booking</h2>${summary(r)}<hr class="divider" style="margin:6px 0">
              <div><span class="muted">${r.plan === 'down' ? `Down payment (${R().downPaymentPercent}%)` : 'Full payment'} to send now</span><div class="big-amt" style="margin-top:4px">${php(r.dueNow)}</div>
                ${r.plan === 'down' ? html`<p class="muted small" style="margin-top:6px">Remaining ${php(r.total - r.dueNow)} is paid at the facility.</p>` : ''}</div>
              <div class="note warn"><b>Slot held for you.</b> Send your receipt within <span class="timer" id="holdTimer">...</span> or the slot goes back to other players.</div>
              <button class="linkbtn danger" data-act="paycancel" data-id="${r.id}" style="text-align:left">Cancel this booking</button></div>
            <form class="card stack" data-submit="pay"><h2>Send your payment</h2>
              ${methods.length ? methods.map((m, i) => html`<label class="opt"><input type="radio" name="methodId" value="${m.id}" ${i === 0 ? 'checked' : ''}>
                <span class="grow method">${m.qrUrl ? html`<img class="qr" src="${m.qrUrl}" alt="${m.name} QR code" data-act="zoom" data-src="${m.qrUrl}" data-title="${m.name} QR code">` : ''}
                <span><b>${m.name}</b><span class="muted" style="white-space:pre-line">${m.details}</span></span></span></label>`)
    : html`<div class="note bad">The facility has no payment method set up right now. Please ask the front desk.</div>`}
              <label class="field"><span>Screenshot of your payment receipt</span><input type="file" name="proof" accept="image/jpeg,image/png,image/webp" data-img="proofPrev" required></label>
              <div id="proofPrev"></div>
              <label class="field"><span>Reference number or note (optional)</span><input name="note" maxlength="200" placeholder="e.g. last 4 digits of the reference no."></label>
              <button class="btn block" type="submit" ${methods.length ? '' : 'disabled'}>I've paid, send receipt</button>
              <p class="muted small">Staff will check your receipt and confirm your booking. Pay exactly ${php(r.dueNow)}.</p></form>
          </div>`);
        tick();
      } else if (r.status === 'payment_submitted') {
        const p = r.payments.find((x) => x.status === 'submitted');
        mount(view, html`
          <div class="page-head"><div><h1>Receipt sent</h1><p>Thanks! Staff are checking your payment now.</p></div></div>
          <p class="steps"><span>1 Date</span><span>2 Time</span><span>3 Court</span><span>4 Review</span><b>5 Pay</b></p>
          <div class="note" style="margin-bottom:14px"><b>Waiting for staff to confirm.</b> Your court is held for you. You'll get a notification as soon as it is confirmed, and this page updates by itself.</div>
          <div class="grid2"><div class="card stack"><h2>Your booking</h2>${summary(r)}</div>
            <div class="card stack"><h2>Your payment</h2>
              <p><span class="muted">${p ? p.kindLabel : 'Payment'}</span><br><b style="font-size:1.4rem">${php(p ? p.amount : r.dueNow)}</b> <span class="muted">via ${p ? p.method : ''}</span></p>
              ${p && p.proofUrl ? html`<img class="thumb" style="width:90px;height:90px" src="${p.proofUrl}" alt="Your receipt" data-act="zoom" data-src="${p.proofUrl}" data-title="Your receipt screenshot">` : ''}
              <div class="row"><a class="btn ghost sm" href="#/dashboard">Back to dashboard</a>
                <button class="btn ghost sm" data-act="openbookings" data-id="${r.id}">My Bookings</button>
                <button class="btn ghost sm" data-act="bproblem" data-id="${r.id}">Report a problem</button></div></div></div>`);
      } else if (['confirmed', 'checked_in', 'completed'].includes(r.status)) {
        const arrive = (() => { const m = r.startAt.slice(11, 16).split(':').map(Number); const t = m[0] * 60 + m[1] - 10; return time12(`${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`); })();
        mount(view, html`
          <div class="page-head"><div><h1>You're booked, ${me.firstName}!</h1><p>Your payment was confirmed and your court is reserved.</p></div></div>
          <div class="note good" style="margin-bottom:16px"><b>Booking confirmed, ${r.code}.</b> ${r.paymentStatus === 'paid' ? 'Paid in full.' : `Balance to pay at the facility: ${php(r.balance)}.`}</div>
          <div class="grid2"><div class="card stack"><h2>${r.courtName}</h2>${summary(r)}
              <div class="row">${resPill(r.status)} ${payPill(r)}</div></div>
            <div class="card stack"><h2>Ready to play</h2>
              <p>Arrive by <b>${arrive}</b> and check in at reception with your booking reference.</p>
              ${r.payments.filter((p) => p.status === 'confirmed').map((p) => html`<button class="btn ghost" data-act="receipt" data-id="${p.id}">Download ${p.kindLabel.toLowerCase()} receipt (.jpg)</button>`)}
              <button class="btn" data-act="openbookings" data-id="${r.id}">Go to My Bookings</button><a href="#/dashboard">Back to dashboard</a></div></div>`);
      } else {
        mount(view, html`<div class="page-head"><div><h1>This booking is closed</h1></div></div>
          <div class="note bad">${r.status === 'expired' ? 'We did not receive a payment in time, so the slot was released.' : 'This booking was cancelled.'}</div>
          <div class="row section"><a class="btn" href="#/reserve">Book a court</a><button class="btn ghost" data-act="openbookings" data-id="${r.id}">My Bookings</button></div>`);
      }
    };
    const tick = () => {
      const el = $('#holdTimer');
      if (!el || !r.holdUntil) return;
      el.textContent = DS.countdown(r.holdUntil, Date.now() + skew);
    };
    draw();
    poll(async () => { tick(); }, 1000);
    poll(async () => {
      const fresh = await load();
      const key = `${fresh.status}:${fresh.payments.length}:${fresh.payments.map((p) => p.status).join(',')}`;
      r = fresh;
      // Do not redraw while the player is filling in the form.
      if (key !== shown) draw();
    }, 5000);
  }
  A.paycancel = async (el) => {
    if (!(await confirmDialog({ title: 'Cancel this booking?', message: 'The slot will be released. You have not paid anything yet.', confirmText: 'Cancel booking', cancelText: 'Keep it', danger: true }))) return;
    await api(`/player/reservations/${el.dataset.id}/cancel`, { method: 'POST' });
    toast('Booking cancelled.');
    location.hash = '#/dashboard';
  };
  A.zoom = (el) => { viewImage(el.dataset.src, el.dataset.title); };
  A.receipt = (el) => showReceipt(`/player/receipts/payment/${el.dataset.id}`);
  A.refundreceipt = (el) => showReceipt(`/player/receipts/refund/${el.dataset.id}`);

  /* ================= My Bookings pop-out ================= */
  let bkData = null, bkTimer = null, bkExt = {};
  const bkEl = () => $('#bkOv');

  function closeDrawer() {
    clearInterval(bkTimer); bkTimer = null;
    const ov = bkEl();
    if (ov) ov.remove();
    if (location.hash === '#/bookings') location.hash = '#/dashboard';
  }
  async function openBookings(highlightId) {
    closeDrawer();
    DS.closeAllModals();
    const ov = document.createElement('div');
    ov.className = 'drawer-ov'; ov.id = 'bkOv';
    ov.innerHTML = '<aside class="drawer" role="dialog" aria-modal="true" aria-label="My Bookings"><div id="bkBody"></div></aside>';
    document.body.appendChild(ov);
    ov.addEventListener('mousedown', (e) => { if (e.target === ov) closeDrawer(); });
    state.hl = highlightId || null;
    await drawBookings();
    bkTimer = setInterval(() => { if (!document.hidden) drawBookings().catch(() => {}); }, 15000);
  }
  A.openbookings = (el) => { const id = el && el.dataset ? Number(el.dataset.id) : 0; return openBookings(id || null); };
  A.closedrawer = () => closeDrawer();
  A.go = (el) => { closeDrawer(); location.hash = el.dataset.to; };
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && bkEl() && !$('.overlay')) closeDrawer(); });

  function refundLines(r) {
    return r.refunds.map((f) => html`<div class="note ${f.status === 'sent' ? 'good' : 'warn'}" style="margin-top:10px">
      ${f.status === 'sent' ? html`<b>Refund sent: ${php(f.amount)}</b> to ${f.method}. ` : html`<b>Refund on its way: ${php(f.amount)}.</b> Staff will send it to your saved payment method${bkData && bkData.hasMethod ? '' : ' (you have none saved yet; add one in your Profile)'}. `}
      ${f.status === 'sent' ? html`<button class="linkbtn" data-act="refundreceipt" data-id="${f.id}">Refund receipt</button>` : ''}</div>`);
  }

  function bkCard(r) {
    const ext = bkExt[r.id];
    const confirmedPays = r.payments.filter((p) => p.status === 'confirmed');
    const open = r.issues.find((i) => i.status === 'under_review');
    return html`<div class="bk ${state.hl === r.id ? 'hl' : ''}" data-bk="${r.id}">
      <div class="bk-top"><div><h3>${r.courtName} <span class="muted">${r.code}</span></h3>
        <p class="muted">${dateShort(r.startAt)}, ${time12(r.startAt)} to ${time12(r.endAt)}${r.parentCode ? ` (extra hour after ${r.parentCode})` : ''}</p></div>${resPill(r.status)}</div>
      <div style="margin-top:8px">${payPill(r)}</div>
      ${r.status === 'awaiting_payment' ? html`<div class="note warn" style="margin-top:10px">${r.rejectedNote ? html`<b>Receipt not accepted:</b> ${r.rejectedNote}. ` : ''}Send ${php(r.dueNow)} before <b>${time12(r.holdUntil)}</b> to keep this slot.</div>` : ''}
      ${r.status === 'payment_submitted' ? html`<div class="note" style="margin-top:10px">Staff are checking your receipt. You'll be notified when it is confirmed.</div>` : ''}
      ${['confirmed', 'checked_in'].includes(r.status) && r.balance > 0 ? html`<div class="note" style="margin-top:10px">Balance to pay at the facility: <b>${php(r.balance)}</b></div>` : ''}
      ${r.status === 'confirmed' ? html`<p class="muted small" style="margin-top:8px">${r.payments.some((p) => p.kind === 'full' && p.status === 'confirmed')
    ? (r.beforeCutoff ? `Cancel before ${dateTime(r.refundCutoffAt)} to get ${R().refundPercent}% of your full payment back.` : 'The refund cutoff has passed. A full payment is no longer refundable.')
    : 'Your down payment is not refundable if you cancel.'}</p>` : ''}
      ${r.status === 'checked_in' && ext ? html`<div class="note ${ext.allowed ? 'good' : ''}" style="margin-top:10px">
        ${ext.allowed ? html`Want more court time? Add 1 hour (${time12(ext.startAt)} to ${time12(ext.endAt)}) for <b>${php(ext.price)}</b>.` : html`<b>Extra time isn't available.</b> ${ext.reason}`}</div>` : ''}
      ${['cancelled', 'expired'].includes(r.status) ? html`${r.cancelNote ? html`<p class="muted small" style="margin-top:8px">${r.cancelNote}</p>` : ''}${refundLines(r)}` : ''}
      ${open ? html`<div class="note warn" style="margin-top:10px"><b>Under review.</b> Staff are looking into the problem you reported.</div>` : ''}
      <div class="actions">
        ${r.status === 'awaiting_payment' ? html`<button class="btn sm" data-act="go" data-to="#/pay/${r.id}">Pay now</button>` : ''}
        ${r.status === 'payment_submitted' ? html`<button class="btn ghost sm" data-act="go" data-to="#/pay/${r.id}">View payment</button>` : ''}
        ${r.status === 'checked_in' && ext ? html`<button class="btn sm" data-act="bextend" data-id="${r.id}" ${ext.allowed ? '' : 'disabled'}>Add 1 hour</button>
          ${ext.allowed ? '' : html`<button class="btn ghost sm" data-act="bextcheck" data-id="${r.id}">Check again</button>`}` : ''}
        ${confirmedPays.map((p) => html`<button class="btn ghost sm" data-act="receipt" data-id="${p.id}">${p.kindLabel} receipt</button>`)}
        <button class="linkbtn" data-act="bdetails" data-id="${r.id}">Details</button>
        ${r.canCancel ? html`<button class="linkbtn danger" data-act="bcancel" data-id="${r.id}">Cancel</button>` : ''}
      </div></div>`;
  }

  async function drawBookings() {
    const body = $('#bkBody');
    if (!body) return;
    const [d, mm] = await Promise.all([api('/player/reservations/mine'), api('/player/my-methods')]);
    bkData = { ...d, hasMethod: mm.methods.length > 0 };
    // extra-time info for sessions that are running right now
    bkExt = {};
    await Promise.all(d.groups.upcoming.filter((r) => r.status === 'checked_in').map(async (r) => {
      try { bkExt[r.id] = (await api(`/player/reservations/${r.id}/extension`)).extension; } catch (e) { /* skip */ }
    }));
    if (state.hl) {
      const g = Object.entries(d.groups).find(([, list]) => list.some((x) => x.id === state.hl));
      if (g) state.bookTab = g[0];
    }
    const list = d.groups[state.bookTab];
    mount(body, html`
      <div class="drawer-head"><div><h2>My Bookings</h2><p class="muted">Your reservations, payments and receipts.</p></div>
        <button class="modal-x" data-act="closedrawer" aria-label="Close">×</button></div>
      <div class="row" style="margin-bottom:14px"><button class="btn sm" data-act="go" data-to="#/reserve">Book a court</button></div>
      <div class="tabs">${['upcoming', 'completed', 'cancelled'].map((t) => html`<button class="${state.bookTab === t ? 'on' : ''}" data-act="btab" data-t="${t}">${t[0].toUpperCase() + t.slice(1)} (${d.counts[t]})</button>`)}</div>
      ${list.length ? list.map(bkCard) : html`<div class="empty card"><h3>${state.bookTab === 'upcoming' ? 'No upcoming bookings' : state.bookTab === 'completed' ? 'No completed bookings yet' : 'No cancelled bookings'}</h3>
        <p>${state.bookTab === 'upcoming' ? 'Reserve a court to see it here.' : 'Nothing to show in this list.'}</p></div>`}`);
    if (state.hl) {
      const el = $(`.bk[data-bk="${state.hl}"]`, body);
      if (el) el.scrollIntoView({ block: 'center' });
      setTimeout(() => { state.hl = null; const e2 = $('.bk.hl'); if (e2) e2.classList.remove('hl'); }, 3500);
    }
  }
  const findBooking = (id) => Object.values(bkData.groups).flat().find((r) => r.id === +id);
  A.btab = async (el) => { state.bookTab = el.dataset.t; await drawBookings(); };

  A.bdetails = (el) => {
    const r = findBooking(el.dataset.id);
    modal(`Booking ${r.code}`, html`<div class="stack">
      <div class="row">${resPill(r.status)} ${payPill(r)}</div>
      <dl class="kv"><dt>Court</dt><dd>${r.courtName}</dd>${r.courtNotes ? html`<dt>Court notes</dt><dd>${r.courtNotes}</dd>` : ''}<dt>Date</dt><dd>${dateLong(r.startAt)}</dd>
        <dt>Time</dt><dd>${time12(r.startAt)} to ${time12(r.endAt)}</dd><dt>Players</dt><dd>${r.players}</dd>
        <dt>Court total</dt><dd>${php(r.total)}</dd><dt>Paid so far</dt><dd>${php(r.paid)}</dd>
        ${['confirmed', 'checked_in'].includes(r.status) ? html`<dt>Balance</dt><dd>${php(r.balance)} at the facility</dd>` : ''}
        <dt>Booked on</dt><dd>${dateTime(r.createdAt)}</dd></dl>
      ${r.cancelNote ? html`<div class="note">${r.cancelNote}</div>` : ''}
      <div><b>Payments</b>${r.payments.length ? r.payments.map((p) => html`<div class="pay-row"><span>${p.kindLabel}: <b>${php(p.amount)}</b> <span class="muted">${p.method || ''}</span><br>
          <span class="muted small">${dateTime(p.createdAt)}${p.rejectReason ? ` | Not accepted: ${p.rejectReason}` : ''}</span></span>
        <span class="row">${p.status === 'confirmed' ? html`<span class="pill green">Confirmed</span><button class="btn ghost sm" data-act="receipt" data-id="${p.id}">Receipt (.jpg)</button>`
    : p.status === 'rejected' ? html`<span class="pill red">Not accepted</span>` : html`<span class="pill blue">Being checked</span>`}</span></div>`)
    : html`<p class="muted small">No payments yet.</p>`}</div>
      ${r.refunds.length ? html`<div><b>Refunds</b>${r.refunds.map((f) => html`<div class="pay-row"><span>${php(f.amount)} <span class="muted">${f.status === 'sent' ? `sent to ${f.method}` : 'waiting for staff to send it'}</span></span>
        ${f.status === 'sent' ? html`<button class="btn ghost sm" data-act="refundreceipt" data-id="${f.id}">Refund receipt (.jpg)</button>` : html`<span class="pill amber">Pending</span>`}</div>`)}</div>` : ''}
      ${r.issues.length ? html`<div><b>Reported problems</b>${r.issues.map((i) => html`<div class="pay-row"><span>${i.message}${i.adminNote ? html`<br><span class="muted small">Staff: ${i.adminNote}</span>` : ''}</span>
        <span class="pill ${i.status === 'under_review' ? 'amber' : 'green'}">${i.status === 'under_review' ? 'Under review' : i.status === 'resolved' ? 'Resolved' : 'Closed'}</span></div>`)}</div>` : ''}
      <div class="modal-foot"><button class="btn ghost" data-act="bproblem" data-id="${r.id}" ${r.underReview ? 'disabled' : ''}>Report a payment problem</button><button class="btn" data-close>Close</button></div></div>`, { wide: true });
  };

  A.bcancel = async (el) => {
    const r = findBooking(el.dataset.id);
    const pv = await api(`/player/reservations/${r.id}/cancel-preview`);
    const q = pv.quote;
    const msg = html`${q.explain}${q.amount > 0 ? html`<br><br><b>You'll get ${php(q.amount)} back.</b>${pv.hasSavedMethod ? ' Staff will send it to your saved payment method.' : ' You have no saved payment method yet. Add one in your Profile so staff know where to send it.'}` : ''}
      ${q.paid === 0 ? '' : html`<br><br>This cannot be undone.`}`;
    const ok = await confirmDialog({ title: `Cancel ${r.code}?`, danger: true, confirmText: 'Cancel booking', cancelText: 'Keep booking', message: msg });
    if (!ok) return;
    const out = await api(`/player/reservations/${r.id}/cancel`, { method: 'POST' });
    toast(out.message);
    await drawBookings();
  };

  A.bextcheck = async (el) => {
    const out = await api(`/player/reservations/${el.dataset.id}/extension`);
    await drawBookings();
    toast(out.extension.allowed ? 'Good news, extra time is available now.' : out.extension.reason, out.extension.allowed ? 'good' : 'bad');
  };
  A.bextend = async (el) => {
    const out = await api(`/player/reservations/${el.dataset.id}/extension`);
    const x = out.extension;
    if (!x.allowed) { await drawBookings(); return toast(x.reason, 'bad'); }
    modal('Add 1 more hour', html`<form class="stack" data-submit="extend" data-id="${el.dataset.id}">
      <p>Keep playing from <b>${time12(x.startAt)}</b> to <b>${time12(x.endAt)}</b>. The extra hour costs <b>${php(x.price)}</b>, paid online like a normal booking.</p>
      <label class="opt"><input type="radio" name="plan" value="down" checked><span class="grow"><b>Down payment: ${php(x.down)} now</b><span class="muted">The rest, ${php(x.price - x.down)}, at the facility.</span></span></label>
      <label class="opt"><input type="radio" name="plan" value="full"><span class="grow"><b>Full payment: ${php(x.price)} now</b></span></label>
      <div class="modal-foot"><button class="btn ghost" type="button" data-close>Not now</button><button class="btn" type="submit">Continue to payment</button></div></form>`);
  };

  A.bproblem = (el) => {
    modal('Report a payment problem', html`<form class="stack" data-submit="problem" data-id="${el.dataset.id}">
      <p class="muted">Paid but your booking isn't confirmed, or something looks wrong with a payment? Tell us and staff will review it.</p>
      <label class="field"><span>What went wrong?</span><textarea name="message" maxlength="500" required placeholder="Describe what happened"></textarea></label>
      <label class="field"><span>Screenshot (optional)</span><input type="file" name="proof" accept="image/jpeg,image/png,image/webp" data-img="probPrev"></label><div id="probPrev"></div>
      <div class="modal-foot"><button class="btn ghost" type="button" data-close>Cancel</button><button class="btn" type="submit">Send report</button></div></form>`);
  };

  /* ================= notifications ================= */
  // Every notification opens the thing it is about.
  async function openTarget(t) {
    if (!t) return;
    const [kind, id] = String(t).split(':');
    if (kind === 'booking') return openBookings(Number(id));
    if (kind === 'receipt') return showReceipt(`/player/receipts/payment/${id}`);
    if (kind === 'refund') return showReceipt(`/player/receipts/refund/${id}`).catch(() => openBookings());
    return undefined;
  }
  async function notifications() {
    const draw = async () => {
      const d = await api('/player/notifications');
      const items = state.notifFilter === 'unread' ? d.items.filter((n) => !n.isRead) : d.items;
      mount(view, html`
        <div class="page-head"><div><h1>Notifications</h1><p>Booking, payment and refund updates. Tap one to open it.</p></div>
          <button class="linkbtn" data-act="readall" ${d.counts.unread ? '' : 'disabled'}>Mark all as read</button></div>
        <div class="tabs" role="tablist"><button class="${state.notifFilter === 'all' ? 'on' : ''}" data-act="nfilter" data-f="all">All (${d.counts.all})</button>
          <button class="${state.notifFilter === 'unread' ? 'on' : ''}" data-act="nfilter" data-f="unread">Unread (${d.counts.unread})</button></div>
        <div class="card" style="padding:0;overflow:hidden">${items.length ? items.map((n) => html`<button class="notif ${n.isRead ? '' : 'unread'}" data-act="nread" data-id="${n.id}" data-target="${n.target || ''}">
          <b>${n.title}</b><span>${n.body}</span><br><small>${dateTime(n.createdAt)}${n.isRead ? '' : ', unread'}${n.target ? ' | Tap to open' : ''}</small></button>`)
    : html`<div class="empty"><h3>${state.notifFilter === 'unread' ? "You're all caught up" : 'No notifications yet'}</h3><p>Booking confirmations, payments and refunds will show up here.</p></div>`}</div>`);
    };
    await draw();
    poll(draw, 10000);
    A._redrawNotifs = draw;
  }
  A.nfilter = async (el) => { state.notifFilter = el.dataset.f; await A._redrawNotifs(); };
  A.readall = async () => { await api('/player/notifications/read-all', { method: 'POST' }); await A._redrawNotifs(); refreshBadge(); };
  A.nread = async (el) => {
    if (el.classList.contains('unread')) { await api(`/player/notifications/${el.dataset.id}/read`, { method: 'POST' }); refreshBadge(); }
    const target = el.dataset.target;
    if (A._redrawNotifs) await A._redrawNotifs();
    await openTarget(target);
  };

  let lastNotifId = null;
  async function refreshBadge() {
    const s = await api('/player/notifications/summary');
    const b = $('#badge');
    b.textContent = s.unread > 9 ? '9+' : s.unread;
    b.classList.toggle('hidden', !s.unread);
    if (s.latest) {
      if (lastNotifId !== null && s.latest.id > lastNotifId) toast(`${s.latest.title}: ${s.latest.body}`, 'good');
      lastNotifId = Math.max(lastNotifId || 0, s.latest.id);
    } else if (lastNotifId === null) lastNotifId = 0;
  }

  /* ================= profile ================= */
  const methodRow = (m) => html`<div class="mini-row"><span class="row" style="flex-wrap:nowrap">${m.qrUrl ? html`<img class="thumb" src="${m.qrUrl}" alt="${m.name} QR" data-act="zoom" data-src="${m.qrUrl}" data-title="${m.name} QR code">` : ''}
    <span><b>${m.name}</b><br><span class="muted small" style="white-space:pre-line">${m.details || 'QR code only'}</span></span></span>
    <span class="row"><button class="linkbtn" data-act="editmethod" data-id="${m.id}">Edit</button><button class="linkbtn danger" data-act="delmethod" data-id="${m.id}">Remove</button></span></div>`;
  let myMethods = [];

  async function profile() {
    const [d, mm] = await Promise.all([api('/profile'), api('/player/my-methods')]);
    me = d.user; myMethods = mm.methods; paintWho();
    const u = d.user, f = d.facility;
    mount(view, html`
      <div class="page-head"><div><h1>My profile</h1><p>Keep your details, photo and refund methods up to date.</p></div>
        <div class="row"><button class="btn" data-act="openbookings">My Bookings</button></div></div>
      <div class="card profile-head" style="margin-bottom:16px">
        <span id="pfAvatar">${avatar(u, 'lg')}</span>
        <div class="grow"><h2>${u.firstName} ${u.lastName}</h2><p class="muted">@${u.username}</p>
          <div class="row" style="margin-top:10px"><button class="btn ghost sm" data-act="pickphoto">${u.avatarUrl ? 'Change photo' : 'Add a photo'}</button>
            ${u.avatarUrl ? html`<button class="linkbtn danger" data-act="delphoto">Remove photo</button>` : ''}</div>
          <p class="muted small" style="margin-top:6px">JPG, PNG or WEBP up to 5 MB.</p>
          <input type="file" id="photoFile" accept="image/jpeg,image/png,image/webp" class="hidden"></div></div>
      <div class="grid2">
        <div class="stack">
          <form class="card stack" data-submit="profile"><h2>Personal information</h2>
            <div class="fields2"><label class="field"><span>First name</span><input name="firstName" value="${u.firstName}" required></label>
              <label class="field"><span>Last name</span><input name="lastName" value="${u.lastName}" ${u.lastName ? 'required' : ''}></label></div>
            <label class="field"><span>Email address</span><input name="email" type="email" value="${u.email}" required></label>
            <label class="field"><span>Phone number</span><input name="phone" value="${u.phone}" placeholder="Optional"></label>
            <div><button class="btn" type="submit">Save changes</button></div></form>
          <form class="card stack" data-submit="password"><h2>Change password</h2>
            <label class="field"><span>Current password</span><input name="current" type="password" autocomplete="current-password" required></label>
            <label class="field"><span>New password (at least 8 characters)</span><input name="password" type="password" autocomplete="new-password" minlength="8" required></label>
            <label class="field"><span>Confirm new password</span><input name="confirm" type="password" autocomplete="new-password" required></label>
            <div><button class="btn" type="submit">Update password</button></div></form>
        </div>
        <div class="stack">
          <div class="card stack"><h2>Refund payment methods</h2>
            <p class="muted">If a booking is refunded, staff send the money to one of these. Add the account you want to be paid on (for example GCash).</p>
            <div class="mini-list" id="methodList">${myMethods.length ? myMethods.map(methodRow) : html`<p class="muted small">Nothing saved yet.</p>`}</div>
            <form class="stack" data-submit="addmethod" style="border-top:1px solid var(--line);padding-top:14px">
              <label class="field"><span>Method name</span><input name="name" maxlength="60" placeholder="GCash, Maya, bank..." required></label>
              <label class="field"><span>Account name and number</span><textarea name="details" maxlength="300" placeholder="e.g. Maya Reyes, 0917-000-0000"></textarea></label>
              <label class="field"><span>QR code (optional)</span><input type="file" name="qr" accept="image/jpeg,image/png,image/webp" data-img="qrPrev"></label><div id="qrPrev"></div>
              <div><button class="btn" type="submit" ${myMethods.length >= 5 ? 'disabled' : ''}>Save payment method</button></div></form></div>
          <div class="card stack"><h2>Account information</h2>
            <div><span class="pill green">Account: Active</span></div>
            <p><span class="muted">Account ID</span><br>${u.code}</p>
            <p><span class="muted">Member since</span><br>${dateMid(u.createdAt)}</p>
            <div class="note">Questions about an account or a booking? ${f.phone || f.email ? html`Contact reception${f.phone ? html` at <b>${f.phone}</b>` : ''}${f.email ? html`${f.phone ? ' or ' : ' at '}<b>${f.email}</b>` : ''}.` : 'Ask the front desk at the facility.'}</div>
            <button class="btn danger ghost" data-act="deactivate" style="justify-self:start">Deactivate account</button>
            <div class="danger-zone"><button class="linkbtn quietlink" data-act="selfdelete">Delete account</button></div></div>
        </div>
      </div>`);
    $('#photoFile').addEventListener('change', async (e) => {
      const file = e.target.files[0]; e.target.value = '';
      if (!file) return;
      const img = await DS.cropImage(file);
      if (!img) return;
      try {
        const out = await api('/profile/avatar', { method: 'PUT', body: { image: img } });
        me = out.user; paintWho(); toast('Profile photo updated.'); await profile();
      } catch (err) { toast(err.message, 'bad'); }
    });
  }
  A.pickphoto = () => $('#photoFile').click();
  A.delphoto = async () => {
    const out = await api('/profile/avatar', { method: 'DELETE' });
    me = out.user; paintWho(); toast('Photo removed.'); await profile();
  };

  const methodFormHtml = (m) => html`<form class="stack" data-submit="savemethod" data-id="${m.id}">
    <label class="field"><span>Method name</span><input name="name" maxlength="60" value="${m.name}" required></label>
    <label class="field"><span>Account name and number</span><textarea name="details" maxlength="300">${m.details}</textarea></label>
    ${m.qrUrl ? html`<div><img class="thumb" style="width:90px;height:90px" src="${m.qrUrl}" alt="Current QR"><label class="check" style="margin-top:6px"><input type="checkbox" name="removeQr"><span>Remove this QR code</span></label></div>` : ''}
    <label class="field"><span>${m.qrUrl ? 'Replace QR code' : 'QR code (optional)'}</span><input type="file" name="qr" accept="image/jpeg,image/png,image/webp" data-img="eqrPrev"></label><div id="eqrPrev"></div>
    <div class="modal-foot"><button class="btn ghost" type="button" data-close>Cancel</button><button class="btn" type="submit">Save</button></div></form>`;
  A.editmethod = (el) => { const m = myMethods.find((x) => x.id === +el.dataset.id); modal('Edit payment method', methodFormHtml(m)); };
  A.delmethod = async (el) => {
    if (!(await confirmDialog({ title: 'Remove this payment method?', message: 'Staff will no longer see it when sending refunds.', confirmText: 'Remove', danger: true }))) return;
    await api(`/player/my-methods/${el.dataset.id}`, { method: 'DELETE' });
    toast('Payment method removed.'); await profile();
  };

  // Closing your own account: a warning first, with a way to look at bookings before deciding.
  A.deactivate = async () => {
    const d = await api('/player/account/deactivate-preview');
    modal('Deactivate your account?', html`<div class="stack">
      <div class="note bad"><b>No refunds.</b> Deactivating cancels every upcoming booking and nothing you paid is returned, including full payments.</div>
      <p>${d.bookings.length ? html`You have <b>${plural(d.bookings.length, 'upcoming booking')}</b> with <b>${php(d.paidTotal)}</b> paid. They will all be cancelled.` : 'You have no upcoming bookings.'}</p>
      ${d.onCourt ? html`<div class="note warn">You're on a court right now. Finish your session before deactivating.</div>` : ''}
      <p class="muted small">You can reactivate from the login page after ${plural(d.cooldownDays, 'day')}. Your bookings stay cancelled.</p>
      <div class="modal-foot"><button class="btn ghost" data-act="openbookings">See My Bookings</button>
        <button class="btn danger" data-act="deactivatenow" ${d.onCourt ? 'disabled' : ''}>Deactivate Now</button></div></div>`);
  };
  A.deactivatenow = async () => {
    await api('/player/account/deactivate', { method: 'POST' });
    location.href = '/login?closed=1';
  };

  // Deleting your own account: no refunds, confirmed by typing the username, restorable for 30 days.
  A.selfdelete = async () => {
    const d = await api('/player/account/deactivate-preview');
    modal('Delete your account?', html`<form class="stack" data-submit="selfdelete">
      <div class="note bad"><b>No refunds.</b> Deleting cancels every upcoming booking and nothing you paid is returned, including full payments.</div>
      <p>${d.bookings.length ? html`You have <b>${plural(d.bookings.length, 'upcoming booking')}</b> with <b>${php(d.paidTotal)}</b> paid. They will all be cancelled.` : 'You have no upcoming bookings.'}</p>
      ${d.onCourt ? html`<div class="note warn">You're on a court right now. Finish your session before deleting your account.</div>` : ''}
      <p class="muted small">You can restore your account from the login page within 30 days. After that, only the facility can restore it. Your username and email stay reserved.</p>
      <label class="field"><span>Type your username <b>${me.username}</b> to confirm</span><input name="username" autocomplete="off" required></label>
      <div class="modal-foot"><button class="btn ghost" type="button" data-act="openbookings">See My Bookings</button>
        <button class="btn danger" type="submit" ${d.onCourt ? 'disabled' : ''}>Delete my account</button></div></form>`);
  };

  /* ================= forms ================= */
  const forms = {
    async selfdelete(f) {
      const typed = f.username.value.trim();
      if (typed.toLowerCase() !== String(me.username).toLowerCase()) { toast('Type your username exactly to confirm.', 'bad'); return; }
      await api('/player/account/delete', { method: 'POST', body: { username: typed } });
      location.href = '/login?closed=deleted';
    },
    async profile(f) {
      const data = Object.fromEntries(new FormData(f));
      const out = await api('/profile', { method: 'PUT', body: data });
      me = out.user; paintWho();
      toast('Profile saved.');
    },
    async password(f) {
      const data = Object.fromEntries(new FormData(f));
      await api('/profile/password', { method: 'PUT', body: data });
      f.reset();
      toast('Password updated.');
    },
    async addmethod(f) {
      const data = Object.fromEntries(new FormData(f));
      await api('/player/my-methods', { method: 'POST', body: { name: data.name, details: data.details, qr: imgOf(f, 'qr') } });
      toast('Payment method saved.'); await profile();
    },
    async savemethod(f) {
      const data = Object.fromEntries(new FormData(f));
      await api(`/player/my-methods/${f.dataset.id}`, { method: 'PUT', body: { name: data.name, details: data.details, qr: imgOf(f, 'qr'), removeQr: !!data.removeQr } });
      DS.closeAllModals(); toast('Payment method updated.'); await profile();
    },
    async pay(f) {
      const data = Object.fromEntries(new FormData(f));
      const proof = imgOf(f, 'proof');
      if (!proof) throw new Error('Attach a screenshot of your payment receipt.');
      const id = Number(location.hash.split('/')[2]);
      await api(`/player/reservations/${id}/payment`, { method: 'POST', body: { methodId: Number(data.methodId), proof, note: data.note } });
      toast('Receipt sent. Staff will confirm it shortly.');
      DS.stopPolls();
      await pay(view, [String(id)]);
    },
    async problem(f) {
      const data = Object.fromEntries(new FormData(f));
      await api(`/player/reservations/${f.dataset.id}/problem`, { method: 'POST', body: { message: data.message, proof: imgOf(f, 'proof') } });
      DS.closeAllModals();
      toast('Sent. Staff will review it and get back to you.');
      if (bkEl()) await drawBookings();
    },
    async extend(f) {
      const data = Object.fromEntries(new FormData(f));
      const out = await api(`/player/reservations/${f.dataset.id}/extend`, { method: 'POST', body: { plan: data.plan } });
      DS.closeAllModals(); closeDrawer();
      location.hash = `#/pay/${out.reservation.id}`;
    },
  };
  document.addEventListener('submit', async (e) => {
    const f = e.target.closest('form[data-submit]');
    if (!f || !forms[f.dataset.submit]) return;
    e.preventDefault();
    const btn = f.querySelector('button[type=submit]');
    if (btn) btn.disabled = true;
    try { await forms[f.dataset.submit](f); } catch (err) { toast(err.message, 'bad'); } finally { if (btn && btn.isConnected) btn.disabled = false; }
  });

  /* ================= start ================= */
  (async function init() {
    try {
      const [m, c] = await Promise.all([api('/auth/me'), api('/config')]);
      me = m.user; cfg = c;
    } catch (e) { return; }
    paintWho();
    document.title = `${cfg.facility.name} | DinkSpot`;
    refreshBadge().catch(() => {});
    setInterval(() => { if (!document.hidden) refreshBadge().catch(() => {}); }, 8000);
    router({
      routes: {
        dashboard, reserve, notifications, profile, pay,
        bookings: async (v) => { await dashboard(v); await openBookings(); },
      },
      def: 'dashboard', outlet: view,
      onRoute: (name) => $$('#nav a').forEach((a) => a.classList.toggle('on', a.dataset.r === (name === 'pay' ? 'reserve' : name))),
    });
  })();
})();
