// ---------- Tiện ích ----------
const $ = (s, r = document) => r.querySelector(s);
const pad = (n) => String(n).padStart(2, '0');
const vnd = (n) => `${Math.round(n).toLocaleString('vi-VN')}đ`;
const hm = (ms) => {
  const m = Math.floor(Math.max(0, ms) / 60000);
  return `${Math.floor(m / 60)}h${pad(m % 60)}`;
};
// "1h18 (1,3 giờ)": thêm số giờ thập phân để đối chiếu với đơn giá cho dễ
const hmh = (ms) => {
  const h = (Math.floor(Math.max(0, ms) / 60000) / 60).toLocaleString('vi-VN', { maximumFractionDigits: 2 });
  return `${hm(ms)} (${h} giờ)`;
};
const clockStr = (ms) => {
  const d = new Date(ms);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
const dkey = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const fromKey = (k) => {
  const [y, m, d] = k.split('-').map(Number);
  return new Date(y, m - 1, d);
};
const shiftKey = (k, n) => {
  const d = fromKey(k);
  d.setDate(d.getDate() + n);
  return dkey(d);
};
const dmy = (ms) => new Date(ms).toLocaleDateString('vi-VN', { day: '2-digit', month: '2-digit', year: 'numeric' });
const longDate = (k) => fromKey(k).toLocaleDateString('vi-VN', { weekday: 'long', day: '2-digit', month: '2-digit', year: 'numeric' });
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const moneyOf = (ms, rate) => Math.round((ms / 3600000) * rate);
const toLocalInput = (ms) => {
  const d = new Date(ms);
  return `${dkey(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

async function api(method, url, body) {
  const res = await fetch(url, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  if (res.status === 401 && !url.startsWith('/api/login')) {
    showLogin();
    throw new Error('Cần đăng nhập');
  }
  if (!res.ok) throw new Error(json.error || 'Không kết nối được máy chủ. Thử lại.');
  return json;
}

// ---------- Đăng nhập ----------
let needLogin = false;
function showLogin() {
  needLogin = true;
  for (const k of ['today', 'report', 'staff']) $(`#view-${k}`).hidden = true;
  $('#view-login').hidden = false;
  document.querySelector('nav').hidden = true;
  $('#logoutBtn').hidden = true;
  document.querySelectorAll('dialog[open]').forEach((d) => d.close());
  $('#toast').hidden = true;
  $('#loginPass').focus();
}
$('#loginForm').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  $('#loginError').textContent = '';
  try {
    await api('POST', '/api/login', { password: $('#loginPass').value });
    $('#loginPass').value = '';
    needLogin = false;
    $('#view-login').hidden = true;
    document.querySelector('nav').hidden = false;
    $('#logoutBtn').hidden = false;
    route();
  } catch (e) {
    $('#loginError').textContent = e.message;
  }
});
$('#loginPass').addEventListener('input', () => ($('#loginError').textContent = ''));
$('#logoutBtn').addEventListener('click', async () => {
  await api('POST', '/api/logout').catch(() => {});
  showLogin();
});

let toastTimer;
function toast(text, undo) {
  const t = $('#toast');
  $('#toastText').textContent = text;
  const b = $('#toastUndo');
  b.hidden = !undo;
  b.onclick = undo
    ? async () => {
        t.hidden = true;
        try {
          await undo();
        } catch (e) {
          toast(e.message);
        }
      }
    : null;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), undo ? 10000 : 4000);
}

// ---------- Điều hướng ----------
const VIEWS = { today: '#hom-nay', report: '#bao-cao', staff: '#nhan-vien' };
let current = 'today';
function route() {
  if (needLogin) return;
  current = Object.keys(VIEWS).find((k) => VIEWS[k] === location.hash) || 'today';
  for (const k of Object.keys(VIEWS)) $(`#view-${k}`).hidden = k !== current;
  document.querySelectorAll('nav a').forEach((a) => a.classList.toggle('active', a.dataset.view === current));
  reloadCurrent();
}
function reloadCurrent() {
  if (needLogin) return Promise.resolve();
  const fn = { today: loadToday, report: loadReport, staff: loadStaff }[current];
  return fn().catch((e) => needLogin || toast(e.message));
}
window.addEventListener('hashchange', route);

// ---------- HÔM NAY ----------
const T = { date: dkey(), data: null, sel: new Set(), open: new Set(), offset: 0 };
const now = () => Date.now() + T.offset;
const isToday = () => T.date === dkey(new Date(now()));

