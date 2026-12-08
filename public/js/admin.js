// DinkSpot admin/staff app.
(function () {
  const { html, mount, $, $$, api, A, toast, modal, confirmDialog, poll, router, qs, debounce, pager, avatar, showReceipt, viewImage, imgOf } = DS;
  const { dateShort, dateLong, dateMid, dateTime, time12, hourLabel, php, resPill, payPill, pluralize, addDays } = DS;
  const view = $('#view');
  let me = null, cfg = null;
  const today = () => DS.manilaNow().slice(0, 10);
  const PILL = { available: 'green', occupied: 'amber', reserved: 'blue', maintenance: 'red' };
  const QPILL = { waiting: ['', 'Waiting'], called: ['amber', 'Called'], checked_in: ['blue', 'Checked in'], playing: ['green', 'Playing'] };
  const STATUS_LABEL = { awaiting_payment: 'Awaiting payment', payment_submitted: 'Payment under review', confirmed: 'Confirmed', checked_in: 'Checked in', completed: 'Completed', cancelled: 'Cancelled', no_show: 'No-show', expired: 'Expired' };
  const state = {
    qSel: null, callCourt: null, counts: { payments: 0, refunds: 0, issues: 0 },
    res: { tab: 'all', q: '', date: null, courtId: '', status: '', pay: '', page: 1, sel: null, sub: { payments: 'submitted', refunds: 'pending', problems: 'under_review' } },
    users: { q: '', role: '', status: '', page: 1 },
    logs: { from: '', to: '', actor: '', action: '', item: '', page: 1 }, rep: { from: null, to: null, courtId: '', group: 'day' }, courtDate: null,
  };
  let pageFn = null, tabTimer = null;
  A.page = (el) => pageFn && pageFn(+el.dataset.page);
  const field = (label, inner) => html`<label class="field"><span>${label}</span>${inner}</label>`;
  const errBox = (m) => html`<div class="form-error" role="alert">${m}</div>`;
  const stopTab = () => { clearInterval(tabTimer); tabTimer = null; };
  const startTab = (fn, ms) => { stopTab(); tabTimer = setInterval(() => { if (!document.hidden) fn().catch(() => {}); }, ms); };
  const getCourts = async () => (await api('/admin/courts')).courts;
  const getMethods = async () => (await api('/admin/payment-methods')).methods.filter((m) => m.enabled);

  A.zoom = (el) => viewImage(el.dataset.src, el.dataset.title);
  A.arcpt = (el) => showReceipt(`/admin/receipts/payment/${el.dataset.id}`);
  A.arfrcpt = (el) => showReceipt(`/admin/receipts/refund/${el.dataset.id}`);

  /* ================= header: avatar menu, alerts ================= */
  function paintWho() {
    mount($('#whoAvatar'), avatar(me, 'xs'));
    $('#whoName').textContent = me.firstName;
    $('#popName').textContent = `${me.firstName} ${me.lastName}`;
  }
  const closeUserMenu = () => { $('#userPop').classList.add('hidden'); $('#userBtn').setAttribute('aria-expanded', 'false'); };
  A.usermenu = () => { const open = $('#userPop').classList.toggle('hidden') === false; $('#userBtn').setAttribute('aria-expanded', String(open)); };
  document.addEventListener('click', (e) => { if (!e.target.closest('#userMenu') || e.target.closest('#userPop a, #userPop button')) closeUserMenu(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeUserMenu(); });

  async function refreshAlerts() {
    const d = await api('/admin/alerts');
    const b = $('#alertBtn');
    b.textContent = pluralize(d.alerts.length, 'alert');
    b.classList.toggle('has', d.alerts.length > 0);
    state.counts = d.counts;
    const n = d.counts.payments + d.counts.refunds + d.counts.issues;
    const nb = $('#navBadge');
    nb.textContent = n > 99 ? '99+' : n;
    nb.classList.toggle('hidden', !n);
    if (A._paintTabs) A._paintTabs();
    return d.alerts;
  }
  A.alerts = async () => {
    const alerts = await refreshAlerts();
    modal('Alerts', alerts.length ? html`<div class="stack">${alerts.map((a) => html`<div class="note ${a.level === 'warn' ? 'warn' : ''}">${a.text} <a href="${a.link}" data-close>Open</a></div>`)}</div>`
      : html`<p class="muted">Nothing needs attention right now.</p>`);
  };
  A.menu = () => $('#side').classList.toggle('open');
  $('#nav').addEventListener('click', () => $('#side').classList.remove('open'));

  /* ================= shared pieces ================= */
  function courtLines(c) {
    const L = [];
    if (c.retired) L.push(html`<li><b>Retired</b>: no new bookings</li>`);
    else if (c.session) L.push(html`<li><b>${c.session.code}</b>, ${c.session.label}, ${c.session.players} players</li>`, html`<li>${time12(c.session.startAt)} to ${time12(c.session.expectedEnd)}</li>`);
    else if (c.maintenance) L.push(html`<li><b>${c.maintenance.reason}</b></li>`, html`<li>${time12(c.maintenance.startAt)} to ${time12(c.maintenance.endAt)}</li>`);
    else if (c.reservedNow) L.push(html`<li>${c.reservedNow.code}, ${c.reservedNow.customer}</li>`, html`<li>Waiting for check-in</li>`);
    else L.push(html`<li>No active session</li>`, html`<li>${c.hold ? `Held for ${c.hold.group} (${c.hold.code})` : 'Ready for assignment'}</li>`);
    if (c.nextReservation) L.push(html`<li>Next reservation: <b>${DS.when(c.nextReservation.startAt)}</b>, ${c.nextReservation.code}</li>`);
    if (!c.retired) L.push(html`<li>${c.scheduleText}</li>`);
    return L;
  }
  const courtCard = (c, withOps) => html`<div class="court ${c.retired ? 'retired' : c.state}"><h3>${c.name} ${c.retired ? html`<span class="state st-retired">Retired</span>` : html`<span class="state st-${c.state}">${DS.STATE_LABEL[c.state]}</span>`}</h3>
    ${withOps && html`<div class="row" style="margin-top:8px">${c.retired ? html`<span class="pill">Not taking bookings</span>` : html`<span class="pill ${PILL[c.state]}">Occupancy: ${DS.STATE_LABEL[c.state]}</span><span class="pill ${c.state === 'maintenance' ? 'red' : 'green'}">Operational: ${c.state === 'maintenance' ? 'Maintenance' : 'Open'}</span>`}<span class="pill">Up to ${c.capacity} players</span></div>`}
    <ul>${courtLines(c)}</ul><div style="margin-top:12px"><a class="btn ghost sm" href="#/courts/${c.id}">Manage court</a></div></div>`;

  // Cash or online? Used wherever staff record money that was handed over at the desk.
  const MODE_TEXT = {
    cash: ['Cash received', 'The money is in hand.'],
    online: ['Online payment received', 'A transfer or e-wallet payment. Pick which one below.'],
  };
  const payPicker = ({ methods, modes = ['cash', 'online'], def = 'cash', laterLabel = 'Pay later', laterText = '' }) => html`<div class="stack" style="gap:8px">
    ${modes.map((m) => html`<label class="opt"><input type="radio" name="mode" value="${m}" ${m === def ? 'checked' : ''} ${m === 'online' && !methods.length ? 'disabled' : ''}>
      <span class="grow"><b>${m === 'pending' ? laterLabel : MODE_TEXT[m][0]}</b><span class="muted">${m === 'pending' ? laterText : m === 'online' && !methods.length ? 'Add a payment method first (Payment Methods page).' : MODE_TEXT[m][1]}</span></span></label>`)}
    <label class="field ${def === 'online' ? '' : 'hidden'}" data-methodbox><span>Which payment method?</span><select name="methodId">${methods.map((m) => html`<option value="${m.id}">${m.name}</option>`)}</select></label>
    <label class="field"><span>Reference or note (optional)</span><input name="note" maxlength="200" placeholder="e.g. reference number"></label></div>`;
  const readPay = (f) => {
    const d = new FormData(f);
    const mode = d.get('mode');
    const methodId = Number(d.get('methodId')) || null;
    if (mode === 'online' && !methodId) throw new Error('Choose the online payment method used.');
    return { mode, methodId: mode === 'online' ? methodId : null, note: d.get('note') || '' };
  };
  document.addEventListener('change', (e) => {
    const t = e.target;
    if (t.name === 'mode') { const box = t.closest('form') && t.closest('form').querySelector('[data-methodbox]'); if (box) box.classList.toggle('hidden', t.value !== 'online'); }
    if (t.name === 'src') { const box = t.closest('form') && t.closest('form').querySelector('[data-otherbox]'); if (box) box.classList.toggle('hidden', t.value !== 'other'); }
  });

  /* ================= dashboard ================= */
  async function dashboard() {
    const draw = async () => {
      const d = await api('/admin/dashboard');
      const m = d.money, todo = m.payments + m.refunds + m.issues;
      mount(view, html`
        <div class="page-head"><div><h1>Dashboard</h1><p>A single view of court time, bookings and today's walk-ins.</p></div>
          <a class="btn" href="#/reservations?new=1">Create reservation</a></div>
        ${todo ? html`<div class="card" style="margin-bottom:16px"><h2>Needs your attention</h2><div class="cards-3" style="margin-top:10px">
          <a class="stat" href="#/reservations?tab=payments"><div class="label">Receipts to confirm</div><div class="value">${m.payments}</div></a>
          <a class="stat" href="#/reservations?tab=refunds"><div class="label">Refunds to send</div><div class="value">${m.refunds}</div></a>
          <a class="stat" href="#/reservations?tab=problems"><div class="label">Problems under review</div><div class="value">${m.issues}</div></a></div></div>` : ''}
        <div class="stats">
          <div class="stat"><div class="label">In use</div><div class="value">${d.counts.inUse}</div><div class="sub">of ${d.counts.total} courts</div></div>
          <div class="stat"><div class="label">Available</div><div class="value">${d.counts.available}</div><div class="sub">${d.readyCourt ? `${d.readyCourt.name} ready` : 'None free right now'}</div></div>
          <div class="stat"><div class="label">Maintenance</div><div class="value">${d.counts.maintenance}</div><div class="sub">${d.counts.maintenance ? 'Court blocked' : 'All courts open'}</div></div>
          <div class="stat"><div class="label">Bookings today</div><div class="value">${d.counts.bookingsToday}</div><div class="sub">Confirmed reservations</div></div>
          <div class="stat"><div class="label">Walk-ins waiting</div><div class="value">${d.counts.queueGroups}</div><div class="sub">In the queue</div></div>
        </div>
        <h2 class="section">Court board</h2>
        <div class="courts" style="margin-top:12px">${d.courts.length ? d.courts.map((c) => courtCard(c)) : html`<div class="empty card"><h3>No open courts</h3><p>Add a court on the Court Occupancy page.</p></div>`}</div>
        <div class="grid2 section">
          <div class="card"><h2>Upcoming reservations today</h2>
            ${d.upcoming.length ? html`<div class="table-wrap"><table class="tbl"><thead><tr><th>Reference and player</th><th>Court and start</th><th>Status</th></tr></thead><tbody>
              ${d.upcoming.map((r) => html`<tr><td><b>${r.code}</b><div class="sub">${r.customerName}</div></td><td>${r.courtName}<div class="sub">${time12(r.startAt)}</div></td><td>${resPill(r.status)}</td></tr>`)}</tbody></table></div>`
    : html`<div class="empty">No more reservations today.</div>`}
            <a href="#/reservations">View all reservations</a></div>
          <div class="card stack"><h2>Walk-in queue</h2>
            ${d.queue.length ? d.queue.map((e) => html`<div class="row between"><span><b>${e.position}.</b> ${e.code}, ${e.group}, ${e.size} players</span><span class="muted">${e.waitMinutes} min</span></div>`) : html`<p class="muted">Nobody is waiting.</p>`}
            ${d.readyCourt && d.queue.length ? html`<div class="note good">${d.readyCourt.name} is ready for ${d.queue[0].group}.</div>` : ''}
            <a class="btn block" href="#/queue">Manage queue</a></div>
        </div>`);
    };
    await draw();
    poll(draw, 8000);
  }

  /* ================= courts ================= */
  async function courts(v, rest) {
    if (rest[0]) return courtDetail(+rest[0]);
    A._cdetail = null;
    const draw = async () => {
      const d = await api('/admin/courts');
      mount(view, html`<div class="page-head"><div><h1>Court Occupancy</h1><p>Live status and scheduled court time.</p></div><button class="btn" data-act="cadd">Add court</button></div>
        <div class="courts" style="grid-template-columns:repeat(auto-fit,minmax(300px,1fr))">${d.courts.map((c) => courtCard(c, true))}</div>
        ${d.deleted.length ? html`<div class="card section stack"><h2>Recently deleted courts</h2>
          <p class="muted">A deleted court can be restored for ${d.restoreDays} days. It comes back as Retired, so you can check it over before reopening it.</p>
          <div class="mini-list">${d.deleted.map((c) => html`<div class="mini-row"><span><b>${c.name}</b><br><span class="muted small">Deleted ${dateShort(c.deletedAt)}, ${c.canRestore ? pluralize(c.daysLeft, 'day') + ' left to restore' : 'can no longer be restored'}</span></span>
            <button class="btn ghost sm" data-act="crestore" data-id="${c.id}" ${c.canRestore ? '' : 'disabled'}>Restore</button></div>`)}</div></div>` : ''}`);
    };
    await draw();
    A._cdraw = draw;
    poll(draw, 8000);
  }
  A.cadd = () => modal('Add a court', html`<form class="stack" data-submit="courtadd">
    ${field('Court name', html`<input name="name" maxlength="30" placeholder="Court 5" required>`)}
    ${field('Status', html`<select name="status"><option value="active">Open for booking</option><option value="retired">Not open yet (retired)</option></select>`)}
    ${field('Player capacity', html`<input name="capacity" type="number" min="1" max="8" value="4">`)}
    ${field('Notes (optional)', html`<textarea name="notes" maxlength="200" placeholder="e.g. Near the entrance, new surface"></textarea>`)}
    <p class="muted small">Prices are set in Scheduling &amp; Pricing. A new court starts with the same prices as your first open court.</p>
    <div class="modal-foot"><button class="btn ghost" type="button" data-close>Cancel</button><button class="btn" type="submit">Add court</button></div></form>`);
  A.crestore = async (el) => {
    await api(`/admin/courts/${el.dataset.id}/restore`, { method: 'POST' });
    toast('Court restored. It is Retired until you reopen it.');
    await A._cdraw();
  };

  async function courtDetail(id) {
    state.courtDate = state.courtDate || today();
    A._cdraw = null;
    let mState = null;
    let dirty = false; // true while the Court details form has unsaved typing
    const draw = async (keepForm) => {
      const [s, b] = await Promise.all([api(`/admin/courts/${id}/schedule${qs({ date: state.courtDate })}`), api('/admin/courts')]);
      const c = b.courts.find((x) => x.id === id);
      if (!c) { mount(view, html`<div class="note bad">This court no longer exists. <a href="#/courts">Back to courts</a></div>`); return; }
      const nowLocal = b.now.replace(' ', 'T').slice(0, 16);
      const later = new Date(DS.parse(b.now).getTime() + 2 * 36e5).toISOString().slice(0, 16);
      const saved = keepForm ? { start: $('#mStart') && $('#mStart').value, end: $('#mEnd') && $('#mEnd').value, reason: $('#mReason') && $('#mReason').value } : {};
      // Keep unsaved court details and the cursor position across the automatic refresh
      const df = $('form[data-submit="courtedit"]');
      const draft = keepForm && dirty && df ? { name: df.name.value, capacity: df.capacity.value, notes: df.notes.value } : null;
      const ae = document.activeElement;
      const focus = keepForm && ae && view.contains(ae) && (ae.name || ae.id)
        ? { name: ae.name, id: ae.id, start: ae.selectionStart, end: ae.selectionEnd } : null;
      if (!keepForm) dirty = false;
      mount(view, html`
        <div class="page-head"><div><h1>${s.court.name}, daily schedule</h1><p>${dateLong(s.date)}</p></div>
          <div class="row">${c.retired ? html`<span class="pill">Retired</span>` : html`<span class="pill ${PILL[c.state]}">${DS.STATE_LABEL[c.state]}</span>`}<a class="btn ghost sm" href="#/courts">All courts</a></div></div>
        <div class="grid2">
          <div class="stack">
            <div class="card"><div class="row between"><h2>Court calendar</h2>
              <div class="datebar"><button class="btn ghost sm" data-act="cday" data-n="-1" aria-label="Previous day">‹</button><input class="input" type="date" id="cDate" value="${s.date}" style="min-height:34px"><button class="btn ghost sm" data-act="cday" data-n="1" aria-label="Next day">›</button></div></div>
              ${s.closed ? html`<div class="empty">Closed on this day.</div>` : html`<div class="table-wrap"><table class="tbl"><thead><tr><th>Time block</th><th>Scheduled use</th><th>Rate and availability</th></tr></thead><tbody>
                ${s.rows.map((r) => html`<tr><td class="nowrap">${hourLabel(r.hour)} to ${hourLabel(r.hour + 1)}</td><td>${r.label}</td>
                  <td>${r.state === 'maintenance' ? html`<span class="pill red">Blocked</span>` : html`${php(r.rate)}/hr <span class="pill ${PILL[r.state]}">${r.state === 'available' ? 'Available' : DS.STATE_LABEL[r.state]}</span>`}</td></tr>`)}</tbody></table></div>
              <p class="muted small" style="margin-top:10px">A ${s.buffer}-minute buffer is kept between walk-in sessions and the next reservation.</p>`}</div>
            <div class="card"><h2>Pricing</h2><p class="muted" style="margin-top:6px">Off-peak ${php(s.court.offpeakRate)}/hr, peak ${php(s.court.peakRate)}/hr (peak is ${hourLabel(s.peak.start)} to ${hourLabel(s.peak.end)}). <a href="#/pricing">Edit prices</a></p></div>
          </div>
          <div class="stack">
            <form class="card stack" data-submit="courtedit" data-id="${c.id}"><h2>Court details</h2>
              ${field('Court name', html`<input name="name" maxlength="30" value="${c.name}" required>`)}
              ${field('Player capacity', html`<input name="capacity" type="number" min="1" max="8" value="${c.capacity}">`)}
              ${field('Notes', html`<textarea name="notes" maxlength="200">${c.notes}</textarea>`)}
              <div><button class="btn" type="submit">Save details</button></div></form>
            <div class="card stack"><h2>Booking availability</h2>
              ${c.retired ? html`<div class="note warn"><b>This court is retired.</b> It takes no new bookings. Bookings already made stay in place.</div>
                <div class="row"><button class="btn" data-act="creopen" data-id="${c.id}">Reopen court</button>
                  <button class="btn ghost" data-act="creview" data-id="${c.id}">Review upcoming bookings</button>
                  <button class="btn danger ghost" data-act="cdelete" data-id="${c.id}">Delete court</button></div>
                <p class="muted small">To delete a court it must be retired, with no upcoming bookings and no session running. Deleted courts can be restored for ${b.restoreDays} days.</p>`
    : html`<p class="muted">This court is open for booking. Retire it to stop new bookings (for example before removing it for good). Existing bookings are kept.</p>
                <div class="row"><button class="btn ghost" data-act="cretire" data-id="${c.id}">Retire court</button><button class="btn ghost" data-act="creview" data-id="${c.id}">Review upcoming bookings</button></div>`}
            </div>
            ${c.retired ? '' : html`<div class="card stack"><h2>Maintenance</h2>
              ${c.state === 'maintenance' && c.maintenance ? html`<div class="note bad"><b>Under maintenance</b> until ${dateTime(c.maintenance.endAt)}.<br>${c.maintenance.reason}</div>
                <button class="btn" data-act="mavail">Mark available now</button>`
    : html`<p class="muted">Block this court for repairs or events. Bookings in the blocked time are listed first. Cancelling them refunds everything, down payments included.</p>
                <div class="fields2">${field('From', html`<input type="datetime-local" id="mStart" value="${saved.start || nowLocal}">`)}${field('Until', html`<input type="datetime-local" id="mEnd" value="${saved.end || later}">`)}</div>
                ${field('Maintenance reason', html`<input id="mReason" maxlength="200" placeholder="Surface repair" value="${saved.reason || ''}">`)}
                <div id="mResult"></div>
                <div><button class="btn" data-act="mreview">Review impact</button></div>`}
            </div>`}
            ${s.blocks.length > 0 && html`<div class="card stack"><h2>Maintenance blocks</h2>${s.blocks.map((m) => html`<div class="row between"><span>${m.reason}<br><span class="muted small">${dateTime(m.startAt)} to ${dateTime(m.endAt)}</span></span>
              <button class="btn ghost danger sm" data-act="mremove" data-id="${m.id}">Remove</button></div>`)}</div>`}
          </div>
        </div>`);
      $('#cDate').addEventListener('change', (e) => { state.courtDate = e.target.value || today(); draw(false); });
      const nf = $('form[data-submit="courtedit"]');
      if (nf) {
        if (draft) { nf.name.value = draft.name; nf.capacity.value = draft.capacity; nf.notes.value = draft.notes; }
        nf.addEventListener('input', () => { dirty = true; });
      }
      if (focus) {
        const el = focus.id ? $('#' + focus.id) : nf && nf.querySelector(`[name="${focus.name}"]`);
        if (el) { el.focus(); try { if (focus.start != null) el.setSelectionRange(focus.start, focus.end); } catch (e) { /* not a text field */ } }
      }
      if (mState) paintResult();
    };
    const paintResult = () => {
      const box = $('#mResult');
      if (!box || !mState) return;
      if (mState.error) return mount(box, errBox(mState.error));
      if (!mState.conflicts.length) return mount(box, html`<div class="note good">No bookings are affected.</div><div style="margin-top:10px"><button class="btn" data-act="msave" data-force="0">Save maintenance block</button></div>`);
      mount(box, html`<div class="note bad"><b>${pluralize(mState.conflicts.length, 'booking')} affected</b>
        <ul style="margin:6px 0 0;padding-left:18px">${mState.conflicts.map((x) => html`<li>${x.code}, ${x.customer}, ${dateTime(x.startAt)}${x.paid > 0 ? `, paid ${php(x.paid)}` : ''}</li>`)}</ul>
        <p style="margin-top:8px">Saving cancels these bookings, notifies the players and refunds everything they paid, down payments included.</p></div>
        <div class="row" style="margin-top:10px"><button class="linkbtn" data-act="mkeep">Keep unchanged</button><button class="btn danger" data-act="msave" data-force="1">Cancel affected bookings and save</button></div>`);
    };
    const body = (force, dryRun) => ({ start: $('#mStart').value, end: $('#mEnd').value, reason: $('#mReason').value, force, dryRun });
    A.cday = async (el) => { state.courtDate = addDays(state.courtDate, +el.dataset.n); await draw(false); };
    A.mreview = async () => {
      try { await api(`/admin/courts/${id}/maintenance`, { method: 'POST', body: body(false, true) }); mState = { conflicts: [] }; }
      catch (e) { mState = e.data && e.data.conflicts ? { conflicts: e.data.conflicts } : { error: e.message, conflicts: [] }; }
      paintResult();
    };
    A.mkeep = () => { mState = null; $('#mResult').innerHTML = ''; };
    A.msave = async (el) => {
      const out = await api(`/admin/courts/${id}/maintenance`, { method: 'POST', body: body(el.dataset.force === '1', false) });
      toast(out.cancelled ? `Maintenance saved. ${pluralize(out.cancelled, 'booking')} cancelled and refunded.` : 'Maintenance saved.');
      mState = null; await draw(false); refreshAlerts().catch(() => {});
    };
    A.mavail = async () => { await api(`/admin/courts/${id}/available`, { method: 'POST' }); toast('Court is available again.'); await draw(false); };
    A.mremove = async (el) => {
      if (!(await confirmDialog({ title: 'Remove this block?', message: 'The court time opens up again.', confirmText: 'Remove block', danger: true }))) return;
      await api(`/admin/maintenance/${el.dataset.id}`, { method: 'DELETE' });
      toast('Maintenance block removed.'); await draw(false);
    };
    A._cdetail = () => draw(true);
    A._cclean = () => { dirty = false; };
    await draw(false);
    poll(() => draw(true), 15000);
  }

  // The review screen: every future booking on a court, with a way to move each one or cancel it with a full refund.
  let review = null;
  async function paintReview() {
    const d = await api(`/admin/courts/${review.id}/impact`);
    review.data = d;
    const b = d.bookings;
    mount(review.handle.body, html`<div class="stack">
      <p class="muted">Upcoming bookings on <b>${d.court.name}</b>. Move a booking to another court at the same time and price, or cancel it. A cancellation made by the facility refunds everything the player paid, down payment included.</p>
      ${d.sessionRunning ? html`<div class="note warn">A session is running on this court right now. Finish it before deleting the court.</div>` : ''}
      ${d.queueHold ? html`<div class="note warn">A walk-in group is heading to this court. Skip or remove them first.</div>` : ''}
      ${b.length ? b.map((r) => html`<div class="card" style="padding:14px"><div class="row between" style="align-items:flex-start">
        <div><b>${r.code}</b> ${resPill(r.status)}<div class="muted small">${r.customerName}, ${dateShort(r.startAt)}, ${time12(r.startAt)} to ${time12(r.endAt)}<br>Paid ${php(r.paid)} of ${php(r.total)}</div></div>
        <div class="row" style="justify-content:flex-end">
          ${r.status === 'checked_in' ? html`<span class="pill green">Playing now</span>`
    : html`${r.alternatives.length ? html`<select data-rvsel="${r.id}" aria-label="Move ${r.code} to" style="min-height:34px">${r.alternatives.map((a) => html`<option value="${a.id}">${a.name}</option>`)}</select><button class="btn sm" data-act="rvmove" data-id="${r.id}">Move</button>` : html`<span class="muted small">No other court is free then</span>`}
          <button class="btn danger ghost sm" data-act="rvcancel" data-id="${r.id}">Cancel and refund in full</button>`}</div></div></div>`)
    : html`<div class="note good">No upcoming bookings on this court.</div>`}
      <div class="modal-foot"><button class="btn" data-close>Done</button></div></div>`);
  }
  async function openReview(id) {
    const handle = modal('Review upcoming bookings', html`<p class="muted">Loading...</p>`, { wide: true, onClose: () => { review = null; if (A._cdetail) A._cdetail().catch(() => {}); if (A._cdraw) A._cdraw().catch(() => {}); refreshAlerts().catch(() => {}); } });
    review = { id, handle };
    await paintReview();
  }
  A.creview = (el) => openReview(+el.dataset.id);
  A.rvmove = async (el) => {
    const sel = $(`select[data-rvsel="${el.dataset.id}"]`, review.handle.el);
    await api(`/admin/reservations/${el.dataset.id}/move`, { method: 'POST', body: { courtId: +sel.value } });
    toast('Booking moved. The player was notified.');
    await paintReview();
  };
  A.rvcancel = async (el) => {
    const r = review.data.bookings.find((x) => x.id === +el.dataset.id);
    if (!(await confirmDialog({ title: `Cancel ${r.code}?`, message: `${r.customerName}'s booking will be cancelled and ${r.paid > 0 ? `${php(r.paid)} will be refunded in full` : 'nothing was paid, so there is nothing to refund'}.`, confirmText: 'Cancel booking', cancelText: 'Keep booking', danger: true }))) return;
    await api(`/admin/reservations/${r.id}/cancel`, { method: 'POST', body: { cause: 'staff', note: `${review.data.court.name} is no longer available.` } });
    toast(r.paid > 0 ? 'Cancelled. A full refund is waiting in Refunds.' : 'Booking cancelled.');
    await paintReview();
  };

  A.cretire = async (el) => {
    const id = +el.dataset.id;
    const d = await api(`/admin/courts/${id}/impact`);
    modal(`Retire ${d.court.name}?`, html`<div class="stack">
      <p>A retired court takes <b>no new bookings</b>, from players or staff. Bookings already made stay as they are, so those players can still be checked in.</p>
      ${d.bookings.length ? html`<div class="note warn"><b>${pluralize(d.bookings.length, 'upcoming booking')}</b> on this court. Review them to move players to another court or cancel with a full refund.</div>` : html`<div class="note good">No upcoming bookings on this court.</div>`}
      <div class="modal-foot"><button class="btn ghost" data-close>Keep it open</button>
        ${d.bookings.length ? html`<button class="btn ghost" data-act="creviewclose" data-id="${id}">Review bookings first</button>` : ''}
        <button class="btn danger" data-act="cretirego" data-id="${id}">Retire court</button></div></div>`);
  };
  A.creviewclose = (el) => { DS.closeAllModals(); return openReview(+el.dataset.id); };
  A.cretirego = async (el) => {
    await api(`/admin/courts/${el.dataset.id}/retire`, { method: 'POST' });
    DS.closeAllModals(); toast('Court retired.'); await A._cdetail();
  };
  A.creopen = async (el) => { await api(`/admin/courts/${el.dataset.id}/reopen`, { method: 'POST' }); toast('Court reopened. It takes bookings again.'); await A._cdetail(); };
  A.cdelete = async (el) => {
    const id = +el.dataset.id;
    const d = await api(`/admin/courts/${id}/impact`);
    if (d.bookings.length || d.sessionRunning || d.queueHold) {
      modal(`${d.court.name} cannot be deleted yet`, html`<div class="stack">
        <p>Before deleting a court, it needs to be clear of:</p>
        <ul style="margin:0;padding-left:18px">${d.bookings.length ? html`<li>${pluralize(d.bookings.length, 'upcoming booking')} (move them or cancel with a full refund)</li>` : ''}${d.sessionRunning ? html`<li>a session that is running now</li>` : ''}${d.queueHold ? html`<li>a walk-in group heading to this court</li>` : ''}</ul>
        <div class="modal-foot"><button class="btn ghost" data-close>Close</button>${d.bookings.length ? html`<button class="btn" data-act="creviewclose" data-id="${id}">Review bookings</button>` : ''}</div></div>`);
      return;
    }
    modal(`Delete ${d.court.name}?`, html`<form class="stack" data-submit="courtdelete" data-id="${id}" data-name="${d.court.name}">
      <div class="note bad">Deleting hides this court everywhere. You can restore it within 30 days, and it comes back as Retired.</div>
      <label class="field"><span>Type <b>${d.court.name}</b> to confirm</span><input name="typed" autocomplete="off" id="delTyped" required></label>
      <div class="modal-foot"><button class="btn ghost" type="button" data-close>Cancel</button><button class="btn danger" type="submit" id="delBtn" disabled>Delete court</button></div></form>`);
    $('#delTyped').addEventListener('input', (e) => { $('#delBtn').disabled = e.target.value.trim().toLowerCase() !== d.court.name.toLowerCase(); });
  };

  /* ================= queue control (walk-ins) ================= */
  let qd = null;
  async function queuePage() {
    const draw = async () => {
      qd = await api('/admin/queue');
      const head = qd.entries.find((e) => e.position === 1);
      // Nothing picked yet (or the picked group left the list): select the first group in line.
      if (!qd.entries.find((e) => e.id === state.qSel)) state.qSel = head ? head.id : null;
      const sel = qd.entries.find((e) => e.id === state.qSel) || null;
      const eligible = qd.courts.filter((c) => c.eligible);
      if (!eligible.find((c) => c.id === state.callCourt)) state.callCourt = eligible[0] ? eligible[0].id : null;
      const waitingSel = sel && sel.status === 'waiting';
      const canCall = waitingSel && eligible.length > 0;
      const allClosed = qd.courts.length > 0 && qd.courts.every((c) => c.closedNow);
      const playing = sel && sel.status === 'playing';
      mount(view, html`
        <div class="page-head"><div><h1>Queue Control</h1><p>Walk-in groups are added here by staff. Check court availability before calling a group.</p></div><button class="btn" data-act="walkin">Add walk-in</button></div>
        <div class="card"><h2>Courts right now</h2><div class="row" style="margin-top:10px">${qd.courts.length ? qd.courts.map((c) => html`<span class="pill ${PILL[c.state]}">${c.name}: ${c.eligible ? (c.freeMinutes && c.freeMinutes < 180 ? `free for ${c.freeMinutes} min` : 'free') : c.hold ? `held for ${c.hold.group}` : c.state === 'available' ? (c.closedNow ? 'closed' : 'free but a booking is close') : DS.STATE_LABEL[c.state].toLowerCase()}</span>`) : html`<span class="muted">No open courts.</span>`}</div>
          ${allClosed ? html`<p class="muted small" style="margin-top:10px">The facility is outside its operating hours, so no group can be called right now.</p>` : ''}</div>
        <div class="card section"><h2>${sel ? html`Selected entry: ${sel.code}, ${sel.groupName}` : 'Selected entry'}</h2>
          ${sel ? html`<p class="muted" style="margin:6px 0 14px">${sel.groupSize} players, ${sel.format}${sel.position ? `, position ${sel.position}` : ''}, <span class="pill ${QPILL[sel.status][0]}">${QPILL[sel.status][1]}</span>${sel.courtName ? `, ${sel.courtName}` : ''}</p>
            ${playing ? html`<div class="note ${sel.owed > 0 ? 'warn' : 'good'}" style="margin-bottom:12px">Session price <b>${php(sel.amountDue)}</b>, paid <b>${php(sel.paid)}</b>${sel.owed > 0 ? html`, <b>owes ${php(sel.owed)}</b>` : ', all paid'}.
              ${sel.extension ? (sel.extension.allowed ? html` An extra hour is available for <b>${php(sel.extension.price)}</b>, paid in full.` : html` Extra hour: ${sel.extension.reason}`) : ''}</div>` : ''}
            <div class="row">
              ${waitingSel ? html`<select id="callCourt" class="input" style="width:auto" aria-label="Court to assign" ${eligible.length ? '' : 'disabled'}>${eligible.length ? eligible.map((c) => html`<option value="${c.id}" ${c.id === state.callCourt ? 'selected' : ''}>${c.name}</option>`) : html`<option>${allClosed ? 'Closed right now' : 'No court is free'}</option>`}</select>` : ''}
              <button class="btn" data-act="qcall" ${canCall ? '' : 'disabled'}>${waitingSel && sel.position !== 1 ? 'Call this group' : 'Call next'}</button>
              <button class="btn ghost" data-act="qskip" ${sel.status === 'called' ? '' : 'disabled'}>Skip</button>
              <button class="btn danger" data-act="qremove" ${['waiting', 'called', 'checked_in'].includes(sel.status) ? '' : 'disabled'}>Remove</button></div>
            <div class="row" style="margin-top:10px">
              <button class="btn ghost" data-act="qcheckin" ${sel.status === 'called' ? '' : 'disabled'}>Mark checked in</button>
              <button class="btn ghost" data-act="qstart" ${sel.status === 'checked_in' ? '' : 'disabled'}>Start session</button>
              <button class="btn ghost" data-act="qpay" ${playing && sel.owed > 0 ? '' : 'disabled'}>Record payment</button>
              <button class="btn ghost" data-act="qextend" ${playing && sel.extension && sel.extension.allowed ? '' : 'disabled'}>Add 1 hour</button>
              <button class="btn ghost" data-act="qfinish" ${playing && sel.owed <= 0 ? '' : 'disabled'}>Finish session</button></div>
            <p class="muted small" style="margin-top:12px">${waitingSel && sel.position !== 1 ? `${head ? `${head.code} (${head.groupName})` : 'Another group'} has been waiting longer. You can still call this group first; you will be asked to confirm, and it is noted in the activity log.` : waitingSel && !eligible.length ? (allClosed ? 'Groups can be called during operating hours.' : 'No court is free for a walk-in right now. Courts with a booking starting soon are kept for that booking.') : sel.status === 'called' ? `Waiting for a response until ${time12(sel.deadline)}. The group is skipped automatically after that.` : playing && sel.owed > 0 ? 'A session cannot be finished while the group still owes money. Walk-in groups always pay the full price.' : 'Check-in unlocks after a group is called. Starting needs a check-in and takes the full payment.'}</p>`
    : html`<p class="muted" style="margin-top:6px">Select a group from the list below.</p>`}</div>
        <div class="card section">${qd.entries.length ? html`<div class="table-wrap"><table class="tbl"><thead><tr><th>Queue and position</th><th>Group and size</th><th>Arrival and wait</th><th>Status</th><th>Assigned court</th><th>Payment</th></tr></thead><tbody>
          ${qd.entries.map((e) => html`<tr class="pick ${e.id === state.qSel ? 'sel' : ''}" data-act="qsel" data-id="${e.id}"><td><b>${e.code}</b>${e.position && html` <span class="muted">#${e.position}</span>`}</td>
            <td>${e.groupName}<div class="sub">${e.groupSize} players, ${e.format}</div></td><td>${time12(e.joinedAt)}<div class="sub">${e.waitMinutes} min</div></td>
            <td><span class="pill ${QPILL[e.status][0]}">${QPILL[e.status][1]}</span></td><td>${e.courtName || 'Not assigned'}</td>
            <td>${e.status === 'playing' ? (e.owed > 0 ? html`<span class="pill amber">Owes ${php(e.owed)}</span>` : html`<span class="pill green">Paid ${php(e.paid)}</span>`) : html`<span class="muted">-</span>`}</td></tr>`)}</tbody></table></div>`
    : html`<div class="empty"><h3>The queue is empty</h3><p>When a walk-in group arrives, press "Add walk-in" to put them in line.</p></div>`}</div>`);
      const cc = $('#callCourt');
      if (cc) cc.addEventListener('change', (e) => { state.callCourt = +e.target.value; });
    };
    await draw();
    A._qdraw = draw;
    // The live refresh waits while staff are using the court picker, so it never closes or resets it.
    poll(() => (document.activeElement && document.activeElement.id === 'callCourt' ? Promise.resolve() : draw()), 5000);
  }
  const qdo = (path, body) => async () => {
    await api(`/admin/queue/${state.qSel}/${path}`, { method: 'POST', body });
    await A._qdraw();
  };
  A.qsel = async (el) => { state.qSel = +el.dataset.id; await A._qdraw(); };
  A.qcall = async () => {
    const cc = $('#callCourt');
    if (cc && cc.value) state.callCourt = +cc.value;
    const call = (skipAhead) => api(`/admin/queue/${state.qSel}/call`, { method: 'POST', body: { courtId: state.callCourt, skipAhead } });
    try { await call(false); } catch (e) {
      if (!e.data || !e.data.needsConfirm) throw e;
      const sel = qd.entries.find((x) => x.id === state.qSel);
      const ok = await confirmDialog({
        title: `Call ${sel ? sel.code : 'this group'} ahead of the line?`,
        message: `${e.data.first.code} (${e.data.first.group}) has been waiting longer. This is noted in the activity log. Reservations are not affected.`,
        confirmText: 'Call this group',
      });
      if (!ok) return;
      await call(true);
    }
    toast('Group called.'); await A._qdraw();
  };
  A.qcheckin = async () => { await qdo('checkin')(); toast('Checked in.'); };
  A.qfinish = async () => { await qdo('finish')(); toast('Session finished.'); };
  A.qskip = async () => { if (await confirmDialog({ title: 'Skip this group?', message: 'They lose their turn.', confirmText: 'Skip group', danger: true })) { await qdo('skip')(); toast('Group skipped.'); } };
  A.qremove = async () => { if (await confirmDialog({ title: 'Remove this group?', message: 'They will be taken out of the queue.', confirmText: 'Remove group', danger: true })) { await qdo('remove')(); toast('Group removed.'); } };
  A.walkin = () => modal('Add walk-in group', html`<form class="stack" data-submit="walkin">
    ${field('Group label', html`<input name="groupName" maxlength="80" placeholder="Group F">`)}
    ${field('Players', html`<select name="groupSize"><option value="4">4 players (doubles)</option><option value="2">2 players (singles)</option></select>`)}
    <p class="muted small">Walk-in groups pay the full price for their session when it starts.</p>
    <div class="modal-foot"><button class="btn ghost" type="button" data-close>Cancel</button><button class="btn" type="submit">Add to end of queue</button></div></form>`);
  A.qstart = async () => {
    const [q, methods] = await Promise.all([api(`/admin/queue/${state.qSel}/quote`), getMethods()]);
    const x = q.quote;
    modal('Start session', html`<form class="stack" data-submit="qstart">
      <div class="note"><b>${x.courtName}</b>, ${x.minutes} minutes, until ${time12(x.endAt)}.<div style="margin-top:6px">Walk-in groups pay the full price: <b style="font-size:1.25rem">${php(x.price)}</b></div></div>
      ${payPicker({ methods, modes: ['cash', 'online', 'pending'], def: 'cash', laterLabel: 'Pay later', laterText: 'The session starts now and the money is recorded afterwards. It must be paid before the session can be finished.' })}
      <div class="modal-foot"><button class="btn ghost" type="button" data-close>Cancel</button><button class="btn" type="submit">Start session</button></div></form>`);
  };
  A.qpay = async () => {
    const e = qd.entries.find((x) => x.id === state.qSel);
    const methods = await getMethods();
    modal('Record payment', html`<form class="stack" data-submit="qpay">
      <div class="note warn">${e.groupName} still owes <b style="font-size:1.25rem">${php(e.owed)}</b>.</div>
      ${payPicker({ methods })}
      <div class="modal-foot"><button class="btn ghost" type="button" data-close>Cancel</button><button class="btn" type="submit">Record ${php(e.owed)}</button></div></form>`);
  };
  A.qextend = async () => {
    const e = qd.entries.find((x) => x.id === state.qSel);
    const methods = await getMethods();
    modal('Add 1 hour', html`<form class="stack" data-submit="qextend">
      <div class="note">${e.groupName} can keep playing for one more hour. Walk-in groups pay for it in full, right now: <b style="font-size:1.25rem">${php(e.extension.price)}</b></div>
      ${payPicker({ methods })}
      <div class="modal-foot"><button class="btn ghost" type="button" data-close>Cancel</button><button class="btn" type="submit">Add 1 hour</button></div></form>`);
  };

  /* ================= reservations, payments, refunds, problems ================= */
  const RTABS = [['all', 'All bookings'], ['payments', 'Payments to confirm'], ['refunds', 'Refunds'], ['problems', 'Problems']];
  const COUNT_KEY = { payments: 'payments', refunds: 'refunds', problems: 'issues' };
  const SUBS = {
    payments: [['submitted', 'To confirm'], ['confirmed', 'Confirmed'], ['rejected', 'Rejected']],
    refunds: [['pending', 'To send'], ['sent', 'Sent']],
    problems: [['under_review', 'Under review'], ['resolved', 'Resolved'], ['dismissed', 'Closed without action']],
  };
  const hourOptions = (date, sel) => {
    const h = cfg.hours[new Date(`${date}T00:00:00Z`).getUTCDay()];
    if (!h || h.closed) return [];
    const first = Math.ceil((+h.open.slice(0, 2) * 60 + +h.open.slice(3, 5)) / 60), end = Math.floor((+h.close.slice(0, 2) * 60 + +h.close.slice(3, 5)) / 60);
    // Today: leave out start times that have already passed (a booking being edited keeps its own time).
    const now = DS.manilaNow();
    const nowHour = date === now.slice(0, 10) ? +now.slice(11, 13) + (now.slice(14) > '00:00' ? 1 : 0) : 0;
    const out = [];
    for (let i = first; i < end; i++) {
      if (i < nowHour && i !== sel) continue;
      out.push(html`<option value="${i}" ${i === sel ? 'selected' : ''}>${hourLabel(i)}</option>`);
    }
    if (!out.length) out.push(html`<option value="" disabled selected>No times left today</option>`);
    return out;
  };
  const subRow = (tab) => html`<div class="chips" style="margin-bottom:14px">${SUBS[tab].map(([k, l]) => html`<button class="chip ${state.res.sub[tab] === k ? 'on' : ''}" data-act="rsub" data-t="${tab}" data-k="${k}">${l}</button>`)}</div>`;
  const thumb = (url, title) => (url ? html`<img class="thumb" src="${url}" alt="${title}" data-act="zoom" data-src="${url}" data-title="${title}">` : '');
  const emptyCard = (h, p) => html`<div class="empty card"><h3>${h}</h3><p>${p}</p></div>`;
  const pg = (d) => ({ ...d, pageSize: 10 });

  async function reservations(v, rest, params) {
    const F = state.res;
    if (F.date === null) F.date = today();
    if (['all', 'payments', 'refunds', 'problems'].includes(params.tab)) { F.tab = params.tab; F.page = 1; }
    mount(view, html`<div class="page-head"><div><h1>Reservation Management</h1><p>Check players in, confirm payments, send refunds and sort out problems.</p></div><button class="btn" data-act="rnew">Create reservation</button></div>
      <div class="subtabs" id="resTabs"></div><div id="resBody" style="margin-top:16px"></div>`);
    A._paintTabs = paintTabs;
    paintTabs();
    await renderTab();
    if (params.new) { history.replaceState(null, '', '#/reservations'); A.rnew(); }
  }
  function paintTabs() {
    const el = $('#resTabs');
    if (!el) return;
    mount(el, RTABS.map(([k, l]) => { const n = COUNT_KEY[k] ? state.counts[COUNT_KEY[k]] : 0; return html`<button class="${state.res.tab === k ? 'on' : ''}" data-act="rtab" data-t="${k}">${l}${n ? html`<span class="n">${n}</span>` : ''}</button>`; }));
  }
  async function renderTab() {
    stopTab(); pageFn = null;
    await ({ all: renderAll, payments: renderPayments, refunds: renderRefunds, problems: renderProblems })[state.res.tab]();
  }
  A.rtab = async (el) => { state.res.tab = el.dataset.t; state.res.page = 1; paintTabs(); await renderTab(); };
  A.rsub = async (el) => { state.res.sub[el.dataset.t] = el.dataset.k; state.res.page = 1; await renderTab(); };
  const afterMoney = async () => { await A._reload(); refreshAlerts().catch(() => {}); };

  /* ----- All bookings ----- */
  let rData = null;
  async function renderAll() {
    const F = state.res;
    const cl = await getCourts();
    mount($('#resBody'), html`<div class="card"><div class="fields2 f5">
        ${field('Search customer or reference', html`<input id="fq" placeholder="Name, email or PB reference" value="${F.q}">`)}
        ${field('Date', html`<input id="fd" type="date" value="${F.date}">`)}
        ${field('Court', html`<select id="fc"><option value="">All courts</option>${cl.map((c) => html`<option value="${c.id}" ${String(c.id) === String(F.courtId) ? 'selected' : ''}>${c.name}${c.retired ? ' (retired)' : ''}</option>`)}</select>`)}
        ${field('Booking status', html`<select id="fs"><option value="">All statuses</option>${Object.entries(STATUS_LABEL).map(([k, l]) => html`<option value="${k}" ${F.status === k ? 'selected' : ''}>${l}</option>`)}</select>`)}
        ${field('Payment', html`<select id="fp"><option value="">Any payment</option>${[['pending', 'Nothing paid yet'], ['partial', 'Down payment paid'], ['paid', 'Paid in full']].map(([k, l]) => html`<option value="${k}" ${F.pay === k ? 'selected' : ''}>${l}</option>`)}</select>`)}
      </div><div style="margin-top:12px"><button class="linkbtn" data-act="rclear">Clear filters (show all dates)</button></div></div>
      <div class="card section" id="rList"></div><div class="section" id="rSel"></div>`);
    const apply = () => { F.page = 1; loadRes(); };
    $('#fq').addEventListener('input', debounce((e) => { F.q = e.target.value; apply(); }, 300));
    $('#fd').addEventListener('change', (e) => { F.date = e.target.value; apply(); });
    $('#fc').addEventListener('change', (e) => { F.courtId = e.target.value; apply(); });
    $('#fs').addEventListener('change', (e) => { F.status = e.target.value; apply(); });
    $('#fp').addEventListener('change', (e) => { F.pay = e.target.value; apply(); });
    pageFn = (p) => { F.page = p; loadRes(); };
    A._reload = () => loadRes(true);
    await loadRes();
    startTab(() => loadRes(true), 10000);
  }
  async function loadRes() {
    const F = state.res;
    rData = await api('/admin/reservations' + qs({ q: F.q, date: F.date, courtId: F.courtId, status: F.status, pay: F.pay, page: F.page }));
    state.counts = rData.counts; paintTabs();
    if (F.sel) { const f = rData.items.find((r) => r.id === F.sel.id); if (f) F.sel = f; else { try { F.sel = (await api(`/admin/reservations/${F.sel.id}`)).reservation; } catch (e) { F.sel = null; } } }
    paintRes();
  }
  const planText = (r) => (r.source === 'onsite' ? 'Booked by staff' : r.plan === 'down' ? 'Online, down payment' : 'Online, full payment');
  function selPanel(r) {
    const canPay = ['confirmed', 'checked_in', 'completed'].includes(r.status) && r.balance > 0;
    const review = r.issues.find((i) => i.status === 'under_review');
    return html`<div class="card"><h2>Selected reservation: ${r.code}</h2>
      <div class="grid2" style="margin-top:12px"><div class="stack">
        <p><span class="muted">Customer</span><br>${r.customerName}${r.email ? html` <span class="muted">(${r.email})</span>` : html` <span class="muted">(walk-in, no account)</span>`}</p>
        <p><span class="muted">Court and time</span><br>${r.courtName}, ${dateShort(r.startAt)}, ${time12(r.startAt)} to ${time12(r.endAt)}</p>
        <p><span class="muted">Players</span><br>${r.players}</p>
        <p><span class="muted">How it was booked</span><br>${planText(r)}${r.parentCode ? `, extra hour after ${r.parentCode}` : ''}</p>
        ${r.status === 'awaiting_payment' ? html`<div class="note warn">Waiting for the online payment. The slot is held until <b>${time12(r.holdUntil)}</b>.</div>` : ''}
        ${r.status === 'payment_submitted' ? html`<div class="note">A receipt was sent and is waiting for you. <button class="linkbtn" data-act="rtab" data-t="payments">Open Payments to confirm</button></div>` : ''}
        ${review ? html`<div class="note warn"><b>Problem reported:</b> ${review.message} <button class="linkbtn" data-act="rtab" data-t="problems">Open Problems</button></div>` : ''}
        ${r.cancelNote ? html`<div class="note">${r.cancelNote}</div>` : ''}</div>
        <div class="stack"><p><span class="muted">Booking and payment</span><br>${resPill(r.status)} ${payPill(r)}</p>
          <dl class="kv"><dt>Court total</dt><dd>${php(r.total)}</dd><dt>Paid</dt><dd>${php(r.paid)}</dd><dt>Balance</dt><dd>${php(r.balance)}</dd></dl>
          ${r.payments.length ? html`<div><b>Payments</b>${r.payments.map((p) => html`<div class="pay-row"><span>${p.kindLabel} <b>${php(p.amount)}</b> <span class="muted">${p.method || ''}</span><br><span class="muted small">${dateTime(p.createdAt)}${p.rejectReason ? ` | Rejected: ${p.rejectReason}` : ''}</span></span>
            <span class="row">${thumb(p.proofUrl, 'Receipt screenshot')}${p.status === 'confirmed' ? html`<button class="btn ghost sm" data-act="arcpt" data-id="${p.id}">Receipt</button>${p.proofUrl ? '' : html`<button class="linkbtn danger" data-act="rundo" data-id="${p.id}">Undo</button>`}`
    : p.status === 'rejected' ? html`<span class="pill red">Rejected</span>` : html`<span class="pill blue">To confirm</span>`}</span></div>`)}</div>` : ''}
          ${r.refunds.length ? html`<div><b>Refunds</b>${r.refunds.map((f) => html`<div class="pay-row"><span><b>${php(f.amount)}</b> <span class="muted">${f.status === 'sent' ? `sent to ${f.method}` : 'waiting to be sent'}</span></span>
            ${f.status === 'sent' ? html`<button class="btn ghost sm" data-act="arfrcpt" data-id="${f.id}">Refund receipt</button>` : html`<button class="btn sm" data-act="rtab" data-t="refunds">Send refund</button>`}</div>`)}</div>` : ''}
          <div class="row"><button class="btn sm" data-act="rdo" data-do="checkin" ${r.canCheckIn ? '' : 'disabled'}>Check in</button>
            <button class="btn ghost sm" data-act="rdo" data-do="noshow" ${r.canNoShow ? '' : 'disabled'}>No-show</button>
            <button class="btn ghost sm" data-act="rdo" data-do="complete" ${r.canComplete ? '' : 'disabled'}>Completed</button></div>
          <div class="row"><button class="btn ghost sm" data-act="rpaybal" ${canPay ? '' : 'disabled'}>Record payment${canPay ? ` (${php(r.balance)})` : ''}</button>
            <button class="btn ghost sm" data-act="redit" ${r.status === 'confirmed' ? '' : 'disabled'}>Edit / reschedule</button>
            <button class="btn danger ghost sm" data-act="rcancel" ${r.canCancelStaff ? '' : 'disabled'}>Cancel booking</button></div>
          <p class="muted small">Check-in opens 15 minutes before the start. No-show opens 15 minutes after the start. Cancelling a booking handles any refund for you.</p></div></div></div>`;
  }
  function paintRes() {
    const F = state.res;
    if (!$('#rList')) return;
    mount($('#rList'), rData.items.length ? html`<div class="table-wrap"><table class="tbl"><thead><tr><th>Reference and customer</th><th>Court and date</th><th>Start and duration</th><th>Booking</th><th>Payment</th></tr></thead><tbody>
      ${rData.items.map((r) => html`<tr class="pick ${F.sel && F.sel.id === r.id ? 'sel' : ''}" data-act="rsel" data-id="${r.id}"><td><b>${r.code}</b><div class="sub">${r.customerName}</div></td>
        <td>${r.courtName}<div class="sub">${dateShort(r.startAt)}</div></td><td>${time12(r.startAt)}<div class="sub">${r.durationHours} ${r.durationHours === 1 ? 'hour' : 'hours'}</div></td><td>${resPill(r.status)}</td><td>${payPill(r)}</td></tr>`)}</tbody></table></div>${pager(rData, 'reservations')}`
      : html`<div class="empty"><h3>No reservations found</h3><p>Try another date or clear the filters.</p></div>`);
    mount($('#rSel'), F.sel ? selPanel(F.sel) : html`<div class="note">Select a reservation to check in, take a payment, edit or cancel it.</div>`);
  }
  A.rsel = (el) => { state.res.sel = rData.items.find((r) => r.id === +el.dataset.id); paintRes(); };
  A.rclear = async () => { Object.assign(state.res, { q: '', date: '', courtId: '', status: '', pay: '', page: 1 }); await renderTab(); };
  A.rdo = async (el) => { await api(`/admin/reservations/${state.res.sel.id}/${el.dataset.do}`, { method: 'POST' }); toast({ checkin: 'Checked in.', noshow: 'Marked as no-show.', complete: 'Marked as completed.' }[el.dataset.do]); await loadRes(); };
  A.rundo = async (el) => {
    if (!(await confirmDialog({ title: 'Undo this payment?', message: 'Use this only for a payment recorded by mistake. It is removed from the booking and the books.', confirmText: 'Undo payment', danger: true }))) return;
    await api(`/admin/payments/${el.dataset.id}/undo`, { method: 'POST' });
    toast('Payment removed.'); await loadRes();
  };
  A.rpaybal = async () => {
    const r = state.res.sel;
    const methods = await getMethods();
    modal('Record payment', html`<form class="stack" data-submit="rpaybal" data-id="${r.id}">
      <div class="note warn">${r.customerName} owes <b style="font-size:1.25rem">${php(r.balance)}</b> for ${r.code}. This is the rest of the court total, paid at the facility.</div>
      ${payPicker({ methods })}
      <div class="modal-foot"><button class="btn ghost" type="button" data-close>Cancel</button><button class="btn" type="submit">Record ${php(r.balance)}</button></div></form>`);
  };
  A.rcancel = async () => {
    const r = state.res.sel;
    const pv = await api(`/admin/reservations/${r.id}/cancel-preview`);
    if (!(pv.player.paid > 0)) {
      if (!(await confirmDialog({ title: `Cancel ${r.code}?`, message: `${r.customerName}'s booking will be cancelled and they will be notified. Nothing was paid, so there is nothing to refund.`, confirmText: 'Cancel booking', cancelText: 'Keep booking', danger: true }))) return;
      await api(`/admin/reservations/${r.id}/cancel`, { method: 'POST', body: { cause: 'player' } });
      toast('Booking cancelled.'); await loadRes(); refreshAlerts().catch(() => {});
      return;
    }
    modal(`Cancel ${r.code}?`, html`<form class="stack" data-submit="rcancel" data-id="${r.id}">
      <p>${r.customerName} has paid <b>${php(pv.player.paid)}</b>. Who is cancelling this booking?</p>
      <label class="opt"><input type="radio" name="cause" value="player" checked><span class="grow"><b>The customer asked to cancel</b><span class="muted">${pv.player.explain}</span><b>Refund: ${php(pv.player.amount)}</b></span></label>
      <label class="opt"><input type="radio" name="cause" value="staff"><span class="grow"><b>The facility is cancelling</b><span class="muted">${pv.staff.explain}</span><b>Refund: ${php(pv.staff.amount)}</b></span></label>
      ${field('Note for the player (optional)', html`<input name="note" maxlength="150" placeholder="Shown on the booking">`)}
      <div class="modal-foot"><button class="btn ghost" type="button" data-close>Keep booking</button><button class="btn danger" type="submit">Cancel booking</button></div></form>`);
  };

  async function resForm(existing) {
    const [cl, methods] = await Promise.all([getCourts(), getMethods()]);
    const players = existing ? [] : (await api('/admin/players')).players;
    const r = existing;
    const date0 = r ? r.startAt.slice(0, 10) : today();
    const hour0 = r ? +r.startAt.slice(11, 13) : +DS.manilaNow().slice(11, 13);
    const usable = cl.filter((c) => !c.retired || (r && r.courtId === c.id));
    const m = modal(r ? `Edit ${r.code}` : 'Create reservation', html`<form id="rf" class="stack">
      ${!r && html`${field('Player account', html`<select name="userId" id="rUser"><option value="">Walk-in customer (no account)</option>${players.map((p) => html`<option value="${p.id}">${p.name} (${p.email})</option>`)}</select>`)}
        <div id="rNameBox">${field('Customer name', html`<input name="customerName" maxlength="120" placeholder="Full name">`)}</div>`}
      <div class="fields2">${field('Court', html`<select name="courtId">${usable.map((c) => html`<option value="${c.id}" ${r && r.courtId === c.id ? 'selected' : ''}>${c.name}</option>`)}</select>`)}
        ${field('Date', html`<input type="date" name="date" id="rDate" value="${date0}" required>`)}</div>
      <div class="fields2">${field('Start time', html`<select name="hour" id="rHour">${hourOptions(date0, r ? hour0 : -1)}</select>`)}
        ${field('Duration', html`<select name="duration">${Array.from({ length: cfg.rules.maxBookingHours }, (_, i) => html`<option value="${i + 1}" ${r && r.durationHours === i + 1 ? 'selected' : ''}>${i + 1} ${i ? 'hours' : 'hour'}</option>`)}</select>`)}</div>
      ${field('Players', html`<select name="players">${[1, 2, 3, 4].map((n) => html`<option value="${n}" ${(r ? r.players : 4) === n ? 'selected' : ''}>${n}</option>`)}</select>`)}
      ${!r && html`<div><b>Payment</b><p class="muted small" style="margin:2px 0 8px">Bookings made by staff are confirmed straight away. The court total is the full price.</p>
        ${payPicker({ methods, modes: ['pending', 'cash', 'online'], def: 'pending', laterLabel: 'Pay later at the facility', laterText: 'Nothing is paid now. Record the payment when the customer pays.' })}</div>`}
      <div id="rfOut"></div>
      <div class="modal-foot"><button class="btn ghost" type="button" data-close>Cancel</button>
        ${r ? html`<button class="btn" type="submit" id="rfBtn">Review changes</button>` : html`<button class="btn" type="submit">Create reservation</button>`}</div></form>`);
    const f = $('#rf', m.el);
    const user = $('#rUser', m.el);
    if (user) user.addEventListener('change', () => { $('#rNameBox', m.el).classList.toggle('hidden', !!user.value); });
    $('#rDate', m.el).addEventListener('change', (e) => { $('#rHour', m.el).innerHTML = DS.render(hourOptions(e.target.value, -1)); });
    let confirmed = false;
    f.addEventListener('input', () => { confirmed = false; if (r) { $('#rfBtn', m.el).textContent = 'Review changes'; $('#rfOut', m.el).innerHTML = ''; } });
    f.addEventListener('submit', async (e) => {
      e.preventDefault();
      const d = Object.fromEntries(new FormData(f));
      const body = { courtId: +d.courtId, date: d.date, hour: +d.hour, duration: +d.duration, players: +d.players, userId: d.userId ? +d.userId : null, customerName: d.customerName };
      try {
        if (r) {
          const out = await api(`/admin/reservations/${r.id}`, { method: 'PUT', body: { ...body, dryRun: !confirmed } });
          if (!confirmed) {
            confirmed = true;
            mount($('#rfOut', m.el), html`<div class="note good"><b>This change is available.</b><br>${out.court}, ${dateShort(out.startAt)}, ${time12(out.startAt)} to ${time12(out.endAt)}.<br>
              ${out.priceLocked ? html`The price stays at <b>${php(out.newTotal)}</b> because money was already paid.` : out.priceChanged ? html`Price changes from <b>${php(out.oldTotal)}</b> to <b>${php(out.newTotal)}</b>.` : html`Price stays at <b>${php(out.newTotal)}</b>.`} The customer will be notified.</div>`);
            $('#rfBtn', m.el).textContent = 'Save change and notify';
          } else { m.close(); toast('Reservation updated and customer notified.'); await loadRes(); }
        } else {
          body.payment = readPay(f);
          const out = await api('/admin/reservations', { method: 'POST', body });
          m.close(); toast(`Reservation ${out.code} created.`);
          Object.assign(state.res, { tab: 'all', q: out.code, date: '', courtId: '', status: '', pay: '', page: 1 });
          paintTabs(); await renderTab();
          state.res.sel = rData.items.find((x) => x.code === out.code) || null; paintRes();
        }
      } catch (x) { confirmed = false; mount($('#rfOut', m.el), errBox(x.message)); if (r) $('#rfBtn', m.el).textContent = 'Review changes'; }
    });
  }
  A.rnew = () => resForm(null);
  A.redit = () => resForm(state.res.sel);

  /* ----- Payments to confirm ----- */
  let pData = null;
  async function renderPayments() {
    const F = state.res;
    const load = async () => {
      const sub = F.sub.payments;
      pData = await api('/admin/payments' + qs({ status: sub, page: F.page }));
      mount($('#resBody'), html`${subRow('payments')}
        ${pData.items.length ? html`<div class="stack">${pData.items.map((p) => payCard(p, sub))}</div>${pager(pg(pData), 'payments')}`
    : emptyCard(sub === 'submitted' ? 'Nothing to confirm' : 'Nothing here yet', sub === 'submitted' ? 'When a player sends a payment receipt, it shows up here.' : 'No payments in this list.')}`);
    };
    pageFn = (p) => { F.page = p; load(); };
    A._reload = load;
    await load();
    startTab(load, 8000);
  }
  const payCard = (p, sub) => html`<div class="card stack paycard"><div class="row between" style="align-items:flex-start">
      <div><b>${p.reservation.code}</b> <span class="muted">${p.reservation.customer}</span>${p.reservation.extensionOf ? html` <span class="pill">Extra hour after ${p.reservation.extensionOf}</span>` : ''}
        <div class="muted small">${p.reservation.courtName}, ${dateShort(p.reservation.startAt)}, ${time12(p.reservation.startAt)} to ${time12(p.reservation.endAt)}</div>
        <div class="muted small">Booking total ${php(p.reservation.total)}. Sent ${dateTime(p.createdAt)}</div></div>
      <div style="text-align:right"><div class="big-amt" style="font-size:1.5rem">${php(p.amount)}</div><div class="muted small">${p.kindLabel} via ${p.method}</div></div></div>
    <div class="row">${p.proofUrl ? thumb(p.proofUrl, `Receipt for ${p.reservation.code}`) : html`<span class="muted small">No screenshot</span>`}${p.note ? html`<span class="small">Player's note: <b>${p.note}</b></span>` : ''}${p.proofUrl ? html`<span class="muted small">Tap the picture to enlarge it</span>` : ''}</div>
    ${sub === 'submitted' ? html`<div class="row"><button class="btn" data-act="pconfirm" data-id="${p.id}">${p.confirmLabel}</button><button class="btn danger ghost" data-act="preject" data-id="${p.id}">Reject</button></div>`
    : sub === 'confirmed' ? html`<div class="row"><span class="pill green">Confirmed ${p.confirmedAt ? dateTime(p.confirmedAt) : ''}</span><button class="btn ghost sm" data-act="arcpt" data-id="${p.id}">Receipt (.jpg)</button></div>`
      : html`<div class="note bad"><b>Rejected:</b> ${p.rejectReason || 'No reason given.'}</div>`}</div>`;
  A.pconfirm = async (el) => {
    const p = pData.items.find((x) => x.id === +el.dataset.id);
    if (!(await confirmDialog({ title: p.confirmLabel, message: `Check that ${php(p.amount)} from ${p.reservation.customer} really arrived in ${p.method}. Confirming reserves ${p.reservation.code} for the player.`, confirmText: p.confirmLabel, cancelText: 'Not yet' }))) return;
    await api(`/admin/payments/${p.id}/confirm`, { method: 'POST' });
    toast('Payment confirmed. The booking is reserved.');
    await afterMoney();
  };
  A.preject = (el) => modal('Reject this receipt', html`<form class="stack" data-submit="preject" data-id="${el.dataset.id}">
    <p class="muted">The player is told why and can send a new receipt while their slot is still held.</p>
    <div class="chips">${['The amount does not match the booking.', 'The screenshot is unclear.', 'We did not receive this payment.'].map((t) => html`<button class="chip" type="button" data-act="preason" data-t="${t}">${t.replace(/\.$/, '')}</button>`)}</div>
    ${field('Reason shown to the player', html`<textarea name="reason" id="rjReason" maxlength="200" required placeholder="Write a short reason"></textarea>`)}
    <div class="modal-foot"><button class="btn ghost" type="button" data-close>Cancel</button><button class="btn danger" type="submit">Reject receipt</button></div></form>`);
  A.preason = (el) => { $('#rjReason').value = el.dataset.t; };

  /* ----- Refunds ----- */
  let fData = null;
  async function renderRefunds() {
    const F = state.res;
    const load = async () => {
      const sub = F.sub.refunds;
      fData = await api('/admin/refunds' + qs({ status: sub, page: F.page }));
      mount($('#resBody'), html`${subRow('refunds')}
        ${fData.items.length ? html`<div class="stack">${fData.items.map((f) => refundCard(f, sub))}</div>${pager(pg(fData), 'refunds')}`
    : emptyCard(sub === 'pending' ? 'No refunds waiting' : 'No refunds sent yet', sub === 'pending' ? 'Refunds from cancelled bookings appear here for you to send.' : 'Sent refunds are listed here with their receipts.')}`);
    };
    pageFn = (p) => { F.page = p; load(); };
    A._reload = load;
    await load();
    startTab(load, 8000);
  }
  const refundCard = (f, sub) => html`<div class="card stack"><div class="row between" style="align-items:flex-start">
      <div><b>${f.reservation.code}</b> <span class="muted">${f.reservation.customer}</span>
        <div class="muted small">${f.reservation.courtName}, ${dateShort(f.reservation.startAt)}, ${time12(f.reservation.startAt)}</div>
        <div class="muted small">${f.reason || ''}</div></div>
      <div style="text-align:right"><div class="big-amt" style="font-size:1.5rem">${php(f.amount)}</div><div class="muted small">${f.cause === 'staff' ? 'Facility cancelled: full refund' : 'Customer cancelled'}</div></div></div>
    ${sub === 'pending' ? html`<div><b class="small">Player's saved refund methods</b>
        ${f.savedMethods.length ? html`<div class="mini-list">${f.savedMethods.map((m) => html`<div class="mini-row"><span class="row" style="flex-wrap:nowrap">${thumb(m.qrUrl, `${m.name} QR`)}<span><b>${m.name}</b><br><span class="muted small" style="white-space:pre-line">${m.details || 'QR code only'}</span></span></span></div>`)}</div>`
    : html`<p class="muted small">${f.userId ? 'The player has not saved a refund method. Ask them, or refund in cash at the desk.' : 'This booking has no player account. Ask the customer where to send it, or refund in cash at the desk.'}</p>`}</div>
      <div><button class="btn" data-act="rfsend" data-id="${f.id}">Mark refund sent</button></div>`
    : html`<div class="row"><span class="pill green">Sent ${f.sentAt ? dateTime(f.sentAt) : ''}</span><span class="muted">to ${f.method}</span>${thumb(f.proofUrl, 'Proof of refund')}<button class="btn ghost sm" data-act="arfrcpt" data-id="${f.id}">Refund receipt (.jpg)</button></div>`}</div>`;
  A.rfsend = (el) => {
    const f = fData.items.find((x) => x.id === +el.dataset.id);
    const has = f.savedMethods.length > 0;
    modal('Mark refund sent', html`<form class="stack" data-submit="rfsend" data-id="${f.id}">
      <div class="note">Send <b style="font-size:1.25rem">${php(f.amount)}</b> to ${f.reservation.customer}, then record it here. They get a notification and a refund receipt.</div>
      <b>Where did you send it?</b>
      ${f.savedMethods.map((m, i) => html`<label class="opt"><input type="radio" name="src" value="${m.id}" ${i === 0 ? 'checked' : ''}><span class="grow method">${thumb(m.qrUrl, `${m.name} QR`)}<span><b>${m.name}</b><span class="muted" style="white-space:pre-line">${m.details || ''}</span></span></span></label>`)}
      <label class="opt"><input type="radio" name="src" value="other" ${has ? '' : 'checked'}><span class="grow"><b>${has ? 'Another method, or cash at the desk' : 'Method used (or cash at the desk)'}</b></span></label>
      <div class="stack ${has ? 'hidden' : ''}" data-otherbox>
        ${field('Method name', html`<input name="methodName" maxlength="60" placeholder="GCash, Maya, Cash at the desk...">`)}
        ${field('Account details (optional)', html`<input name="details" maxlength="300" placeholder="Number or account name">`)}</div>
      <label class="field"><span>Photo of the transfer (optional)</span><input type="file" name="proof" accept="image/jpeg,image/png,image/webp" data-img="rfPrev"></label><div id="rfPrev"></div>
      <div class="modal-foot"><button class="btn ghost" type="button" data-close>Cancel</button><button class="btn" type="submit">Mark refund sent</button></div></form>`);
  };

  /* ----- Problems (transaction problems under review) ----- */
  let iData = null;
  async function renderProblems() {
    const F = state.res;
    const load = async () => {
      const sub = F.sub.problems;
      iData = await api('/admin/issues' + qs({ status: sub, page: F.page }));
      mount($('#resBody'), html`${subRow('problems')}
        ${iData.items.length ? html`<div class="stack">${iData.items.map((i) => issueCard(i, sub))}</div>${pager(pg(iData), 'reports')}`
    : emptyCard(sub === 'under_review' ? 'No problems under review' : 'Nothing here yet', sub === 'under_review' ? 'When a player reports a payment problem, it appears here.' : 'No reports in this list.')}`);
    };
    pageFn = (p) => { F.page = p; load(); };
    A._reload = load;
    await load();
    startTab(load, 8000);
  }
  const issueCard = (i, sub) => html`<div class="card stack"><div class="row between" style="align-items:flex-start">
      <div><b>${i.player}</b> ${i.reservation ? html`<span class="muted">about</span> <b>${i.reservation.code}</b> ${resPill(i.reservation.status)}` : ''}
        <div class="muted small">Reported ${dateTime(i.createdAt)}${i.reservation ? `, ${i.reservation.courtName}, ${dateShort(i.reservation.startAt)}, ${time12(i.reservation.startAt)}` : ''}</div></div>
      ${i.reservation ? html`<button class="btn ghost sm" data-act="rgoto" data-code="${i.reservation.code}">Open booking</button>` : ''}</div>
    <div class="note">${i.message}</div>
    ${i.proofUrl ? html`<div class="row">${thumb(i.proofUrl, 'Screenshot from the player')}<span class="muted small">Screenshot from the player</span></div>` : ''}
    ${i.reservation && i.reservation.payments.length ? html`<div><b class="small">Payments on this booking</b>${i.reservation.payments.map((p) => html`<div class="pay-row"><span>${p.kindLabel} <b>${php(p.amount)}</b> <span class="muted">${p.method || ''}, ${dateTime(p.createdAt)}</span></span>
      <span class="row">${thumb(p.proofUrl, 'Receipt screenshot')}<span class="pill ${p.status === 'confirmed' ? 'green' : p.status === 'rejected' ? 'red' : 'blue'}">${p.status === 'confirmed' ? 'Confirmed' : p.status === 'rejected' ? 'Rejected' : 'To confirm'}</span></span></div>`)}</div>` : ''}
    ${sub === 'under_review' ? html`<div class="row"><button class="btn" data-act="iresolve" data-id="${i.id}">Resolve or close</button></div>`
    : html`<div class="note ${sub === 'resolved' ? 'good' : ''}"><b>${sub === 'resolved' ? 'Resolved' : 'Closed without action'}:</b> ${i.adminNote || ''}</div>`}</div>`;
  A.iresolve = (el) => modal('Close this report', html`<form class="stack" data-submit="iresolve" data-id="${el.dataset.id}">
    <p class="muted">Check the booking and its payments first. Fix anything that is wrong (confirm a payment, record a refund), then tell the player what happened.</p>
    <label class="opt"><input type="radio" name="outcome" value="resolved" checked><span class="grow"><b>Resolved</b><span class="muted">The problem was sorted out.</span></span></label>
    <label class="opt"><input type="radio" name="outcome" value="dismissed"><span class="grow"><b>Closed without action</b><span class="muted">Nothing needed fixing.</span></span></label>
    ${field('Note for the player', html`<textarea name="note" maxlength="300" required placeholder="Tell the player what you found"></textarea>`)}
    <div class="modal-foot"><button class="btn ghost" type="button" data-close>Cancel</button><button class="btn" type="submit">Send and close</button></div></form>`);
  A.rgoto = async (el) => {
    Object.assign(state.res, { tab: 'all', q: el.dataset.code, date: '', courtId: '', status: '', pay: '', page: 1, sel: null });
    paintTabs(); await renderTab();
    if (rData.items.length) { state.res.sel = rData.items[0]; paintRes(); }
  };

  /* ================= payment methods ================= */
  let mList = [];
  async function methodsPage() {
    const draw = async () => {
      const d = await api('/admin/payment-methods');
      mList = d.methods;
      mount(view, html`<div class="page-head"><div><h1>Payment Methods</h1><p>Where players send their online payments. Players only see the methods that are switched on.</p></div><button class="btn" data-act="madd">Add payment method</button></div>
        ${d.methods.some((m) => m.enabled) ? '' : html`<div class="note warn" style="margin-bottom:14px"><b>No payment method is switched on.</b> Players cannot reserve a court online until you add one (for example GCash, with its QR code).</div>`}
        ${d.methods.length ? html`<div class="stack">${d.methods.map((m) => html`<div class="card"><div class="row between" style="align-items:flex-start">
          <span class="row" style="flex-wrap:nowrap;align-items:flex-start">${m.qrUrl ? html`<img class="qr" src="${m.qrUrl}" alt="${m.name} QR code" data-act="zoom" data-src="${m.qrUrl}" data-title="${m.name} QR code">` : ''}
            <span><b style="font-size:1.05rem">${m.name}</b> <span class="pill ${m.enabled ? 'green' : ''}">${m.enabled ? 'Shown to players' : 'Switched off'}</span><br><span class="muted" style="white-space:pre-line">${m.details || 'QR code only'}</span></span></span>
          <span class="row"><button class="btn ghost sm" data-act="mtoggle" data-id="${m.id}">${m.enabled ? 'Switch off' : 'Switch on'}</button><button class="btn ghost sm" data-act="medit" data-id="${m.id}">Edit</button><button class="linkbtn danger" data-act="mdel" data-id="${m.id}">Remove</button></span></div></div>`)}</div>`
    : emptyCard('No payment methods yet', 'Add the accounts players can pay to: a name, the account details, and a QR code image if you have one.')}`);
    };
    await draw();
    A._mdraw = draw;
  }
  const methodForm = (m) => modal(m ? `Edit ${m.name}` : 'Add payment method', html`<form class="stack" data-submit="msave" data-id="${m ? m.id : ''}">
    ${field('Name', html`<input name="name" maxlength="60" value="${m ? m.name : ''}" placeholder="GCash, Maya, BDO transfer..." required>`)}
    ${field('Account details (shown to players)', html`<textarea name="details" maxlength="300" placeholder="Account name and number">${m ? m.details : ''}</textarea>`)}
    ${m && m.qrUrl ? html`<div><img class="qr" src="${m.qrUrl}" alt="Current QR code"><label class="check" style="margin-top:6px"><input type="checkbox" name="removeQr"><span>Remove this QR code</span></label></div>` : ''}
    <label class="field"><span>${m && m.qrUrl ? 'Replace QR code' : 'QR code image'}</span><input type="file" name="qr" accept="image/jpeg,image/png,image/webp" data-img="mqrPrev"></label><div id="mqrPrev"></div>
    <label class="check"><input type="checkbox" name="enabled" ${!m || m.enabled ? 'checked' : ''}><span>Show this method to players</span></label>
    <p class="muted small">Add the account details, a QR code, or both. Images can be up to 5 MB.</p>
    <div class="modal-foot"><button class="btn ghost" type="button" data-close>Cancel</button><button class="btn" type="submit">${m ? 'Save changes' : 'Add method'}</button></div></form>`);
  A.madd = () => methodForm(null);
  A.medit = (el) => methodForm(mList.find((x) => x.id === +el.dataset.id));
  A.mtoggle = async (el) => {
    const m = mList.find((x) => x.id === +el.dataset.id);
    await api(`/admin/payment-methods/${m.id}`, { method: 'PUT', body: { enabled: !m.enabled } });
    toast(m.enabled ? `${m.name} is switched off.` : `${m.name} is shown to players.`); await A._mdraw(); refreshAlerts().catch(() => {});
  };
  A.mdel = async (el) => {
    const m = mList.find((x) => x.id === +el.dataset.id);
    if (!(await confirmDialog({ title: `Remove ${m.name}?`, message: 'Players will no longer see it. Receipts already issued keep the name.', confirmText: 'Remove', danger: true }))) return;
    await api(`/admin/payment-methods/${m.id}`, { method: 'DELETE' });
    toast('Payment method removed.'); await A._mdraw(); refreshAlerts().catch(() => {});
  };

  /* ================= users ================= */
  let uData = null;
  async function usersPage() {
    const F = state.users;
    mount(view, html`<div class="page-head"><div><h1>User Accounts</h1><p>Player and staff accounts. Passwords are never shown.</p></div></div>
      <div class="card"><div class="fields2 f3">
        ${field('Search', html`<input id="uq" placeholder="Name, email, username or account ID" value="${F.q}">`)}
        ${field('Role', html`<select id="ur"><option value="">All roles</option><option value="player" ${F.role === 'player' ? 'selected' : ''}>Players</option><option value="staff" ${F.role === 'staff' ? 'selected' : ''}>Admin / staff</option></select>`)}
        ${field('Account status', html`<select id="us"><option value="">All accounts</option><option value="active" ${F.status === 'active' ? 'selected' : ''}>Active</option><option value="inactive" ${F.status === 'inactive' ? 'selected' : ''}>Deactivated</option><option value="deleted" ${F.status === 'deleted' ? 'selected' : ''}>Deleted</option></select>`)}
      </div></div><div class="card section" id="uList"></div>`);
    const go = () => { F.page = 1; loadUsers(); };
    $('#uq').addEventListener('input', debounce((e) => { F.q = e.target.value; go(); }, 300));
    $('#ur').addEventListener('change', (e) => { F.role = e.target.value; go(); });
    $('#us').addEventListener('change', (e) => { F.status = e.target.value; go(); });
    pageFn = (p) => { F.page = p; loadUsers(); };
    await loadUsers();
  }
  const userStatus = (u) => {
    if (u.status === 'active') return html`<span class="pill green">Active</span>`;
    if (u.status === 'deleted') return html`<span class="pill red">Deleted</span><div class="sub">${u.deactivationKind === 'selfdel' ? 'By the player. ' : ''}Player can restore until ${u.deletedAt ? dateMid(addDays(u.deletedAt.slice(0, 10), 30)) : 'soon'}, then staff only</div>`;
    return html`<span class="pill amber">Deactivated</span><div class="sub">${u.deactivationKind === 'self' ? `By the player${u.reactivateAfter ? `, can return after ${dateMid(u.reactivateAfter)}` : ''}` : 'By staff, only staff can reactivate'}</div>`;
  };
  async function loadUsers() {
    const F = state.users;
    uData = await api('/admin/users' + qs(F));
    mount($('#uList'), uData.items.length ? html`<div class="table-wrap"><table class="tbl"><thead><tr><th>Account and name</th><th>Email and phone</th><th>Role</th><th>Status</th><th>Registered</th><th>Bookings</th><th>Actions</th></tr></thead><tbody>
      ${uData.items.map((u) => html`<tr><td><span class="row" style="flex-wrap:nowrap">${avatar(u, 'xs')}<span><b>${u.code}</b><div class="sub">${u.firstName} ${u.lastName}${u.isSelf ? ' (you)' : ''}</div></span></span></td><td>${u.email}<div class="sub">${u.phone || 'No phone'}</div></td>
        <td>${u.role === 'staff' ? 'Admin / staff' : 'Player'}</td><td>${userStatus(u)}</td>
        <td>${dateMid(u.createdAt)}</td><td>${u.bookings}</td>
        <td class="nowrap"><button class="linkbtn" data-act="uedit" data-id="${u.id}">Edit</button>${u.isSelf ? '' : u.status === 'active' ? html` <span class="muted">/</span> <button class="linkbtn danger" data-act="uclose" data-kind="deactivate" data-id="${u.id}">Deactivate</button> <span class="muted">/</span> <button class="linkbtn danger" data-act="uclose" data-kind="delete" data-id="${u.id}">Delete</button>`
    : html` <span class="muted">/</span> <button class="linkbtn" data-act="ureact" data-id="${u.id}">${u.status === 'deleted' ? 'Restore' : 'Reactivate'}</button>`}</td></tr>`)}</tbody></table></div>${pager(uData, 'accounts')}`
      : html`<div class="empty"><h3>No accounts found</h3><p>Try a different search.</p></div>`);
  }
  A.uedit = async (el) => {
    const d = await api(`/admin/users/${el.dataset.id}`);
    const u = d.user;
    modal(`Edit account ${u.code}`, html`<form class="stack" data-submit="useredit" data-id="${u.id}">
      <div class="row">${avatar(u, 'lg')}<span class="muted small">Profile photos are changed by their owner.</span></div>
      <div class="fields2">${field('First name', html`<input name="firstName" value="${u.firstName}" required>`)}${field('Last name', html`<input name="lastName" value="${u.lastName}" ${u.lastName ? 'required' : ''}>`)}</div>
      ${field('Email', html`<input name="email" type="email" value="${u.email}" required>`)}${field('Phone', html`<input name="phone" value="${u.phone}">`)}
      <p class="muted">Role: <b>${u.role === 'staff' ? 'Admin / staff' : 'Player'}</b>, registered ${dateMid(u.createdAt)}, ${pluralize(u.bookings, 'booking')} on record.
        ${d.commitments.reservations.length ? html`<br>Upcoming: ${pluralize(d.commitments.reservations.length, 'reservation')}.` : ''}${d.commitments.queue ? html`<br>In the walk-in queue as ${d.commitments.queue.code}.` : ''}</p>
      <p class="muted small">Changes are recorded in the activity log under ${me.firstName} ${me.lastName}.</p>
      <div class="modal-foot"><button class="btn ghost" type="button" data-close>Cancel</button><button class="btn" type="submit">Save account changes</button></div></form>`);
  };
  // Deactivate or delete: both ask first, and both show what happens to upcoming bookings.
  A.uclose = async (el) => {
    const id = +el.dataset.id, kind = el.dataset.kind;
    const u = uData.items.find((x) => x.id === id);
    const del = kind === 'delete';
    const ok = await confirmDialog({
      title: `${del ? 'Delete' : 'Deactivate'} ${u.firstName}'s account?`,
      message: del
        ? 'Delete hides the account and blocks sign-in. The player can restore it themselves for 30 days; after that only staff can. Their username and email stay reserved.'
        : 'Deactivating blocks sign-in. Only staff can bring the account back. Bookings and history stay in the records.',
      confirmText: del ? 'Continue to delete' : 'Continue', danger: true,
    });
    if (!ok) return;
    const run = (force) => api(`/admin/users/${id}/${kind}`, { method: 'POST', body: { force } });
    try { await run(false); toast(del ? 'Account deleted.' : 'Account deactivated.'); await loadUsers(); } catch (e) {
      if (!e.data || !e.data.commitments) throw e;
      const c = e.data.commitments;
      modal(`Resolve active items for ${u.firstName}`, html`<div class="note bad"><b>${u.firstName} has upcoming items.</b>
        <ul style="margin:6px 0 0;padding-left:18px">${c.reservations.map((r) => html`<li>${r.code}, ${r.courtName}, ${dateTime(r.startAt)}${r.paid > 0 ? `, paid ${php(r.paid)}` : ''}</li>`)}${c.queue && html`<li>Walk-in queue entry ${c.queue.code} (${c.queue.status})</li>`}</ul></div>
        <p class="muted" style="margin-top:12px">Continuing cancels these bookings and refunds everything the player paid, down payments included, because the facility is closing the account. They get a notification. The refunds appear in Reservation Management.</p>
        <div class="modal-foot"><button class="btn ghost" data-close>Keep unchanged</button><button class="btn danger" data-act="uforce" data-id="${id}" data-kind="${kind}">Cancel these and ${del ? 'delete' : 'deactivate'}</button></div>`);
    }
  };
  A.uforce = async (el) => {
    await api(`/admin/users/${el.dataset.id}/${el.dataset.kind}`, { method: 'POST', body: { force: true } });
    DS.closeAllModals(); toast(el.dataset.kind === 'delete' ? 'Account deleted.' : 'Account deactivated.');
    await loadUsers(); refreshAlerts().catch(() => {});
  };
  A.ureact = async (el) => { await api(`/admin/users/${el.dataset.id}/reactivate`, { method: 'POST' }); toast('Account is active again.'); await loadUsers(); };

  /* ================= scheduling & pricing ================= */
  const DAYS = [[1, 'Monday'], [2, 'Tuesday'], [3, 'Wednesday'], [4, 'Thursday'], [5, 'Friday'], [6, 'Saturday'], [0, 'Sunday']];
  const LIMITS = {
    maxBookingHours: [1, 2], minLeadMinutes: [0, 240], horizonDays: [1, 60], maxFuture: [1, 10], bufferMinutes: [0, 30],
    queueTimeoutMinutes: [1, 15], maxSessionMinutes: [15, 120], holdMinutes: [5, 240], downPaymentPercent: [10, 90], refundPercent: [0, 100], refundCutoffHours: [0, 72],
  };
  const RULE_GROUPS = [
    ['Booking rules', 'Limits for new bookings. Existing reservations are never cancelled by a rule change.', [
      ['maxBookingHours', 'Longest booking', 'hours (1 or 2)'], ['minLeadMinutes', 'Minimum lead time', 'minutes'], ['horizonDays', 'Booking horizon', 'days ahead'],
      ['maxFuture', 'Upcoming reservations per player', 'bookings'], ['bufferMinutes', 'Buffer before the next reservation', 'minutes']]],
    ['Payments and refunds', 'Cancelling is always free. A down payment is never refunded. A full payment is refunded at the refund rate if the player cancels before the cutoff. If the facility cancels, the player gets everything back.', [
      ['downPaymentPercent', 'Down payment', '% of the court total'], ['holdMinutes', 'Time to pay online', 'minutes the slot is held'],
      ['refundPercent', 'Refund of a full payment', '% of what was paid'], ['refundCutoffHours', 'Refund cutoff', 'hours before the start']]],
    ['Walk-in queue', 'Walk-in groups are added by staff and pay the full price.', [
      ['queueTimeoutMinutes', 'Response time after a call', 'minutes'], ['maxSessionMinutes', 'Longest walk-in session', 'minutes']]],
  ];
  async function pricing() {
    const draw = async () => {
      const d = await api('/admin/schedule');
      mount(view, html`<form data-submit="pricing" id="pf">
        <div class="page-head"><div><h1>Scheduling &amp; Pricing</h1><p>Set operating rules. All prices are in Philippine pesos (₱) and new prices apply to new bookings only.</p></div>
          <div class="row"><button class="btn ghost" type="button" data-act="pdiscard">Discard changes</button><button class="btn" type="submit">Save changes</button></div></div>
        <div class="grid2">
          <div class="card"><h2>Weekly operating hours</h2><div class="table-wrap"><table class="tbl"><thead><tr><th>Day</th><th>Opens</th><th>Closes</th><th>Closed</th></tr></thead><tbody>
            ${DAYS.map(([i, n]) => html`<tr><td>${n}</td><td><input class="input" type="time" name="open${i}" value="${d.hours[i].open}" style="min-height:36px"></td><td><input class="input" type="time" name="close${i}" value="${d.hours[i].close}" style="min-height:36px"></td>
              <td><input type="checkbox" name="closed${i}" ${d.hours[i].closed ? 'checked' : ''} aria-label="${n} closed"></td></tr>`)}</tbody></table></div></div>
          <div class="stack">${RULE_GROUPS.map(([title, note, list]) => html`<div class="card stack"><h2>${title}</h2><p class="muted small">${note}</p>
            <div class="fields2">${list.map(([k, l, u]) => field(`${l} (${u})`, k === 'maxBookingHours'
    ? html`<select name="r_${k}"><option value="1" ${d.rules[k] === 1 ? 'selected' : ''}>1 hour</option><option value="2" ${d.rules[k] === 2 ? 'selected' : ''}>2 hours</option></select>`
    : html`<input type="number" name="r_${k}" min="${LIMITS[k][0]}" max="${LIMITS[k][1]}" step="1" value="${d.rules[k]}">`))}</div></div>`)}</div>
        </div>
        <div class="card section"><h2>Court rates (₱ per court-hour)</h2>
          <div class="table-wrap"><table class="tbl"><thead><tr><th>Court</th><th>Off-peak rate</th><th>Peak rate</th></tr></thead><tbody>
            ${d.courts.map((c) => html`<tr><td><b>${c.name}</b>${c.status === 'retired' ? html` <span class="pill">Retired</span>` : ''}</td><td><input class="input" type="number" min="0" step="1" name="off${c.id}" value="${c.offpeak}" style="max-width:150px;min-height:36px"></td>
              <td><input class="input" type="number" min="0" step="1" name="peak${c.id}" value="${c.peak}" style="max-width:150px;min-height:36px"></td></tr>`)}</tbody></table></div>
          <div class="row" style="margin-top:14px"><span>Peak hours run from</span><input class="input" type="number" min="0" max="23" name="peakStart" value="${d.peak.start}" style="width:80px;min-height:36px">
            <span>to</span><input class="input" type="number" min="1" max="24" name="peakEnd" value="${d.peak.end}" style="width:80px;min-height:36px"><span class="muted">(24-hour clock, for example 17 to 21 is 5 PM to 9 PM)</span></div>
          <p class="muted small" style="margin-top:10px">Online payments go to the accounts in Payment Methods. Staff confirm each receipt before a booking is reserved.</p></div></form>`);
      A._pdata = d;
    };
    await draw();
    A._pdraw = draw;
  }
  A.pdiscard = async () => { await A._pdraw(); toast('Changes discarded.'); };

  /* ================= reports ================= */
  let rep = null;
  const groupKey = (d, g) => (g === 'month' ? d.slice(0, 7) : g === 'week' ? (() => { const dt = DS.parse(d); const day = (dt.getUTCDay() + 6) % 7; return addDays(d, -day); })() : d);
  const groupLabel = (k, g) => (g === 'month' ? new Intl.DateTimeFormat('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' }).format(DS.parse(`${k}-01`)) : g === 'week' ? `Week of ${dateShort(k)}` : dateShort(k));
  function grouped() {
    const g = state.rep.group, map = {};
    rep.days.forEach((d) => {
      const k = groupKey(d.date, g);
      const x = map[k] || (map[k] = { key: k, reservations: 0, completed: 0, cancelled: 0, noShow: 0, revenue: 0 });
      ['reservations', 'completed', 'cancelled', 'noShow', 'revenue'].forEach((f) => { x[f] += d[f]; });
    });
    return Object.values(map);
  }
  const bars = (items, valueKey, labelFn, fmt = (v) => v) => {
    const max = Math.max(1, ...items.map((i) => i[valueKey]));
    const top = items.reduce((a, i) => (i[valueKey] > (a ? a[valueKey] : -1) ? i : a), null);
    return html`<div class="bars">${items.map((i) => html`<div class="bar ${i === top && i[valueKey] > 0 ? 'top' : ''}"><b>${fmt(i[valueKey])}</b><i style="height:${Math.round((i[valueKey] / max) * 72)}%"></i><span title="${labelFn(i)}">${labelFn(i)}</span></div>`)}</div>`;
  };
  async function reports() {
    const R = state.rep;
    if (!R.to) { R.to = today(); R.from = addDays(R.to, -6); }
    const cl = await getCourts();
    mount(view, html`<div class="page-head"><div><h1>Reports &amp; Records</h1><p>Reservations, court use, walk-in waits, income and refunds.</p></div><button class="btn ghost" data-act="rexport">Export CSV</button></div>
      <div class="card"><div class="fields2 f4">
        ${field('From', html`<input type="date" id="rf1" value="${R.from}">`)}${field('To', html`<input type="date" id="rf2" value="${R.to}">`)}
        ${field('Court', html`<select id="rf3"><option value="">All courts</option>${cl.map((c) => html`<option value="${c.id}" ${String(c.id) === String(R.courtId) ? 'selected' : ''}>${c.name}</option>`)}</select>`)}
        ${field('Group by', html`<select id="rf4">${['day', 'week', 'month'].map((g) => html`<option value="${g}" ${R.group === g ? 'selected' : ''}>${g[0].toUpperCase() + g.slice(1)}</option>`)}</select>`)}</div></div>
      <div id="rBody" class="section"></div>`);
    const reload = () => loadReport();
    $('#rf1').addEventListener('change', (e) => { R.from = e.target.value; reload(); });
    $('#rf2').addEventListener('change', (e) => { R.to = e.target.value; reload(); });
    $('#rf3').addEventListener('change', (e) => { R.courtId = e.target.value; reload(); });
    $('#rf4').addEventListener('change', (e) => { R.group = e.target.value; paintReport(); });
    await loadReport();
  }
  async function loadReport() {
    const R = state.rep;
    rep = await api('/admin/reports' + qs({ from: R.from, to: R.to, courtId: R.courtId }));
    paintReport();
  }
  function paintReport() {
    const k = rep.kpi, g = state.rep.group, rows = grouped();
    const hr = (h) => (h % 12 || 12) + (h % 24 >= 12 ? 'p' : 'a');
    mount($('#rBody'), html`
      <div class="stats">
        <div class="stat"><div class="label">Reservations</div><div class="value">${k.reservations}</div><div class="sub">${k.completed} completed, ${k.cancelled} cancelled, ${k.noShow} no-show</div></div>
        <div class="stat"><div class="label">Utilization</div><div class="value">${k.utilization}%</div><div class="sub">Booked and walk-in hours over open court-hours</div></div>
        <div class="stat"><div class="label">Average walk-in wait</div><div class="value">${k.avgQueueWait} min</div><div class="sub">${pluralize(k.groupsServed, 'group')} served, ${k.avgSession} min average session</div></div>
        <div class="stat"><div class="label">Net income</div><div class="value">${php(k.revenue)}</div><div class="sub">Payments kept after refunds</div></div>
        <div class="stat"><div class="label">Refunded</div><div class="value">${php(k.refunded)}</div><div class="sub">Refunds on bookings in this range</div></div></div>
      <div class="grid2 section">
        <div class="card"><h2>Reservations by ${g}</h2>${bars(rows, 'reservations', (i) => (g === 'day' ? i.key.slice(5) : g === 'month' ? i.key.slice(2) : i.key.slice(5)))}</div>
        <div class="card"><h2>Peak booking periods</h2><p class="muted small">Reservation start times in the selected range.</p>${bars(rep.peak, 'count', (i) => `${hr(i.start)}-${hr(i.end)}`)}</div>
        <div class="card stack" style="grid-column:1/-1"><h2>Court utilization</h2>${rep.perCourt.map((c) => html`<div><div class="row between"><span>${c.name}</span><span class="muted">${c.utilization}%, ${pluralize(c.reservations, 'reservation')}</span></div><div class="meter"><i style="width:${c.utilization}%"></i></div></div>`)}</div>
        <div class="card" style="grid-column:1/-1"><h2>Records</h2><div class="table-wrap"><table class="tbl"><thead><tr><th>${g[0].toUpperCase() + g.slice(1)}</th><th>Reservations</th><th>Completed</th><th>Cancelled</th><th>No-show</th><th>Net income</th></tr></thead><tbody>
          ${rows.map((r) => html`<tr><td>${groupLabel(r.key, g)}</td><td>${r.reservations}</td><td>${r.completed}</td><td>${r.cancelled}</td><td>${r.noShow}</td><td>${php(r.revenue)}</td></tr>`)}</tbody></table></div>
          <p class="muted small" style="margin-top:10px">Net income counts confirmed payments (online and at the desk) minus refunds. A forfeited down payment counts as income. It is not a payment processor report.</p></div>
      </div>`);
  }
  A.rexport = () => {
    const g = state.rep.group, rows = grouped(), k = rep.kpi;
    const line = (a) => a.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(',');
    const csv = [
      line(['DinkSpot report', `${rep.from} to ${rep.to}`]), line(['Reservations', k.reservations, 'Completed', k.completed, 'Cancelled', k.cancelled, 'No-show', k.noShow]),
      line(['Utilization %', k.utilization, 'Average walk-in wait (min)', k.avgQueueWait, 'Net income (PHP)', k.revenue.toFixed(2), 'Refunded (PHP)', k.refunded.toFixed(2)]), '',
      line([g, 'Reservations', 'Completed', 'Cancelled', 'No-show', 'Net income (PHP)']),
      ...rows.map((r) => line([r.key, r.reservations, r.completed, r.cancelled, r.noShow, r.revenue.toFixed(2)])),
    ].join('\r\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob(['﻿' + csv], { type: 'text/csv' }));
    a.download = `dinkspot-report-${rep.from}-to-${rep.to}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  /* ================= activity log ================= */
  async function logs() {
    const F = state.logs;
    mount(view, html`<div class="page-head"><div><h1>Activity Log</h1><p>Who changed what, and when.</p></div></div>
      <div class="card"><div class="fields2 f5">
        ${field('From', html`<input type="date" id="lf" value="${F.from}">`)}${field('To', html`<input type="date" id="lt" value="${F.to}">`)}
        ${field('Staff or player', html`<input id="la" placeholder="Name" value="${F.actor}">`)}${field('Action', html`<select id="lc"><option value="">All actions</option></select>`)}
        ${field('Item reference', html`<input id="li" placeholder="Booking, queue or account ID" value="${F.item}">`)}</div></div>
      <div class="card section" id="lList"></div>`);
    const go = () => { F.page = 1; loadLogs(); };
    $('#lf').addEventListener('change', (e) => { F.from = e.target.value; go(); });
    $('#lt').addEventListener('change', (e) => { F.to = e.target.value; go(); });
    $('#la').addEventListener('input', debounce((e) => { F.actor = e.target.value; go(); }, 300));
    $('#li').addEventListener('input', debounce((e) => { F.item = e.target.value; go(); }, 300));
    $('#lc').addEventListener('change', (e) => { F.action = e.target.value; go(); });
    pageFn = (p) => { F.page = p; loadLogs(); };
    await loadLogs();
  }
  async function loadLogs() {
    const F = state.logs;
    const d = await api('/admin/logs' + qs(F));
    const sel = $('#lc');
    if (sel.options.length === 1) d.actions.forEach((a) => { const o = document.createElement('option'); o.value = a; o.textContent = a; sel.appendChild(o); });
    sel.value = F.action;
    mount($('#lList'), d.items.length ? html`<div class="table-wrap"><table class="tbl"><thead><tr><th>Time and date</th><th>Staff or actor</th><th>Action</th><th>Item and details</th></tr></thead><tbody>
      ${d.items.map((l) => html`<tr><td class="nowrap">${time12(l.time)}<div class="sub">${dateShort(l.time.slice(0, 10))}</div></td><td>${l.actor}<div class="sub">${l.role === 'player' ? 'Player' : l.role === 'staff' ? 'Admin / staff' : 'System'}</div></td>
        <td>${l.action}</td><td><b>${l.item || ''}</b><div class="sub">${l.details}</div></td></tr>`)}</tbody></table></div>${pager({ ...d, pageSize: 15 }, 'records')}`
      : html`<div class="empty"><h3>No activity found</h3><p>Try a different date range or filter.</p></div>`);
  }

  /* ================= settings (facility + my profile) ================= */
  async function settings() {
    const [f, p] = await Promise.all([api('/admin/facility'), api('/profile')]);
    me = p.user; paintWho();
    const u = p.user, fa = f.facility;
    mount(view, html`<div class="page-head"><div><h1>Settings</h1><p>Facility information and your own staff account.</p></div></div>
      <div class="card profile-head" style="margin-bottom:16px"><span>${avatar(u, 'lg')}</span>
        <div class="grow"><h2>${u.firstName} ${u.lastName}</h2><p class="muted">Admin / staff, @${u.username}</p>
          <div class="row" style="margin-top:10px"><button class="btn ghost sm" data-act="pickphoto">${u.avatarUrl ? 'Change photo' : 'Add a photo'}</button>${u.avatarUrl ? html`<button class="linkbtn danger" data-act="delphoto">Remove photo</button>` : ''}</div>
          <p class="muted small" style="margin-top:6px">JPG, PNG or WEBP up to 5 MB.</p>
          <input type="file" id="photoFile" accept="image/jpeg,image/png,image/webp" class="hidden"></div></div>
      <div class="grid2"><div class="stack">
        <form class="card stack" data-submit="facility"><h2>Facility details</h2>
          ${field('Facility name', html`<input name="name" value="${fa.name}" required>`)}${field('Address', html`<input name="address" value="${fa.address}" placeholder="Street, city">`)}
          <div class="fields2">${field('Contact phone', html`<input name="phone" value="${fa.phone}">`)}${field('Contact email', html`<input name="email" type="email" value="${fa.email}">`)}</div>
          <p class="muted small">Players see the contact details on their profile page. Times use Philippine time (Asia/Manila) and prices are in Philippine pesos (₱).</p>
          <div><button class="btn" type="submit">Save settings</button></div></form>
        <div class="card stack"><h2>Access</h2>
          <p><b>Admin / staff:</b> full facility management.</p><p><b>Player:</b> reserves courts and manages their own bookings, payments and refund details.</p>
          <p class="muted small">To add a staff member, share the staff access code from the server's <code>.env</code> file. They use the "Register as admin/staff" link on the register page.</p></div>
      </div><div class="stack">
        <form class="card stack" data-submit="staff"><h2>Staff profile</h2>
          <div class="fields2">${field('First name', html`<input name="firstName" value="${u.firstName}" required>`)}${field('Last name', html`<input name="lastName" value="${u.lastName}" ${u.lastName ? 'required' : ''}>`)}</div>
          ${field('Staff email', html`<input name="email" type="email" value="${u.email}" required>`)}${field('Phone', html`<input name="phone" value="${u.phone}">`)}
          <p class="muted">Staff ID: <b>${u.code}</b> <span class="pill green">Active</span></p>
          <div><button class="btn" type="submit">Save profile</button></div></form>
        <form class="card stack" data-submit="staffpw"><h2>Change password</h2>
          ${field('Current password', html`<input name="current" type="password" autocomplete="current-password" required>`)}
          ${field('New password (at least 8 characters)', html`<input name="password" type="password" autocomplete="new-password" minlength="8" required>`)}
          ${field('Confirm new password', html`<input name="confirm" type="password" autocomplete="new-password" required>`)}
          <div><button class="btn" type="submit">Update password</button></div></form>
      </div></div>`);
    $('#photoFile').addEventListener('change', async (e) => {
      const file = e.target.files[0]; e.target.value = '';
      if (!file) return;
      const img = await DS.cropImage(file);
      if (!img) return;
      try { const out = await api('/profile/avatar', { method: 'PUT', body: { image: img } }); me = out.user; toast('Profile photo updated.'); await settings(); } catch (err) { toast(err.message, 'bad'); }
    });
  }
  A.pickphoto = () => $('#photoFile').click();
  A.delphoto = async () => { const out = await api('/profile/avatar', { method: 'DELETE' }); me = out.user; toast('Photo removed.'); await settings(); };

  /* ================= every form with data-submit ================= */
  const bodyOf = (f) => Object.fromEntries(new FormData(f));
  const forms = {
    async courtadd(f) {
      const out = await api('/admin/courts', { method: 'POST', body: bodyOf(f) });
      DS.closeAllModals(); toast('Court added.'); location.hash = `#/courts/${out.id}`;
    },
    async courtedit(f) { await api(`/admin/courts/${f.dataset.id}`, { method: 'PUT', body: bodyOf(f) }); if (A._cclean) A._cclean(); toast('Court details saved.'); await A._cdetail(); },
    async courtdelete(f) {
      await api(`/admin/courts/${f.dataset.id}/delete`, { method: 'POST', body: { name: bodyOf(f).typed } });
      DS.closeAllModals(); toast('Court deleted. You can restore it for 30 days.'); location.hash = '#/courts';
    },
    async walkin(f) { const d = bodyOf(f); await api('/admin/queue/walkin', { method: 'POST', body: { groupName: d.groupName, groupSize: +d.groupSize } }); DS.closeAllModals(); toast('Walk-in added to the queue.'); await A._qdraw(); },
    async qstart(f) { await api(`/admin/queue/${state.qSel}/start`, { method: 'POST', body: { payment: readPay(f) } }); DS.closeAllModals(); toast('Session started.'); await A._qdraw(); },
    async qpay(f) { await api(`/admin/queue/${state.qSel}/pay`, { method: 'POST', body: { payment: readPay(f) } }); DS.closeAllModals(); toast('Payment recorded.'); await A._qdraw(); },
    async qextend(f) { await api(`/admin/queue/${state.qSel}/extend`, { method: 'POST', body: { payment: readPay(f) } }); DS.closeAllModals(); toast('One more hour added.'); await A._qdraw(); },
    async rpaybal(f) {
      const p = readPay(f);
      await api(`/admin/reservations/${f.dataset.id}/pay`, { method: 'POST', body: { channel: p.mode, methodId: p.methodId, note: p.note } });
      DS.closeAllModals(); toast('Payment recorded. A receipt is ready.'); await loadRes();
    },
    async rcancel(f) {
      const d = bodyOf(f);
      const out = await api(`/admin/reservations/${f.dataset.id}/cancel`, { method: 'POST', body: { cause: d.cause, note: d.note } });
      DS.closeAllModals(); toast(out.refund > 0 ? `Cancelled. A ${php(out.refund)} refund is waiting in Refunds.` : 'Cancelled. No refund is due.'); await loadRes(); refreshAlerts().catch(() => {});
    },
    async preject(f) { await api(`/admin/payments/${f.dataset.id}/reject`, { method: 'POST', body: { reason: bodyOf(f).reason } }); DS.closeAllModals(); toast('Receipt rejected. The player was told why.'); await afterMoney(); },
    async rfsend(f) {
      const d = bodyOf(f);
      const body = d.src === 'other' ? { methodName: d.methodName, details: d.details } : { methodId: Number(d.src) };
      body.proof = imgOf(f, 'proof');
      await api(`/admin/refunds/${f.dataset.id}/send`, { method: 'POST', body });
      DS.closeAllModals(); toast('Refund marked as sent. The player has a receipt.'); await afterMoney();
    },
    async iresolve(f) { const d = bodyOf(f); await api(`/admin/issues/${f.dataset.id}/resolve`, { method: 'POST', body: { note: d.note, outcome: d.outcome } }); DS.closeAllModals(); toast('Report closed. The player was notified.'); await afterMoney(); },
    async msave(f) {
      const d = bodyOf(f);
      const body = { name: d.name, details: d.details, enabled: d.enabled === 'on', qr: imgOf(f, 'qr'), removeQr: d.removeQr === 'on' };
      if (f.dataset.id) await api(`/admin/payment-methods/${f.dataset.id}`, { method: 'PUT', body });
      else await api('/admin/payment-methods', { method: 'POST', body });
      DS.closeAllModals(); toast('Payment method saved.'); await A._mdraw(); refreshAlerts().catch(() => {});
    },
    async useredit(f) { await api(`/admin/users/${f.dataset.id}`, { method: 'PUT', body: bodyOf(f) }); DS.closeAllModals(); toast('Account updated.'); await loadUsers(); },
    async pricing(f) {
      const fd = new FormData(f);
      const body = { hours: {}, rules: {}, peak: { start: +fd.get('peakStart'), end: +fd.get('peakEnd') }, courts: [] };
      DAYS.forEach(([i]) => { body.hours[i] = { open: fd.get(`open${i}`), close: fd.get(`close${i}`), closed: fd.get(`closed${i}`) === 'on' }; });
      Object.keys(LIMITS).forEach((k) => { body.rules[k] = +fd.get(`r_${k}`); });
      A._pdata.courts.forEach((c) => body.courts.push({ id: c.id, offpeak: +fd.get(`off${c.id}`), peak: +fd.get(`peak${c.id}`) }));
      const out = await api('/admin/schedule', { method: 'PUT', body });
      cfg = await api('/config');
      toast(out.priceChanged ? 'Saved. New prices apply to new bookings.' : 'Changes saved.');
      await A._pdraw();
    },
    async facility(f) { await api('/admin/facility', { method: 'PUT', body: bodyOf(f) }); cfg = await api('/config'); toast('Settings saved.'); },
    async staff(f) { const o = await api('/profile', { method: 'PUT', body: bodyOf(f) }); me = o.user; paintWho(); toast('Profile saved.'); },
    async staffpw(f) { await api('/profile/password', { method: 'PUT', body: bodyOf(f) }); f.reset(); toast('Password updated.'); },
  };
  document.addEventListener('submit', async (e) => {
    const f = e.target.closest('form[data-submit]');
    if (!f || !forms[f.dataset.submit]) return;
    e.preventDefault();
    const btn = f.querySelector('button[type=submit]');
    if (btn) btn.disabled = true;
    try { await forms[f.dataset.submit](f); } catch (err) { toast(err.message || 'Something went wrong.', 'bad'); window.scrollTo({ top: 0 }); } finally { if (btn && btn.isConnected) btn.disabled = false; }
  });

  /* ================= start ================= */
  const TITLES = { dashboard: 'Dashboard', courts: 'Court Occupancy', queue: 'Queue Control', reservations: 'Reservation Management', payments: 'Payment Methods', users: 'User Accounts', pricing: 'Scheduling & Pricing', reports: 'Reports & Records', logs: 'Activity Log', settings: 'Settings' };
  (async function init() {
    try {
      const [m, c] = await Promise.all([api('/auth/me'), api('/config')]);
      me = m.user; cfg = c;
    } catch (e) { return; }
    paintWho();
    document.title = `${cfg.facility.name} admin | DinkSpot`;
    refreshAlerts().catch(() => {});
    setInterval(() => { if (!document.hidden) refreshAlerts().catch(() => {}); }, 15000);
    router({
      routes: { dashboard, courts, queue: queuePage, reservations, payments: methodsPage, users: usersPage, pricing, reports, logs, settings }, def: 'dashboard', outlet: view,
      onRoute: (name) => {
        pageFn = null; stopTab(); A._paintTabs = null;
        $$('#nav a').forEach((a) => a.classList.toggle('on', a.dataset.r === name));
        $('#crumb').textContent = `Operations / ${TITLES[name] || 'Dashboard'}`;
      },
    });
  })();
})();
