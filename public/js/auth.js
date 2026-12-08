// Login and register pages.
(function () {
  const { $, api } = DS;
  const form = $('#form');
  const err = $('#error');
  const show = (m) => { err.textContent = m; err.classList.remove('hidden'); };
  let staff = new URLSearchParams(location.search).get('staff') === '1';

  // After a player deactivates their own account, the app sends them here.
  const notice = $('#notice');
  const closed = new URLSearchParams(location.search).get('closed');
  if (notice && (closed === '1' || closed === 'deleted')) {
    notice.textContent = closed === 'deleted'
      ? 'Your account is deleted and your upcoming bookings were cancelled. Changed your mind? Log in within 30 days to restore it.'
      : 'Your account is deactivated and your upcoming bookings were cancelled. You can reactivate it from this page after 7 days.';
    notice.classList.remove('hidden');
  }

  const isRegister = !!$('#toggle');
  function paint() {
    if (!isRegister) return;
    $('#codeField').classList.toggle('hidden', !staff);
    $('#title').textContent = staff ? 'Create a staff account' : 'Create an account';
    $('#subtitle').textContent = staff
      ? 'For facility admins and staff. You need the staff access code.'
      : 'Players use this form to reserve courts.';
    $('#submit').textContent = staff ? 'Register as admin/staff' : 'Register';
    $('#toggle').textContent = staff ? 'Register as a player instead' : 'Register as admin/staff';
  }
  if (isRegister) {
    $('#toggle').addEventListener('click', () => { staff = !staff; err.classList.add('hidden'); paint(); });
    paint();
  }

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    err.classList.add('hidden');
    if (notice) notice.classList.add('hidden');
    const re = $('#reactivate');
    if (re) re.classList.add('hidden');
    const data = Object.fromEntries(new FormData(form));
    const btn = form.querySelector('button[type=submit]');
    btn.disabled = true;
    try {
      let out;
      if (isRegister) {
        if (staff && !String(data.staffCode || '').trim()) throw new Error('Enter the staff access code.');
        out = await api('/auth/register', { method: 'POST', body: { ...data, staff } });
      } else {
        out = await api('/auth/login', { method: 'POST', body: data });
      }
      location.href = out.redirect;
    } catch (ex) {
      show(ex.message);
      // A closed account that is allowed to come back gets a button for it.
      if (ex.data && ex.data.canReactivate && $('#reactivate')) $('#reactivate').classList.remove('hidden');
      btn.disabled = false;
    }
  });

  const rb = $('#reactivateBtn');
  if (rb) rb.addEventListener('click', async () => {
    rb.disabled = true;
    try {
      const data = Object.fromEntries(new FormData(form));
      const out = await api('/auth/reactivate', { method: 'POST', body: data });
      location.href = out.redirect;
    } catch (ex) {
      show(ex.message);
      rb.disabled = false;
    }
  });
})();
