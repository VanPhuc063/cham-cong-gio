// Trang chấm công cho nhân viên: chỉ bấm Vào ca / Ra ca, không thấy giá và tiền.
// Mở bằng link có mã bí mật: /cham?k=<mã>. Không cần đăng nhập.
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const pad = (n) => String(n).padStart(2, '0');
const clockStr = (t) => {
  const d = new Date(t);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
const hm = (ms) => {
  const m = Math.floor(Math.max(0, ms) / 60000);
  return `${Math.floor(m / 60)}h${pad(m % 60)}`;
};

// Giữ mã trong máy để lần sau mở trang không có mã vẫn dùng được. Mã vẫn để trên địa chỉ
// để "Thêm vào màn hình chính" mang theo được.
const params = new URLSearchParams(location.search);
let key = params.get('k') || '';
try {
  if (key) localStorage.setItem('clockKey', key);
  else key = localStorage.getItem('clockKey') || '';
} catch {}

const S = { data: null, offset: 0, busy: new Set() };
const now = () => Date.now() + S.offset;

async function api(method, path, body) {
  const res = await fetch(path, {
    method,
    headers: { 'Content-Type': 'application/json', 'X-Clock-Key': key },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || 'Có lỗi, thử lại sau.');
    err.status = res.status;
    throw err;
  }
  return data;
}

function showMessage(html) {
  $('#list').innerHTML = '';
  $('#search').hidden = true;
  $('#msg').innerHTML = html;
  $('#msg').hidden = false;
}

async function load() {
  if (!key) return showMessage('<p><b>Thiếu mã chấm công</b></p><p class="muted">Mở trang bằng link quản lý gửi cho bạn.</p>');
  try {
    const d = await api('GET', '/api/clock/day');
    S.data = d;
    S.offset = d.now - Date.now();
    render();
  } catch (e) {
    if (e.status === 403) {
      try {
        localStorage.removeItem('clockKey');
      } catch {}
      return showMessage(`<p><b>Link không còn dùng được</b></p><p class="muted">${esc(e.message)}</p>`);
    }
    toast(e.message);
  }
}

function render() {
  const emps = S.data.employees;
  $('#msg').hidden = true;
  if (!emps.length) return showMessage('<p><b>Chưa có nhân viên nào</b></p><p class="muted">Quản lý cần thêm nhân viên trước.</p>');
  $('#search').hidden = S.data.single || emps.length < 8;
  // Link riêng: tiêu đề ghi tên người đó cho dễ nhận ra.
  if (S.data.single) {
    $('h1').textContent = emps[0].name;
    document.title = `Chấm công · ${emps[0].name}`;
  }
  const q = $('#search').value.trim().toLowerCase();
  $('#list').innerHTML = emps
    .filter((e) => !q || e.name.toLowerCase().includes(q))
    .map(
      (e) => `<div class="clock-card" data-id="${e.id}">
        <div class="who"><b>${esc(e.name)}</b><span class="st"></span></div>
        <button class="clock" data-clock></button>
      </div>`,
    )
    .join('');
  tick();
}

function tick() {
  if (!S.data) return;
  const n = now();
  for (const e of S.data.employees) {
    const card = document.querySelector(`.clock-card[data-id="${e.id}"]`);
    if (!card) continue;
    const ms = e.sessions.reduce((a, s) => a + ((s.open ? n : s.endAt) - s.startAt), 0);
    let st;
    if (e.openSince) st = `<span class="pill on">Đang làm</span> từ ${clockStr(e.openSince)} · ${hm(n - e.openSince)}`;
    else if (e.sessions.length) st = `<span class="pill off">Đã nghỉ</span> hôm nay ${hm(ms)}`;
    else st = '<span class="pill off">Chưa vào ca</span>';
    const el = card.querySelector('.st');
    if (el.innerHTML !== st) el.innerHTML = st;
    const b = card.querySelector('[data-clock]');
    const label = e.openSince ? 'Ra ca' : 'Vào ca';
    if (b.textContent !== label) b.textContent = label;
    b.className = `clock ${e.openSince ? 'out' : 'in'}`;
    b.disabled = S.busy.has(e.id);
  }
}

$('#list').addEventListener('click', async (ev) => {
  const b = ev.target.closest('[data-clock]');
  if (!b) return;
  const id = Number(b.closest('.clock-card').dataset.id);
  const emp = S.data.employees.find((e) => e.id === id);
  const action = emp.openSince ? 'out' : 'in';
  S.busy.add(id);
  tick();
  try {
    const r = await api('POST', `/api/clock/${id}`, { action });
    await load();
    if (r.already) return toast(action === 'in' ? `${r.name} đang trong ca rồi` : `${r.name} đã ra ca rồi`);
    const s = r.session;
    const msg = action === 'in' ? `${r.name} vào ca lúc ${clockStr(s.startAt)}` : `${r.name} ra ca lúc ${clockStr(s.endAt)} · làm ${hm(s.ms)}`;
    toast(msg, async () => {
      await api('POST', `/api/clock/undo/${s.id}`, { action });
      await load();
      toast('Đã hoàn tác');
    });
  } catch (e) {
    toast(e.message);
  } finally {
    S.busy.delete(id);
    tick();
  }
});
$('#search').addEventListener('input', render);

let toastTimer;
function toast(text, undo) {
  $('#toastText').textContent = text;
  const u = $('#toastUndo');
  u.hidden = !undo;
  u.onclick = undo
    ? async () => {
        u.hidden = true;
        try {
          await undo();
        } catch (e) {
          toast(e.message);
        }
      }
    : null;
  $('#toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => ($('#toast').hidden = true), undo ? 10000 : 4000);
}

// Giao diện sáng / tối, dùng chung lựa chọn với trang quản lý trên cùng thiết bị.
const darkMq = matchMedia('(prefers-color-scheme: dark)');
const isDark = () => (document.documentElement.dataset.theme || (darkMq.matches ? 'dark' : 'light')) === 'dark';
const syncMeta = () => (document.querySelector('meta[name=theme-color]').content = isDark() ? '#0a1020' : '#1e3a8a');
$('#themeBtn').addEventListener('click', () => {
  const next = isDark() ? 'light' : 'dark';
  const sys = darkMq.matches ? 'dark' : 'light';
  if (next === sys) delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = next;
  try {
    next === sys ? localStorage.removeItem('theme') : localStorage.setItem('theme', next);
  } catch {}
  syncMeta();
});
darkMq.addEventListener('change', syncMeta);
syncMeta();

const d = new Date();
const days = ['Chủ nhật', 'Thứ Hai', 'Thứ Ba', 'Thứ Tư', 'Thứ Năm', 'Thứ Sáu', 'Thứ Bảy'];
$('#today').textContent = `${days[d.getDay()]}, ${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()}`;

load();
setInterval(tick, 1000);
setInterval(() => document.visibilityState === 'visible' && load(), 15000);
document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && load());
