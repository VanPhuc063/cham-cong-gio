// Toàn bộ API. Dùng chung cho máy chủ chạy trên máy (server.js) và hàm Vercel (api/index.js).
import { createHmac, timingSafeEqual } from 'node:crypto';
import { Store, UserError, parseRate } from './store.js';
import { openClient, ConfigError } from './db.js';
import { addDays, dayKey, dayStart, fmtClock, fmtDate, isDayKey } from './time.js';
import { buildXlsx } from './xlsx.js';
import { createBot, webhookSecret } from './bot.js';

process.env.TZ = process.env.APP_TZ || 'Asia/Ho_Chi_Minh';

let storePromise;
export function getStore() {
  storePromise ??= openClient()
    .then((c) => new Store(c))
    .catch((err) => {
      storePromise = null;
      throw err;
    });
  return storePromise;
}

let botInstance;
async function getBot() {
  if (!process.env.TELEGRAM_BOT_TOKEN) return null;
  botInstance ??= createBot(await getStore(), {
    token: process.env.TELEGRAM_BOT_TOKEN,
    allowedIds: (process.env.TELEGRAM_ALLOWED_IDS || '').split(',').map((s) => s.trim()).filter(Boolean),
  });
  return botInstance;
}
export { getBot };

// ---------- Tiện ích HTTP ----------
function send(res, status, body, headers = {}) {
  const isBuf = Buffer.isBuffer(body);
  res.writeHead(status, {
    'Content-Type': isBuf ? 'application/octet-stream' : 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...headers,
  });
  res.end(isBuf ? body : JSON.stringify(body));
}

async function readJson(req) {
  // Vercel có thể đã đọc sẵn body vào req.body.
  const pre = req.body;
  if (pre !== undefined && pre !== null) {
    if (Buffer.isBuffer(pre)) return pre.length ? JSON.parse(pre.toString('utf8')) : {};
    if (typeof pre === 'string') return pre ? JSON.parse(pre) : {};
    return pre;
  }
  let size = 0;
  const chunks = [];
  for await (const c of req) {
    size += c.length;
    if (size > 200_000) throw new UserError('Dữ liệu gửi lên quá lớn');
    chunks.push(c);
  }
  if (!chunks.length) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new UserError('Dữ liệu không đúng định dạng');
  }
}