async function loadToday() {
  const data = await api('GET', `/api/day?date=${T.date}`);
  T.data = data;
  T.offset = data.now - Date.now();
  renderToday();
}

function live(e) {
  const n = now();
  let ms = 0;
  let money = 0;
  for (const s of e.sessions) {
    const sm = s.open ? Math.max(0, n - s.startAt) : s.ms;
    ms += sm;
    money += moneyOf(sm, s.rate);
  }
  return { ms, money };
}

function renderToday() {
  const d = T.data;
  $('#todayDate').value = T.date;
  $('#todayTitle').textContent = isToday() ? 'Hôm nay' : `Ngày ${dmy(fromKey(T.date))}`;
  $('#todaySub').textContent = longDate(T.date).replace(/^./, (c) => c.toUpperCase());
  const ids = new Set(d.employees.map((e) => e.id));
  [...T.sel].forEach((id) => ids.has(id) || T.sel.delete(id));

  const rows = $('#todayRows');
  rows.innerHTML = d.employees
    .map((e) => {
      const rate = e.usesDefault ? `${vnd(e.effectiveRate)}/giờ · mặc định` : `${vnd(e.effectiveRate)}/giờ`;
      const sess = e.sessions
        .map(
          (s) => `<div class="sess"><span class="t">${clockStr(s.startAt)} → ${s.open ? 'đang làm' : clockStr(s.endAt)}
            · <span data-sms="${s.id}">${hmh(s.ms)}</span> × ${vnd(s.rate)}/giờ = <b class="smoney" data-smoney="${s.id}">${vnd(s.open ? moneyOf(s.ms, s.rate) : s.money ?? moneyOf(s.ms, s.rate))}</b></span>
            <button class="sm" data-edit="${s.id}">Sửa</button></div>`,
        )
        .join('');
      return `<div class="row" data-id="${e.id}">
        <label class="chk"><input type="checkbox" data-sel ${T.sel.has(e.id) ? 'checked' : ''} aria-label="Chọn ${esc(e.name)}"></label>
        <button class="name" data-detail title="Xem các lượt trong ngày"><b>${esc(e.name)}</b><small>${e.active ? rate : 'đã ngừng theo dõi'}</small></button>
        <div class="status"></div>
        <button class="del" data-quick-del title="Xoá nhân viên" aria-label="Xoá ${esc(e.name)}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3"/></svg></button>
        <div class="amount num"><b></b><small></small></div>
        ${isToday() && e.active ? '<button class="clock"></button>' : '<span></span>'}
        <div class="detail" ${T.open.has(e.id) ? '' : 'hidden'}>${sess || '<p class="muted small">Chưa có lượt nào trong ngày.</p>'}</div>
      </div>`;
    })
    .join('');
  $('#todayEmpty').hidden = d.employees.length > 0;
  $('#todayTable').hidden = d.employees.length === 0;
  tick();
}

