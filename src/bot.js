// Bot Telegram. Không giữ gì trong bộ nhớ: trạng thái tạm lưu trong bảng bot_state,
// nên chạy được trên Vercel (mỗi tin nhắn là một lần gọi hàm riêng).
import { createHmac } from 'node:crypto';
import { UserError, parseRate } from './store.js';
import { dayKey, fmtClock, fmtHM, fmtVnd, pad } from './time.js';

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const short = (s, n = 22) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
const chunk = (arr, n) => arr.reduce((rows, x, i) => (i % n ? rows[rows.length - 1].push(x) : rows.push([x]), rows), []);
const btn = (text, data) => ({ text, callback_data: data });
const todayLabel = () => {
  const d = new Date();
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}`;
};
const rateLabel = (e) => `${fmtVnd(e.effectiveRate)}/giờ${e.usesDefault ? ' (mặc định)' : ''}`;

export const APP_NAME = 'TÍNH TIỀN THEO GIỜ';

// Tên và lời giới thiệu hiện trong Telegram (thay cho tên đặt lúc tạo bot ở BotFather).
const PROFILE = {
  name: APP_NAME,
  short_description: 'Bấm Vào ca / Ra ca để tính giờ và tiền cho nhân viên.',
  description: 'TÍNH TIỀN THEO GIỜ\n\nThêm nhân viên, bấm Vào ca / Ra ca, bot tự tính giờ làm và số tiền theo đơn giá mỗi giờ. Gõ /menu để bắt đầu.',
};

export const COMMANDS = [
  { command: 'menu', description: 'Danh sách nhân viên, bấm Vào/Ra ca' },
  { command: 'tong', description: 'Tổng kết hôm nay' },
  { command: 'them', description: 'Thêm nhân viên' },
  { command: 'gia', description: 'Đổi đơn giá của nhân viên' },
  { command: 'xoa', description: 'Xoá nhân viên' },
  { command: 'giamacdinh', description: 'Xem hoặc đổi giá mặc định' },
  { command: 'id', description: 'Xem ID Telegram của bạn' },
];

// Mã bí mật để Telegram gửi kèm mỗi tin, suy ra từ token nên không cần cấu hình thêm.
export function webhookSecret(token) {
  return createHmac('sha256', String(token || '')).update('cham-cong-gio/webhook').digest('hex').slice(0, 48);
}

export function createBot(store, { token, allowedIds }) {
  const allowed = new Set(allowedIds.map(String));

  async function call(method, params = {}) {
    const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    });
    const json = await res.json();
    if (!json.ok) {
      if (/message is not modified/.test(json.description)) return null;
      const err = new Error(`${method}: ${json.description}`);
      err.code = json.error_code;
      throw err;
    }
    return json.result;
  }

  const sendView = (chatId, view) => call('sendMessage', { chat_id: chatId, parse_mode: 'HTML', ...view });
  const editView = (msg, view) => call('editMessageText', { chat_id: msg.chat.id, message_id: msg.message_id, parse_mode: 'HTML', ...view });

  const flowKey = (chatId) => `flow:${chatId}`;
  const selKey = (msg) => `sel:${msg.chat.id}:${msg.message_id}`;

  // ---------- Các màn hình ----------
  async function menuView() {
    const d = await store.day(dayKey(Date.now()));
    const emps = d.employees.filter((e) => e.active);
    const lines = [`<b>${APP_NAME}</b>`, `Hôm nay ${todayLabel()}`];
    if (!emps.length) lines.push('Chưa có nhân viên nào. Bấm "Thêm nhân viên" để bắt đầu.');
    else lines.push(`Đang làm: ${d.totals.working}/${emps.length} người`, 'Bấm vào tên để Vào ca hoặc Ra ca.');
    const people = emps.map((e) => btn(e.openSession ? `🟢 ${short(e.name)} · ${fmtHM(e.openSession.ms)}` : `⚪ ${short(e.name)}`, `e:${e.id}`));
    return {
      text: lines.join('\n'),
      reply_markup: {
        inline_keyboard: [...chunk(people, 2), [btn('➕ Thêm nhân viên', 'a'), btn('🗑 Xoá nhân viên', 'dl')], [btn('📊 Tổng kết hôm nay', 's'), btn('🔄 Làm mới', 'm')]],
      },
    };
  }

  async function cardView(id, header = '') {
    const d = await store.day(dayKey(Date.now()));
    const e = d.employees.find((x) => x.id === id);
    if (!e || !e.active) return menuView();
    const open = e.openSession;
    const lines = [];
    if (header) lines.push(header, '');
    lines.push(`<b>${esc(e.name)}</b> · ${rateLabel(e)}`);
    lines.push(open ? `🟢 Đang làm từ ${fmtClock(open.startAt)} (${fmtHM(open.ms)} · ${fmtVnd(open.money)})` : '⚪ Đang nghỉ');
    if (e.sessions.length) lines.push(`Hôm nay: ${fmtHM(e.ms)} · <b>${fmtVnd(e.money)}</b> (${e.sessions.length} lượt)`);
    return {
      text: lines.join('\n'),
      reply_markup: { inline_keyboard: [[open ? btn('🔴 Ra ca', `o:${id}`) : btn('🟢 Vào ca', `i:${id}`)], [btn('💰 Đổi giá', `g:${id}`), btn('🗑 Xoá', `d:${id}`)], [btn('⬅️ Danh sách', 'm')]] },
    };
  }

  // ---------- Đổi giá nhân viên ----------
  async function priceListView(header = '') {
    const emps = await store.employees();
    const lines = [];
    if (header) lines.push(header, '');
    lines.push('<b>Đổi đơn giá</b>');
    lines.push(emps.length ? 'Chọn người cần đổi giá.' : 'Chưa có nhân viên nào.');
    const people = emps.map((e) => btn(`${short(e.name, 16)} · ${fmtVnd(e.effectiveRate)}`, `g:${e.id}`));
    return { text: lines.join('\n'), reply_markup: { inline_keyboard: [...chunk(people, 2), [btn('⬅️ Danh sách', 'm')]] } };
  }

  async function askEmpRateView(id) {
    const e = await store.employee(id);
    if (!e || !e.active) return priceListView('Không tìm thấy nhân viên này.');
    const def = await store.defaultRate();
    const lines = [
      `<b>${esc(e.name)}</b> đang ở giá ${rateLabel(e)}.`,
      'Gửi giá mới mỗi giờ, ví dụ <code>230000</code> hoặc <code>230k</code>.',
    ];
    const kb = [];
    if (!e.usesDefault && def > 0) kb.push([btn(`Dùng giá mặc định (${fmtVnd(def)})`, `gd:${id}`)]);
    kb.push([btn('Huỷ', 'x')]);
    return { text: lines.join('\n'), reply_markup: { inline_keyboard: kb } };
  }

  // Đổi giá cho các ca sau; nếu đang trong ca thì hỏi có áp luôn cho ca đang chạy không.
  async function setEmpRate(id, rate) {
    const e = await store.updateEmployee(id, { rate });
    const open = await store.openSession(id);
    const lines = [`✅ Đã đổi giá <b>${esc(e.name)}</b>: ${rateLabel(e)}.`, 'Áp dụng từ lần Vào ca sau.'];
    const kb = [];
    if (open && open.rate !== e.effectiveRate) {
      lines.push('', `${esc(e.name)} đang trong ca với giá ${fmtVnd(open.rate)}/giờ.`);
      kb.push([btn(`Áp giá ${fmtVnd(e.effectiveRate)} cho ca đang chạy`, `gs:${open.id}:${e.effectiveRate}`)]);
    }
    kb.push([btn('👤 Xem thẻ', `e:${id}`), btn('⬅️ Danh sách', 'm')]);
    return { text: lines.join('\n'), reply_markup: { inline_keyboard: kb } };
  }

  // ---------- Xoá nhân viên ----------
  async function deleteListView(header = '') {
    const emps = await store.employees({ includeInactive: true });
    const lines = [];
    if (header) lines.push(header, '');
    lines.push('<b>Xoá nhân viên</b>');
    lines.push(emps.length ? 'Chọn người cần xoá. Bot sẽ hỏi lại trước khi xoá.' : 'Chưa có nhân viên nào.');
    const people = emps.map((e) => btn(`🗑 ${short(e.name)}${e.active ? '' : ' (đã ngừng)'}`, `d:${e.id}`));
    return { text: lines.join('\n'), reply_markup: { inline_keyboard: [...chunk(people, 2), [btn('⬅️ Danh sách', 'm')]] } };
  }

  async function deleteConfirmView(id) {
    const e = await store.employee(id);
    if (!e) return deleteListView('Không tìm thấy nhân viên này, có thể đã bị xoá.');
    const n = await store.sessionCount(id);
    const lines = [
      `Xoá <b>${esc(e.name)}</b>${n ? ` và <b>${n} lượt chấm công</b> đã ghi` : ''}?`,
      '',
      'Không khôi phục lại được, báo cáo cũ cũng mất phần của người này.',
    ];
    if (await store.openSession(id)) lines.push(`${esc(e.name)} đang trong ca, ca này cũng bị xoá và không tính tiền.`);
    if (e.active) lines.push('Nếu chỉ muốn ẩn khỏi danh sách, dùng nút Ngừng theo dõi trên web.');
    return {
      text: lines.join('\n'),
      reply_markup: { inline_keyboard: [[btn('🗑 Xoá hẳn', `dy:${id}`)], [btn('Huỷ', 'dl')]] },
    };
  }

  async function clockResultView(r) {
    const e = r.employee;
    const s = r.session;
    const lines = [];
    if (r.action === 'in') {
      lines.push(`🟢 <b>${esc(e.name)}</b> vào ca lúc ${fmtClock(s.startAt)}`, `Đơn giá: ${fmtVnd(s.rate)}/giờ`);
    } else {
      const hours = (s.ms / 3600000).toLocaleString('vi-VN', { maximumFractionDigits: 2 });
      lines.push(`🔴 <b>${esc(e.name)}</b> ra ca`, `${fmtClock(s.startAt)} → ${fmtClock(s.endAt)} · ${fmtHM(s.ms)}`, `${hours} giờ × ${fmtVnd(s.rate)} = <b>${fmtVnd(s.money)}</b>`);
      const row = (await store.day(dayKey(Date.now()))).employees.find((x) => x.id === e.id);
      if (row && row.sessions.length > 1) lines.push(`Cả ngày: ${fmtHM(row.ms)} · <b>${fmtVnd(row.money)}</b>`);
    }
    return {
      text: lines.join('\n'),
      reply_markup: { inline_keyboard: [[btn('↩️ Hoàn tác', `u:${s.id}:${r.action === 'in' ? 'i' : 'o'}`), btn('⬅️ Danh sách', 'm')]] },
    };
  }

  async function summaryView(selected = []) {
    const d = await store.day(dayKey(Date.now()));
    const rows = d.employees.filter((e) => e.sessions.length || e.openSession);
    const sel = new Set(selected.filter((id) => rows.some((e) => e.id === id)));
    const lines = [`<b>${APP_NAME}</b>`, `Tổng kết hôm nay ${todayLabel()}`, ''];
    if (!rows.length) lines.push('Hôm nay chưa ai vào ca.');
    for (const e of rows) {
      const mark = sel.size ? (sel.has(e.id) ? '☑️ ' : '▫️ ') : '';
      const live = e.sessions.some((s) => s.open) ? ' (đang làm)' : '';
      lines.push(`${mark}${esc(e.name)}: ${fmtHM(e.ms)} · ${fmtVnd(e.money)}${live}`);
    }
    const picked = sel.size ? rows.filter((e) => sel.has(e.id)) : rows;
    if (rows.length) {
      const ms = picked.reduce((a, e) => a + e.ms, 0);
      const money = picked.reduce((a, e) => a + e.money, 0);
      lines.push('', `<b>${sel.size ? `Tổng ${picked.length} người đã chọn` : 'Tổng tất cả'}: ${fmtHM(ms)} · ${fmtVnd(money)}</b>`, 'Bấm tên bên dưới để chọn từng người.');
    }
    const toggles = rows.map((e) => btn(`${sel.has(e.id) ? '☑️' : '⬜'} ${short(e.name, 18)}`, `t:${e.id}`));
    const bottom = [btn('🔄 Làm mới', 's'), btn('⬅️ Danh sách', 'm')];
    if (sel.size) bottom.unshift(btn('Bỏ chọn', 'tc'));
    return { text: lines.join('\n'), reply_markup: { inline_keyboard: [...chunk(toggles, 2), bottom] } };
  }

  async function askRateView(names) {
    const def = await store.defaultRate();
    const who = names.length === 1 ? `<b>${esc(names[0])}</b>` : `<b>${names.length} người</b> (${esc(names.join(', '))})`;
    const kb = [];
    if (def > 0) kb.push([btn(`Dùng giá mặc định (${fmtVnd(def)})`, 'ar')]);
    kb.push([btn('Huỷ', 'x')]);
    return { text: `Đơn giá mỗi giờ cho ${who}?\nGửi số tiền, ví dụ <code>35000</code> hoặc <code>35k</code>.`, reply_markup: { inline_keyboard: kb } };
  }

  const askNameView = () => ({
    text: 'Gửi tên nhân viên mới.\nMuốn thêm nhiều người, gửi mỗi tên một dòng.',
    reply_markup: { inline_keyboard: [[btn('Huỷ', 'x')]] },
  });

  async function createEmployees(chatId, names, rate) {
    await store.delState(flowKey(chatId));
    const created = [];
    for (const n of names) created.push(await store.addEmployee(n, rate));
    const lines = created.map((e) => `• ${esc(e.name)} · ${rateLabel(e)}`);
    await sendView(chatId, { text: `Đã thêm ${created.length} nhân viên:\n${lines.join('\n')}` });
    await sendView(chatId, await menuView());
  }

  // ---------- Tin nhắn ----------
  async function onMessage(msg) {
    const chatId = msg.chat.id;
    const text = (msg.text || '').trim();
    if (!text) return;
    const [cmd, ...rest] = text.split(/\s+/);
    const command = cmd.startsWith('/') ? cmd.split('@')[0].toLowerCase() : null;

    if (command) await store.delState(flowKey(chatId));
    if (command === '/start' || command === '/menu') return sendView(chatId, await menuView());
    if (command === '/tong') return sendView(chatId, await summaryView());
    if (command === '/them') {
      await store.setState(flowKey(chatId), { step: 'name' });
      return sendView(chatId, askNameView());
    }
    if (command === '/xoa') return sendView(chatId, await deleteListView());
    if (command === '/gia') return sendView(chatId, await priceListView());
    if (command === '/giamacdinh') {
      if (!rest.length) {
        return sendView(chatId, { text: `Giá mặc định hiện tại: <b>${fmtVnd(await store.defaultRate())}/giờ</b>\nĐổi giá: <code>/giamacdinh 35000</code>` });
      }
      const rate = parseRate(rest.join(''));
      if (!Number.isFinite(rate)) return sendView(chatId, { text: 'Số tiền không hợp lệ. Ví dụ: <code>/giamacdinh 35000</code>' });
      await store.setDefaultRate(rate);
      return sendView(chatId, { text: `Đã đặt giá mặc định: <b>${fmtVnd(rate)}/giờ</b>.\nÁp dụng cho các ca vào từ bây giờ; ca đang chạy giữ giá cũ.` });
    }
    if (command === '/id') return sendView(chatId, { text: `ID Telegram của bạn: <code>${msg.from.id}</code>` });
    if (command) return sendView(chatId, await menuView());

    const flow = await store.getState(flowKey(chatId));
    if (flow?.step === 'name') {
      const names = text.split(/\n+/).map((s) => s.trim()).filter(Boolean).slice(0, 50);
      await store.setState(flowKey(chatId), { step: 'rate', names });
      return sendView(chatId, await askRateView(names));
    }
    if (flow?.step === 'emprate') {
      const rate = parseRate(text);
      if (!Number.isFinite(rate)) return sendView(chatId, { text: 'Số tiền không hợp lệ. Gửi lại, ví dụ <code>230000</code> hoặc <code>230k</code>.' });
      await store.delState(flowKey(chatId));
      return sendView(chatId, await setEmpRate(flow.id, rate));
    }
    if (flow?.step === 'rate') {
      const rate = parseRate(text);
      if (!Number.isFinite(rate)) return sendView(chatId, { text: 'Số tiền không hợp lệ. Gửi lại, ví dụ <code>35000</code> hoặc <code>35k</code>.' });
      return createEmployees(chatId, flow.names, rate);
    }
    return sendView(chatId, await menuView());
  }

  // ---------- Bấm nút ----------
  async function onCallback(q) {
    const msg = q.message;
    const [kind, a, b] = (q.data || '').split(':');
    let toast = '';
    try {
      if (kind === 'm') await editView(msg, await menuView());
      else if (kind === 'e') await editView(msg, await cardView(Number(a)));
      else if (kind === 'i' || kind === 'o') {
        const r = await store.clock(Number(a), kind === 'i' ? 'in' : 'out');
        if (r.already) {
          toast = kind === 'i' ? `${r.employee.name} đang trong ca rồi` : `${r.employee.name} đã ra ca rồi`;
          await editView(msg, await cardView(Number(a)));
        } else {
          await editView(msg, await clockResultView(r));
        }
      } else if (kind === 'u') {
        const r = await store.undo(Number(a), b === 'i' ? 'in' : 'out');
        await editView(msg, await cardView(r.employee.id, r.undone === 'in' ? '↩️ Đã huỷ lượt vào ca.' : '↩️ Đã huỷ lượt ra ca, ca đang chạy tiếp.'));
      } else if (kind === 's') {
        await editView(msg, await summaryView((await store.getState(selKey(msg))) ?? []));
      } else if (kind === 't') {
        const sel = new Set((await store.getState(selKey(msg))) ?? []);
        sel.has(Number(a)) ? sel.delete(Number(a)) : sel.add(Number(a));
        await store.setState(selKey(msg), [...sel]);
        await editView(msg, await summaryView([...sel]));
      } else if (kind === 'tc') {
        await store.delState(selKey(msg));
        await editView(msg, await summaryView());
      } else if (kind === 'a') {
        await store.setState(flowKey(msg.chat.id), { step: 'name' });
        await editView(msg, askNameView());
      } else if (kind === 'ar') {
        const flow = await store.getState(flowKey(msg.chat.id));
        if (flow?.step !== 'rate') toast = 'Phiên thêm nhân viên đã hết, bấm lại "Thêm nhân viên"';
        else {
          await editView(msg, { text: 'Dùng giá mặc định.' });
          await createEmployees(msg.chat.id, flow.names, null);
        }
      } else if (kind === 'g') {
        await store.setState(flowKey(msg.chat.id), { step: 'emprate', id: Number(a) });
        await editView(msg, await askEmpRateView(Number(a)));
      } else if (kind === 'gd') {
        await store.delState(flowKey(msg.chat.id));
        await editView(msg, await setEmpRate(Number(a), null));
      } else if (kind === 'gs') {
        const s = await store.session(Number(a));
        if (!s || !s.open) toast = 'Ca này đã kết thúc. Sửa giá trên web nếu cần.';
        else {
          await store.updateSession(s.id, { startAt: s.startAt, endAt: null, rate: Number(b) });
          await editView(msg, await cardView(s.employeeId, `✅ Ca đang chạy đã tính theo giá ${fmtVnd(Number(b))}/giờ.`));
        }
      } else if (kind === 'dl') {
        await editView(msg, await deleteListView());
      } else if (kind === 'd') {
        await editView(msg, await deleteConfirmView(Number(a)));
      } else if (kind === 'dy') {
        const r = await store.deleteEmployee(Number(a));
        await editView(msg, await deleteListView(`✅ Đã xoá ${esc(r.name)}${r.sessions ? ` và ${r.sessions} lượt chấm công` : ''}.`));
      } else if (kind === 'x') {
        await store.delState(flowKey(msg.chat.id));
        await editView(msg, await menuView());
      }
    } catch (err) {
      if (err instanceof UserError) toast = err.message;
      else throw err;
    } finally {
      await call('answerCallbackQuery', { callback_query_id: q.id, text: toast || undefined }).catch(() => {});
    }
  }

  async function handleUpdate(update) {
    const from = update.message?.from || update.callback_query?.from;
    if (!from) return;
    if (!allowed.has(String(from.id)) && !(await store.botUsers()).some((u) => u.id === String(from.id))) {
      if (update.callback_query) return call('answerCallbackQuery', { callback_query_id: update.callback_query.id, text: 'Bạn chưa có quyền dùng bot này' });
      return sendView(update.message.chat.id, {
        text: `Bạn chưa có quyền dùng bot này.\nID Telegram của bạn: <code>${from.id}</code>\nGửi ID này cho quản lý để được thêm vào danh sách.`,
      });
    }
    if (update.callback_query) return onCallback(update.callback_query);
    if (update.message) return onMessage(update.message);
  }

  async function setupWebhook(url) {
    await call('setWebhook', {
      url,
      secret_token: webhookSecret(token),
      allowed_updates: ['message', 'callback_query'],
      drop_pending_updates: true,
    });
    await call('setMyCommands', { commands: COMMANDS });
    await applyProfile();
  }

  // Telegram giới hạn số lần đổi tên, nên chỉ đổi khi khác và bỏ qua nếu bị từ chối.
  async function applyProfile() {
    const steps = [
      ['getMyName', 'setMyName', 'name'],
      ['getMyShortDescription', 'setMyShortDescription', 'short_description'],
      ['getMyDescription', 'setMyDescription', 'description'],
    ];
    for (const [get, set, field] of steps) {
      try {
        const cur = await call(get);
        if (cur?.[field] !== PROFILE[field]) await call(set, { [field]: PROFILE[field] });
      } catch (err) {
        console.warn(`Bot Telegram: chưa đổi được ${field}.`, err.message);
      }
    }
  }

  return { call, handleUpdate, setupWebhook, applyProfile, allowedIds: [...allowed], allowedCount: allowed.size };
}

// Chỉ dùng khi chạy trên máy mà không có địa chỉ https (TELEGRAM_POLLING=1).
// Lưu ý: chế độ này tắt webhook, nên đừng bật cùng lúc với bản trên Vercel.
export async function startPolling(bot) {
  let offset = 0;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  try {
    const me = await bot.call('getMe');
    await bot.call('deleteWebhook');
    await bot.call('setMyCommands', { commands: COMMANDS });
    await bot.applyProfile();
    console.log(`Bot Telegram: đang chạy trên máy (@${me.username}).`);
    if (!bot.allowedCount) console.warn('Bot Telegram: TELEGRAM_ALLOWED_IDS đang trống, bot chỉ trả lời ID cho người nhắn.');
  } catch (err) {
    console.error('Bot Telegram: không kết nối được.', err.message);
    if (err.code === 401 || err.code === 404) return console.error('Kiểm tra lại TELEGRAM_BOT_TOKEN.');
  }
  for (;;) {
    try {
      const updates = await bot.call('getUpdates', { offset, timeout: 30, allowed_updates: ['message', 'callback_query'] });
      for (const u of updates) {
        offset = u.update_id + 1;
        await bot.handleUpdate(u).catch((err) => console.error('Bot Telegram:', err.message));
      }
    } catch (err) {
      console.error('Bot Telegram: lỗi khi nhận tin, thử lại sau 5 giây.', err.message);
      if (err.code === 401) return;
      await sleep(5000);
    }
  }
}