// ---------- Đăng nhập bằng mật khẩu (cookie ký HMAC, không lưu phiên) ----------
const COOKIE = 'cc_auth';
const password = () => process.env.APP_PASSWORD || '';
const authToken = () => createHmac('sha256', password()).update('cham-cong-gio/v1').digest('hex');
const safeEqual = (a, b) => {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && timingSafeEqual(x, y);
};
function readCookie(req, name) {
  for (const part of (req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return '';
}
function isHttps(req) {
  return !!process.env.VERCEL || req.headers['x-forwarded-proto'] === 'https';
}
function isAuthed(req) {
  if (!password()) return true;
  return safeEqual(readCookie(req, COOKIE), authToken());
}
function authCookie(req, value, maxAge) {
  return `${COOKIE}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${isHttps(req) ? '; Secure' : ''}`;
}

function rateFromBody(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = parseRate(v);
  if (!Number.isFinite(n)) throw new UserError('Đơn giá phải là số tiền hợp lệ, ví dụ 35000');
  return n;
}

function rangeFrom(url) {
  const today = dayKey(Date.now());
  const from = url.searchParams.get('from') || today;
  const to = url.searchParams.get('to') || from;
  if (!isDayKey(from) || !isDayKey(to)) throw new UserError('Ngày không hợp lệ');
  if (from > to) throw new UserError('Ngày bắt đầu phải trước ngày kết thúc');
  if (addDays(from, 400) < to) throw new UserError('Khoảng ngày tối đa khoảng 1 năm');
  return { from, to };
}

// Đường dẫn API thật. Trên Vercel, vercel.json chuyển /api/<x> sang /api/index?__path=<x>.
function apiPath(url) {
  const p = url.searchParams.get('__path');
  if (p !== null) return '/api/' + p.replace(/^\/+/, '');
  return url.pathname.replace(/\/+$/, '') || '/';
}

// ---------- Bộ xử lý chính ----------
export async function handleApi(req, res) {
  const url = new URL(req.url, 'http://localhost');
  const p = apiPath(url);
  try {
    if (process.env.VERCEL && !password()) {
      throw new ConfigError('Chưa đặt APP_PASSWORD trên Vercel. Vào Settings → Environment Variables để thêm.');
    }
    return await route(req, res, url, p);
  } catch (err) {
    if (err instanceof UserError) return send(res, 400, { error: err.message });
    if (err instanceof ConfigError) return send(res, 503, { error: err.message });
    console.error(err);
    return send(res, 500, { error: 'Có lỗi ở máy chủ. Thử lại sau.' });
  }
}

async function route(req, res, url, p) {
  const M = req.method;
  let mm;
  const m = (re) => (mm = p.match(re));

  // Không cần đăng nhập
  if (M === 'GET' && p === '/api/me') return send(res, 200, { authRequired: !!password(), authed: isAuthed(req) });
  if (M === 'POST' && p === '/api/login') {
    const b = await readJson(req);
    if (!password() || safeEqual(String(b.password ?? ''), password())) {
      return send(res, 200, { ok: true }, { 'Set-Cookie': authCookie(req, authToken(), 30 * 24 * 3600) });
    }
    await new Promise((r) => setTimeout(r, 600));
    return send(res, 401, { error: 'Sai mật khẩu' });
  }
  if (M === 'POST' && p === '/api/logout') return send(res, 200, { ok: true }, { 'Set-Cookie': authCookie(req, '', 0) });
  if (M === 'POST' && p === '/api/telegram') return telegramWebhook(req, res);
  if (p.startsWith('/api/clock/')) return clockApi(req, res, p);

  if (!isAuthed(req)) return send(res, 401, { error: 'Cần đăng nhập' });
  const store = await getStore();

  if (M === 'GET' && p === '/api/day') {
    const date = url.searchParams.get('date') || dayKey(Date.now());
    if (!isDayKey(date)) throw new UserError('Ngày không hợp lệ');
    return send(res, 200, await store.day(date));
  }
  if (M === 'GET' && p === '/api/settings') return send(res, 200, await store.settings());
  if (M === 'PUT' && p === '/api/settings') {
    const b = await readJson(req);
    const rate = rateFromBody(b.defaultRate);
    if (rate === null) throw new UserError('Nhập đơn giá mặc định');
    return send(res, 200, await store.setDefaultRate(rate, !!b.applyAll));
  }
  if (M === 'GET' && p === '/api/employees') {
    return send(res, 200, { employees: await store.employees({ includeInactive: url.searchParams.get('all') === '1' }) });
  }
  if (M === 'POST' && p === '/api/employees') {
    const b = await readJson(req);
    return send(res, 201, await store.addEmployee(b.name, rateFromBody(b.rate)));
  }
  if (M === 'PATCH' && m(/^\/api\/employees\/(\d+)$/)) {
    const b = await readJson(req);
    const patch = {};
    if ('name' in b) patch.name = b.name;
    if ('rate' in b) patch.rate = rateFromBody(b.rate);
    if ('active' in b) patch.active = !!b.active;
    return send(res, 200, await store.updateEmployee(Number(mm[1]), patch));
  }
  if (M === 'DELETE' && m(/^\/api\/employees\/(\d+)$/)) return send(res, 200, await store.deleteEmployee(Number(mm[1])));
  if (M === 'POST' && m(/^\/api\/employees\/(\d+)\/clock$/)) {
    const b = await readJson(req);
    return send(res, 200, await store.clock(Number(mm[1]), b.action));
  }
  if (M === 'POST' && m(/^\/api\/sessions\/(\d+)\/undo$/)) {
    const b = await readJson(req);
    return send(res, 200, await store.undo(Number(mm[1]), b.action));
  }
  if (M === 'PATCH' && m(/^\/api\/sessions\/(\d+)$/)) {
    const b = await readJson(req);
    return send(res, 200, await store.updateSession(Number(mm[1]), { startAt: Number(b.startAt), endAt: b.endAt == null ? null : Number(b.endAt), rate: b.rate == null || b.rate === '' ? null : rateFromBody(b.rate) }));
  }
  if (M === 'DELETE' && m(/^\/api\/sessions\/(\d+)$/)) return send(res, 200, await store.deleteSession(Number(mm[1])));
  if (M === 'GET' && p === '/api/report') {
    const { from, to } = rangeFrom(url);
    return send(res, 200, await store.report(from, to));
  }
  if (M === 'GET' && p === '/api/report.xlsx') {
    const { from, to } = rangeFrom(url);
    const ids = (url.searchParams.get('ids') || '').split(',').filter(Boolean).map(Number);
    return sendXlsx(res, await store.report(from, to), ids);
  }
  if (M === 'GET' && p === '/api/clock-link') {
    const id = Number(url.searchParams.get('employee')) || null;
    if (id && !(await store.employee(id))) throw new UserError('Không tìm thấy nhân viên');
    return send(res, 200, { token: await store.clockToken({ employeeId: id }) });
  }
  if (M === 'POST' && p === '/api/clock-link/rotate') {
    const b = await readJson(req);
    return send(res, 200, { token: await store.rotateClockToken(Number(b.employeeId) || null) });
  }
  if (M === 'GET' && p === '/api/bot-users') {
    const fixed = (process.env.TELEGRAM_ALLOWED_IDS || '').split(',').map((s) => s.trim()).filter(Boolean);
    const extra = (await store.botUsers()).filter((u) => !fixed.includes(u.id));
    return send(res, 200, { users: [...fixed.map((id) => ({ id, name: '', fixed: true })), ...extra] });
  }
  if (M === 'POST' && p === '/api/bot-users') {
    const b = await readJson(req);
    return send(res, 201, await store.addBotUser(b.id, b.name));
  }
  if (M === 'DELETE' && m(/^\/api\/bot-users\/(\d+)$/)) return send(res, 200, await store.removeBotUser(mm[1]));
  if (M === 'GET' && p === '/api/telegram/status') return send(res, 200, await telegramStatus());
  if (M === 'POST' && p === '/api/telegram/setup') return send(res, 200, await telegramSetup(req));
  return send(res, 404, { error: 'Không tìm thấy' });
}

// ---------- Link chấm công: chỉ xem danh sách và bấm Vào/Ra, không thấy giá và tiền ----------
async function clockApi(req, res, p) {
  const store = await getStore();
  const scope = await store.clockScope(String(req.headers['x-clock-key'] || ''));
  if (!scope) {
    await new Promise((r) => setTimeout(r, 400));
    return send(res, 403, { error: 'Link chấm công không còn dùng được. Hỏi quản lý để lấy link mới.' });
  }
  const M = req.method;
  let mm;
  const m = (re) => (mm = p.match(re));
  // Link riêng chỉ được đụng tới đúng một người.
  const allowed = (id) => scope.all || scope.employeeId === id;
  const denied = () => send(res, 403, { error: 'Link này không dùng được cho nhân viên đó.' });
  if (M === 'GET' && p === '/api/clock/day') {
    const now = Date.now();
    const d = await store.day(dayKey(now), now);
    return send(res, 200, {
      now,
      single: !scope.all,
      employees: d.employees
        .filter((e) => (scope.all ? e.active : e.id === scope.employeeId))
        .map((e) => ({
          id: e.id,
          name: e.name,
          sessions: e.sessions.map((s) => ({ id: s.id, startAt: s.startAt, endAt: s.endAt, open: s.open })),
          openSince: e.openSession ? e.openSession.startAt : null,
        })),
    });
  }
  if (M === 'POST' && m(/^\/api\/clock\/(\d+)$/)) {
    const b = await readJson(req);
    if (b.action !== 'in' && b.action !== 'out') throw new UserError('Thao tác không hợp lệ');
    if (!allowed(Number(mm[1]))) return denied();
    const r = await store.clock(Number(mm[1]), b.action);
    const s = r.session;
    return send(res, 200, {
      action: r.action,
      already: r.already,
      name: r.employee.name,
      session: s ? { id: s.id, startAt: s.startAt, endAt: s.endAt, ms: s.ms } : null,
    });
  }
  if (M === 'POST' && m(/^\/api\/clock\/undo\/(\d+)$/)) {
    const b = await readJson(req);
    const s = await store.session(Number(mm[1]));
    if (!s) throw new UserError('Lượt này không còn nữa');
    if (!allowed(s.employeeId)) return denied();
    const r = await store.undo(s.id, b.action === 'in' ? 'in' : 'out');
    return send(res, 200, { undone: r.undone, name: r.employee?.name ?? '' });
  }
  return send(res, 404, { error: 'Không tìm thấy' });
}

// ---------- Telegram ----------
async function telegramWebhook(req, res) {
  const bot = await getBot();
  const secret = req.headers['x-telegram-bot-api-secret-token'] || '';
  if (!bot || !safeEqual(secret, webhookSecret(process.env.TELEGRAM_BOT_TOKEN))) return send(res, 403, { error: 'Không hợp lệ' });
  const update = await readJson(req);
  try {
    await bot.handleUpdate(update);
  } catch (err) {
    // Vẫn trả 200 để Telegram không gửi lại mãi một tin lỗi.
    console.error('Bot Telegram:', err);
  }
  return send(res, 200, { ok: true });
}

function publicBaseUrl(req) {
  if (process.env.PUBLIC_URL) return process.env.PUBLIC_URL.replace(/\/+$/, '');
  if (process.env.VERCEL_PROJECT_PRODUCTION_URL) return `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`;
  return `${isHttps(req) ? 'https' : 'http'}://${req.headers['x-forwarded-host'] || req.headers.host}`;
}

async function telegramStatus() {
  const bot = await getBot();
  if (!bot) return { configured: false };
  try {
    const [me, info] = await Promise.all([bot.call('getMe'), bot.call('getWebhookInfo')]);
    return {
      configured: true,
      username: me.username,
      webhookUrl: info.url || '',
      pending: info.pending_update_count || 0,
      lastError: info.last_error_message || '',
      allowedCount: new Set([...bot.allowedIds, ...(await (await getStore()).botUsers()).map((u) => u.id)]).size,
    };
  } catch (err) {
    return { configured: true, error: `Không kết nối được Telegram: ${err.message}` };
  }
}

async function telegramSetup(req) {
  const bot = await getBot();
  if (!bot) throw new UserError('Chưa đặt TELEGRAM_BOT_TOKEN');
  const base = publicBaseUrl(req);
  if (!base.startsWith('https://')) throw new UserError('Telegram chỉ gửi tin tới địa chỉ https. Hãy làm bước này trên trang Vercel.');
  await bot.setupWebhook(`${base}/api/telegram`);
  return telegramStatus();
}

// ---------- Xuất Excel ----------
function sendXlsx(res, rep, ids) {
  const { from, to } = rep;
  const emps = ids.length ? rep.employees.filter((e) => ids.includes(e.id)) : rep.employees;
  const hours = (ms) => Math.round((ms / 3600000) * 100) / 100;
  const B = (v) => ({ v, style: 'bold' });
  const period = from === to ? fmtDate(dayStart(from)) : `${fmtDate(dayStart(from))} - ${fmtDate(dayStart(to))}`;

  const summary = [
    [B(`TÍNH TIỀN THEO GIỜ: ${period}`)],
    [],
    [B('Nhân viên'), B('Số lượt'), B('Số giờ'), B('Thành tiền (đ)')],
    ...emps.map((e) => [e.name, e.count, { v: hours(e.ms), style: 'hours' }, { v: e.money, style: 'money' }]),
    [
      B('Tổng cộng'),
      B(emps.reduce((a, e) => a + e.count, 0)),
      { v: hours(emps.reduce((a, e) => a + e.ms, 0)), style: 'hours' },
      { v: emps.reduce((a, e) => a + e.money, 0), style: 'moneyBold' },
    ],
  ];
  const detail = [[B('Nhân viên'), B('Ngày'), B('Giờ vào'), B('Giờ ra'), B('Số giờ'), B('Đơn giá (đ/giờ)'), B('Thành tiền (đ)')]];
  for (const e of emps) {
    for (const s of e.sessions) {
      detail.push([
        e.name,
        fmtDate(s.startAt),
        fmtClock(s.startAt),
        s.open ? 'Đang làm' : dayKey(s.endAt) !== dayKey(s.startAt) ? `${fmtClock(s.endAt)} (${fmtDate(s.endAt)})` : fmtClock(s.endAt),
        { v: hours(s.ms), style: 'hours' },
        { v: s.rate, style: 'money' },
        { v: s.money, style: 'money' },
      ]);
    }
  }
  const buf = buildXlsx([
    { name: 'Tổng hợp', cols: [28, 10, 10, 16], rows: summary },
    { name: 'Chi tiết', cols: [28, 12, 10, 20, 10, 16, 16], rows: detail },
  ]);
  const fname = `cham-cong_${from}${from === to ? '' : '_' + to}.xlsx`;
  send(res, 200, buf, {
    'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'Content-Disposition': `attachment; filename="${fname}"`,
  });
}