function tick() {
  if (!T.data || current !== 'today') return;
  const n = now();
  let working = 0;
  let allMs = 0;
  let allMoney = 0;
  let selMs = 0;
  let selMoney = 0;
  for (const e of T.data.employees) {
    const row = document.querySelector(`#todayRows .row[data-id="${e.id}"]`);
    if (!row) continue;
    const { ms, money } = live(e);
    allMs += ms;
    allMoney += money;
    if (T.sel.has(e.id)) {
      selMs += ms;
      selMoney += money;
    }
    const open = e.openSession;
    if (open) working++;
    let status;
    if (open) {
      const fromDay = dkey(new Date(open.startAt)) !== T.date ? ` (${dmy(open.startAt)})` : '';
      status = `<span class="pill on">Đang làm</span><span class="since">từ ${clockStr(open.startAt)}${fromDay} · ${hm(n - open.startAt)}</span>`;
    } else if (e.sessions.length) {
      const last = e.sessions[e.sessions.length - 1];
      status = `<span class="pill off">Đã nghỉ</span><span class="since">ra lúc ${clockStr(last.endAt)}</span>`;
    } else {
      status = '<span class="pill off">Chưa vào ca</span>';
    }
    const st = row.querySelector('.status');
    if (st.innerHTML !== status) st.innerHTML = status;
    row.querySelector('.amount b').textContent = vnd(money);
    row.querySelector('.amount small').textContent = `${hm(ms)}${e.sessions.length > 1 ? ` · ${e.sessions.length} lượt` : ''}`;
    for (const s of e.sessions) {
      if (!s.open) continue;
      const el = row.querySelector(`[data-sms="${s.id}"]`);
      if (el) el.textContent = hmh(n - s.startAt);
      const mo = row.querySelector(`[data-smoney="${s.id}"]`);
      if (mo) mo.textContent = vnd(moneyOf(Math.max(0, n - s.startAt), s.rate));
    }
    const btn = row.querySelector('.clock');
    if (btn && !btn.disabled) {
      btn.textContent = open ? 'Ra ca' : 'Vào ca';
      btn.className = `clock ${open ? 'out' : 'in'}`;
    }
  }
  $('#mWorking').textContent = isToday() ? working : '–';
  $('#mHours').textContent = hm(allMs);
  $('#mMoney').textContent = vnd(allMoney);
  const total = T.data.employees.length;
  if (T.sel.size) {
    $('#selInfo').textContent = `Đã chọn ${T.sel.size}/${total} người`;
    $('#selTotal').textContent = `${hm(selMs)} · ${vnd(selMoney)}`;
  } else {
    $('#selInfo').textContent = `Tất cả ${total} người`;
    $('#selTotal').textContent = `${hm(allMs)} · ${vnd(allMoney)}`;
  }
  const all = $('#checkAll');
  all.checked = total > 0 && T.sel.size === total;
  all.indeterminate = T.sel.size > 0 && T.sel.size < total;
}

$('#todayRows').addEventListener('click', async (ev) => {
  const row = ev.target.closest('.row');
  if (!row) return;
  const id = Number(row.dataset.id);
  const emp = T.data.employees.find((e) => e.id === id);

  if (ev.target.closest('[data-detail]')) {
    T.open.has(id) ? T.open.delete(id) : T.open.add(id);
    row.querySelector('.detail').hidden = !T.open.has(id);
    return;
  }
  const edit = ev.target.closest('[data-edit]');
  if (edit) return openSession(emp.name, emp.sessions.find((s) => s.id === Number(edit.dataset.edit)));

  if (ev.target.closest('[data-quick-del]')) {
    const note = emp.openSession ? `\n\n${emp.name} đang trong ca, ca này cũng bị xoá và không tính tiền.` : '';
    if (!confirm(`Xoá ${emp.name} và toàn bộ giờ làm đã ghi của người này?${note}\n\nKhông khôi phục lại được.`)) return;
    try {
      const r = await api('DELETE', `/api/employees/${id}`);
      T.sel.delete(id);
      toast(r.sessions ? `Đã xoá ${r.name} và ${r.sessions} lượt chấm công` : `Đã xoá ${r.name}`);
      loadToday();
    } catch (e) {
      toast(e.message);
    }
    return;
  }

  const btn = ev.target.closest('.clock');
  if (btn) {
    const action = emp.openSession ? 'out' : 'in';
    btn.disabled = true;
    try {
      const r = await api('POST', `/api/employees/${id}/clock`, { action });
      await loadToday();
      if (r.already) return toast(action === 'in' ? `${emp.name} đang trong ca rồi` : `${emp.name} đã ra ca rồi`);
      const s = r.session;
      const msg =
        action === 'in'
          ? `${emp.name} vào ca lúc ${clockStr(s.startAt)}`
          : `${emp.name} ra ca: ${hm(s.ms)} · ${vnd(s.money)}`;
      toast(msg, async () => {
        await api('POST', `/api/sessions/${s.id}/undo`, { action });
        await loadToday();
        toast('Đã hoàn tác');
      });
    } catch (e) {
      toast(e.message);
      btn.disabled = false;
    }
  }
});
$('#todayRows').addEventListener('change', (ev) => {
  if (!ev.target.matches('[data-sel]')) return;
  const id = Number(ev.target.closest('.row').dataset.id);
  ev.target.checked ? T.sel.add(id) : T.sel.delete(id);
  tick();
});
$('#checkAll').addEventListener('change', (ev) => {
  T.sel = ev.target.checked ? new Set(T.data.employees.map((e) => e.id)) : new Set();
  document.querySelectorAll('#todayRows [data-sel]').forEach((c) => (c.checked = ev.target.checked));
  tick();
});
$('#todayDate').addEventListener('change', (ev) => {
  if (!ev.target.value) return;
  T.date = ev.target.value;
  T.sel.clear();
  T.open.clear();
  loadToday().catch((e) => toast(e.message));
});

setInterval(tick, 1000);
// Đồng bộ với thao tác từ bot Telegram hoặc máy khác
setInterval(() => {
  if (needLogin || document.hidden || document.querySelector('dialog[open]')) return;
  if (current === 'today') {
    if (isToday() && T.date !== dkey(new Date(now()))) T.date = dkey(new Date(now()));
    loadToday().catch(() => {});
  }
}, 15000);
document.addEventListener('visibilitychange', () => !document.hidden && reloadCurrent());

// ---------- Thêm nhân viên ----------
const dlgAdd = $('#dlgAdd');
let defaultRate = 0;
async function openAdd() {
  defaultRate = (await api('GET', '/api/settings')).defaultRate;
  $('#addForm').reset();
  $('#addError').textContent = '';
  $('#addDefault').textContent = defaultRate > 0 ? `${vnd(defaultRate)}/giờ` : 'chưa đặt';
  const custom = defaultRate <= 0;
  dlgAdd.querySelector(`[name=rateMode][value=${custom ? 'custom' : 'default'}]`).checked = true;
  $('#addRate').disabled = !custom;
  dlgAdd.showModal();
  $('#addName').focus();
}
document.querySelectorAll('[data-add]').forEach((b) => b.addEventListener('click', () => openAdd().catch((e) => toast(e.message))));
dlgAdd.querySelectorAll('[name=rateMode]').forEach((r) =>
  r.addEventListener('change', () => {
    const custom = dlgAdd.querySelector('[name=rateMode]:checked').value === 'custom';
    $('#addRate').disabled = !custom;
    if (custom) $('#addRate').focus();
  }),
);
$('#addForm').addEventListener('input', () => ($('#addError').textContent = ''));
$('#addForm').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const more = ev.submitter?.value === 'more';
  const name = $('#addName').value.trim();
  const custom = dlgAdd.querySelector('[name=rateMode]:checked').value === 'custom';
  const rate = $('#addRate').value.trim();
  if (!name) return ($('#addError').textContent = 'Nhập tên nhân viên'), $('#addName').focus();
  if (custom && !rate) return ($('#addError').textContent = 'Nhập đơn giá mỗi giờ'), $('#addRate').focus();
  if (!custom && defaultRate <= 0) return ($('#addError').textContent = 'Chưa đặt giá mặc định. Chọn "Giá riêng" hoặc đặt giá mặc định ở trang Nhân viên và giá.');
  try {
    const e = await api('POST', '/api/employees', { name, rate: custom ? rate : null });
    toast(`Đã thêm ${e.name}`);
    if (more) {
      $('#addName').value = '';
      $('#addName').focus();
    } else dlgAdd.close();
    reloadCurrent();
  } catch (e) {
    $('#addError').textContent = e.message;
  }
});
document.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', () => b.closest('dialog').close()));

// ---------- Sửa phiên ----------
const dlgS = $('#dlgSession');
let editing = null;
function openSession(name, s) {
  if (!s) return;
  editing = s;
  $('#sName').textContent = name;
  $('#sStart').value = toLocalInput(s.startAt);
  $('#sEnd').value = s.open ? '' : toLocalInput(s.endAt);
  $('#sRate').value = s.rate;
  $('#sHint').textContent = s.open
    ? 'Để trống giờ ra nếu nhân viên vẫn đang làm. Đổi đơn giá ở đây chỉ áp dụng cho lượt này.'
    : 'Đổi đơn giá ở đây chỉ áp dụng cho lượt này, không đổi giá của nhân viên.';
  $('#sError').textContent = '';
  dlgS.showModal();
}
$('#sessionForm').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const startAt = new Date($('#sStart').value).getTime();
  const endAt = $('#sEnd').value ? new Date($('#sEnd').value).getTime() : null;
  try {
    const s = await api('PATCH', `/api/sessions/${editing.id}`, { startAt, endAt, rate: $('#sRate').value.trim() });
    dlgS.close();
    toast(s.open ? `Đã lưu · ${vnd(s.rate)}/giờ` : `Đã lưu · ${hmh(s.ms)} × ${vnd(s.rate)}/giờ = ${vnd(s.money)}`);
    reloadCurrent();
  } catch (e) {
    $('#sError').textContent = e.message;
  }
});
$('#sDelete').addEventListener('click', async () => {
  if (!confirm('Xoá lượt chấm công này? Không khôi phục lại được.')) return;
  try {
    await api('DELETE', `/api/sessions/${editing.id}`);
    dlgS.close();
    toast('Đã xoá lượt chấm công');
    reloadCurrent();
  } catch (e) {
    $('#sError').textContent = e.message;
  }
});

// ---------- BÁO CÁO ----------
const R = { from: dkey(), to: dkey(), data: null, sel: new Set(), open: new Set() };

function markRange(kind) {
  document.querySelectorAll('[data-range]').forEach((x) => x.classList.toggle('on', x.dataset.range === kind));
}
function setRange(kind) {
  markRange(kind);
  const today = dkey();
  const d = new Date();
  if (kind === 'today') [R.from, R.to] = [today, today];
  if (kind === 'yesterday') [R.from, R.to] = [shiftKey(today, -1), shiftKey(today, -1)];
  if (kind === '7') [R.from, R.to] = [shiftKey(today, -6), today];
  if (kind === 'month') [R.from, R.to] = [dkey(new Date(d.getFullYear(), d.getMonth(), 1)), today];
  if (kind === 'lastmonth') [R.from, R.to] = [dkey(new Date(d.getFullYear(), d.getMonth() - 1, 1)), dkey(new Date(d.getFullYear(), d.getMonth(), 0))];
}

async function loadReport() {
  $('#rFrom').value = R.from;
  $('#rTo').value = R.to;
  R.data = await api('GET', `/api/report?from=${R.from}&to=${R.to}`);
  const ids = new Set(R.data.employees.map((e) => e.id));
  [...R.sel].forEach((id) => ids.has(id) || R.sel.delete(id));
  renderReport();
}

function renderReport() {
  const emps = R.data.employees;
  $('#reportRows').innerHTML = emps
    .map((e) => {
      const byDay = e.sessions
        .map(
          (s) => `<div class="sess"><span class="t">${dmy(s.startAt)} · ${clockStr(s.startAt)} → ${s.open ? 'đang làm' : clockStr(s.endAt)}
            · ${hm(s.ms)} · ${vnd(s.rate)}/giờ · <b>${vnd(s.money)}</b></span><button class="sm" data-edit="${s.id}">Sửa</button></div>`,
        )
        .join('');
      return `<div class="row rrow" data-id="${e.id}">
        <label class="chk"><input type="checkbox" data-sel ${R.sel.has(e.id) ? 'checked' : ''} aria-label="Chọn ${esc(e.name)}"></label>
        <button class="name" data-detail><b>${esc(e.name)}</b><small>${e.count} lượt · ${hm(e.ms)}${e.active ? '' : ' · đã ngừng theo dõi'}</small></button>
        <span class="num c-count">${e.count}</span>
        <span class="num c-hours">${hm(e.ms)}</span>
        <span class="num"><b>${vnd(e.money)}</b></span>
        <div class="detail" ${R.open.has(e.id) ? '' : 'hidden'}>${byDay}</div>
      </div>`;
    })
    .join('');
  $('#reportEmpty').hidden = emps.length > 0;
  $('#reportTable').hidden = emps.length === 0;
  reportTotals();
}

function reportTotals() {
  const emps = R.data.employees;
  const picked = R.sel.size ? emps.filter((e) => R.sel.has(e.id)) : emps;
  const ms = picked.reduce((a, e) => a + e.ms, 0);
  const money = picked.reduce((a, e) => a + e.money, 0);
  const period = R.from === R.to ? dmy(fromKey(R.from)) : `${dmy(fromKey(R.from))} đến ${dmy(fromKey(R.to))}`;
  $('#rSelInfo').textContent = R.sel.size ? `Đã chọn ${R.sel.size}/${emps.length} người · ${period}` : `Tất cả ${emps.length} người · ${period}`;
  $('#rSelTotal').textContent = `${hm(ms)} · ${vnd(money)}`;
  $('#exportBtn').textContent = R.sel.size ? `Xuất Excel (${R.sel.size} người)` : 'Xuất Excel';
  const all = $('#rCheckAll');
  all.checked = emps.length > 0 && R.sel.size === emps.length;
  all.indeterminate = R.sel.size > 0 && R.sel.size < emps.length;
}

$('#reportRows').addEventListener('click', (ev) => {
  const row = ev.target.closest('.row');
  if (!row) return;
  const id = Number(row.dataset.id);
  if (ev.target.closest('[data-detail]')) {
    R.open.has(id) ? R.open.delete(id) : R.open.add(id);
    row.querySelector('.detail').hidden = !R.open.has(id);
  }
  const edit = ev.target.closest('[data-edit]');
  if (edit) {
    const e = R.data.employees.find((x) => x.id === id);
    openSession(e.name, e.sessions.find((s) => s.id === Number(edit.dataset.edit)));
  }
});
$('#reportRows').addEventListener('change', (ev) => {
  if (!ev.target.matches('[data-sel]')) return;
  const id = Number(ev.target.closest('.row').dataset.id);
  ev.target.checked ? R.sel.add(id) : R.sel.delete(id);
  reportTotals();
});
$('#rCheckAll').addEventListener('change', (ev) => {
  R.sel = ev.target.checked ? new Set(R.data.employees.map((e) => e.id)) : new Set();
  document.querySelectorAll('#reportRows [data-sel]').forEach((c) => (c.checked = ev.target.checked));
  reportTotals();
});
document.querySelectorAll('[data-range]').forEach((b) =>
  b.addEventListener('click', () => {
    setRange(b.dataset.range);
    loadReport().catch((e) => toast(e.message));
  }),
);
for (const id of ['#rFrom', '#rTo']) {
  $(id).addEventListener('change', () => {
    const f = $('#rFrom').value;
    const t = $('#rTo').value;
    if (!f || !t) return;
    if (f > t) return toast('Ngày bắt đầu phải trước ngày kết thúc');
    [R.from, R.to] = [f, t];
    markRange(null);
    loadReport().catch((e) => toast(e.message));
  });
}
$('#exportBtn').addEventListener('click', () => {
  if (!R.data?.employees.length) return toast('Không có dữ liệu để xuất');
  const a = document.createElement('a');
  a.href = `/api/report.xlsx?from=${R.from}&to=${R.to}&ids=${[...R.sel].join(',')}`;
  a.download = '';
  document.body.appendChild(a);
  a.click();
  a.remove();
});

// ---------- NHÂN VIÊN VÀ GIÁ ----------
async function loadStaff() {
  const [{ defaultRate: def }, { employees }] = await Promise.all([api('GET', '/api/settings'), api('GET', '/api/employees?all=1')]);
  defaultRate = def;
  loadBotStatus();
  loadBotUsers();
  loadClockLink(employees);
  if (document.activeElement !== $('#defaultRate')) $('#defaultRate').value = def ? def : '';
  $('#staffRows').innerHTML = employees.length
    ? employees
        .map(
          (e) => `<form class="row srow ${e.active ? '' : 'off'}" data-id="${e.id}">
        <input name="name" value="${esc(e.name)}" aria-label="Tên" maxlength="80" required>
        <input name="rate" value="${e.rate ?? ''}" inputmode="numeric" placeholder="Mặc định ${vnd(def)}" aria-label="Đơn giá riêng">
        <span class="muted small">${e.active ? 'Đang theo dõi' : 'Đã ngừng'}</span>
        <div class="btns">
          <button type="submit" class="soft">Lưu</button>
          <button type="button" data-active="${e.active ? 0 : 1}">${e.active ? 'Ngừng theo dõi' : 'Khôi phục'}</button>
          <button type="button" class="danger soft-danger" data-del>Xoá</button>
        </div>
      </form>`,
        )
        .join('')
    : '<p class="muted" style="padding:16px">Chưa có nhân viên nào.</p>';
}
$('#defaultForm').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const v = $('#defaultRate').value.trim();
  if (!v) return toast('Nhập giá mặc định');
  const applyAll = $('#applyAll').checked;
  if (applyAll && !confirm('Bỏ giá riêng của tất cả nhân viên và dùng giá mặc định này?')) return;
  try {
    const s = await api('PUT', '/api/settings', { defaultRate: v, applyAll });
    $('#applyAll').checked = false;
    $('#defaultRate').blur();
    toast(`Đã lưu giá mặc định ${vnd(s.defaultRate)}/giờ${applyAll ? ' cho tất cả' : ''}`);
    loadStaff();
  } catch (e) {
    toast(e.message);
  }
});
$('#staffRows').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const f = ev.target;
  try {
    const e = await api('PATCH', `/api/employees/${f.dataset.id}`, {
      name: f.elements.name.value,
      rate: f.elements.rate.value.trim() === "" ? null : f.elements.rate.value.trim(),
    });
    toast(`Đã lưu ${e.name}`);
    loadStaff();
  } catch (e) {
    toast(e.message);
  }
});
$('#staffRows').addEventListener('click', async (ev) => {
  const del = ev.target.closest('[data-del]');
  if (del) {
    const f = del.closest('form');
    const name = f.elements.name.defaultValue;
    if (!confirm(`Xoá ${name} và toàn bộ giờ làm đã ghi của người này?\n\nKhông khôi phục lại được, báo cáo cũ cũng mất phần của người này. Nếu chỉ muốn ẩn khỏi danh sách, hãy bấm Ngừng theo dõi.`)) return;
    try {
      const r = await api('DELETE', `/api/employees/${f.dataset.id}`);
      toast(r.sessions ? `Đã xoá ${r.name} và ${r.sessions} lượt chấm công` : `Đã xoá ${r.name}`);
      loadStaff();
    } catch (e) {
      toast(e.message);
    }
    return;
  }
  const b = ev.target.closest('[data-active]');
  if (!b) return;
  const id = b.closest('form').dataset.id;
  try {
    const e = await api('PATCH', `/api/employees/${id}`, { active: b.dataset.active === '1' });
    toast(e.active ? `Đã khôi phục ${e.name}` : `Đã ngừng theo dõi ${e.name}. Lịch sử vẫn giữ trong báo cáo.`);
    loadStaff();
  } catch (e) {
    toast(e.message);
  }
});

// ---------- Bot Telegram ----------
function renderBot(st) {
  const el = $('#botStatus');
  const b = $('#botSetup');
  b.hidden = true;
  if (!st.configured) {
    el.textContent = 'Chưa bật. Thêm TELEGRAM_BOT_TOKEN vào cấu hình rồi tải lại trang.';
    return;
  }
  if (st.error) {
    el.textContent = st.error;
    return;
  }
  const who = st.allowedCount ? `${st.allowedCount} người được dùng` : 'chưa cấp quyền cho ai';
  if (st.webhookUrl && st.webhookUrl.endsWith('/api/telegram')) {
    el.textContent = `Đã kết nối @${st.username} · ${who}${st.lastError ? ` · Lỗi gần nhất: ${st.lastError}` : ''}`;
    b.textContent = 'Kết nối lại';
  } else {
    el.textContent = `Bot @${st.username} chưa được kết nối với trang này · ${who}`;
    b.textContent = 'Kết nối bot';
  }
  b.hidden = false;
}
async function loadBotUsers() {
  try {
    const { users } = await api('GET', '/api/bot-users');
    $('#botUsers').innerHTML = users.length
      ? users
          .map(
            (u) => `<li><span><b>${esc(u.name || (u.fixed ? 'Cài sẵn' : 'Không tên'))}</b> <code>${esc(u.id)}</code></span>${
              u.fixed ? '<small class="muted">cài trên Vercel</small>' : `<button type="button" class="sm danger" data-rm-user="${esc(u.id)}">Bỏ quyền</button>`
            }</li>`,
          )
          .join('')
      : '<li class="muted small">Chưa cấp quyền cho ai.</li>';
  } catch (e) {
    $('#botUsers').innerHTML = `<li class="muted small">${esc(e.message)}</li>`;
  }
}
$('#botUserForm').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const f = ev.target;
  try {
    const u = await api('POST', '/api/bot-users', { id: f.elements.uid.value, name: f.elements.uname.value });
    f.reset();
    toast(`Đã cho ${u.name || u.id} dùng bot. Người đó nhắn /menu để bắt đầu.`);
    loadBotUsers();
    loadBotStatus();
  } catch (e) {
    toast(e.message);
  }
});
$('#botUsers').addEventListener('click', async (ev) => {
  const b = ev.target.closest('[data-rm-user]');
  if (!b || !confirm('Bỏ quyền dùng bot của người này?')) return;
  try {
    await api('DELETE', `/api/bot-users/${encodeURIComponent(b.dataset.rmUser)}`);
    toast('Đã bỏ quyền');
    loadBotUsers();
    loadBotStatus();
  } catch (e) {
    toast(e.message);
  }
});
async function loadBotStatus() {
  try {
    renderBot(await api('GET', '/api/telegram/status'));
  } catch (e) {
    $('#botStatus').textContent = e.message;
  }
}
$('#botSetup').addEventListener('click', async () => {
  const b = $('#botSetup');
  b.disabled = true;
  try {
    renderBot(await api('POST', '/api/telegram/setup'));
    toast('Đã kết nối bot. Nhắn /menu cho bot để thử.');
  } catch (e) {
    toast(e.message);
  } finally {
    b.disabled = false;
  }
});

api('GET', '/api/me')
  .then((me) => {
    $('#logoutBtn').hidden = !me.authRequired;
    if (me.authRequired && !me.authed) showLogin();
    else route();
  })
  .catch((e) => {
    toast(e.message);
    route();
  });

// ---------- Giao diện sáng / tối ----------
const darkMq = matchMedia('(prefers-color-scheme: dark)');
const isDark = () => (document.documentElement.dataset.theme || (darkMq.matches ? 'dark' : 'light')) === 'dark';
function syncThemeMeta() {
  document.querySelector('meta[name=theme-color]').content = isDark() ? '#0a1020' : '#1e3a8a';
  $('#themeBtn').title = isDark() ? 'Chuyển sang giao diện sáng' : 'Chuyển sang giao diện tối';
}
$('#themeBtn').addEventListener('click', () => {
  const next = isDark() ? 'light' : 'dark';
  // Chọn trùng với cài đặt của máy thì bỏ lựa chọn riêng, để sau này tự theo máy.
  const sys = darkMq.matches ? 'dark' : 'light';
  if (next === sys) delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = next;
  try {
    next === sys ? localStorage.removeItem('theme') : localStorage.setItem('theme', next);
  } catch {}
  syncThemeMeta();
});
darkMq.addEventListener('change', syncThemeMeta);
syncThemeMeta();

// ---------- Link chấm công cho nhân viên ----------
const clockUrl = (token) => `${location.origin}/cham?k=${encodeURIComponent(token)}`;
const linkWho = () => $('#linkWho').value;
const linkName = () => $('#linkWho').selectedOptions[0]?.textContent || '';
async function loadClockLink(employees) {
  if (employees) {
    // Giữ lựa chọn đang có khi danh sách nhân viên tải lại.
    const keep = linkWho();
    $('#linkWho').innerHTML =
      '<option value="">Tất cả nhân viên</option>' +
      employees.map((e) => `<option value="${e.id}">${esc(e.name)}${e.active ? '' : ' (ngừng theo dõi)'}</option>`).join('');
    $('#linkWho').value = employees.some((e) => String(e.id) === keep) ? keep : '';
  }
  const who = linkWho();
  $('#linkUrl').value = 'Đang tải…';
  try {
    const { token } = await api('GET', '/api/clock-link' + (who ? `?employee=${who}` : ''));
    if (who === linkWho()) $('#linkUrl').value = clockUrl(token);
  } catch (e) {
    $('#linkUrl').value = e.message;
  }
}
$('#linkWho').addEventListener('change', () => loadClockLink());
$('#linkCopy').addEventListener('click', async () => {
  const v = $('#linkUrl').value;
  try {
    await navigator.clipboard.writeText(v);
  } catch {
    $('#linkUrl').select();
    document.execCommand('copy');
  }
  toast(linkWho() ? `Đã sao chép link riêng của ${linkName()}. Gửi cho người đó qua Zalo hoặc Telegram.` : 'Đã sao chép link. Gửi cho nhân viên qua Zalo hoặc Telegram.');
});
$('#linkOpen').addEventListener('click', () => window.open($('#linkUrl').value, '_blank', 'noopener'));
$('#linkUrl').addEventListener('focus', (ev) => ev.target.select());
$('#linkRotate').addEventListener('click', async () => {
  const who = linkWho();
  const msg = who
    ? `Tạo link mới cho ${linkName()}? Link cũ của người này sẽ không dùng được nữa.`
    : 'Tạo link chung mới? Link chung cũ sẽ không dùng được nữa (link riêng của từng người vẫn giữ nguyên).';
  if (!confirm(msg)) return;
  try {
    const { token } = await api('POST', '/api/clock-link/rotate', { employeeId: who ? Number(who) : null });
    $('#linkUrl').value = clockUrl(token);
    toast('Đã tạo link mới. Link cũ đã hết tác dụng.');
  } catch (e) {
    toast(e.message);
  }
});
