import { randomBytes } from 'node:crypto';
import { addDays, dayStart, moneyOf } from './time.js';

export class UserError extends Error {}

const UNDO_WINDOW_MS = 10 * 60 * 1000;
const MAX_RATE = 100_000_000;
const STATE_TTL_MS = 7 * 24 * 3600 * 1000;

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS employees (
     id INTEGER PRIMARY KEY,
     name TEXT NOT NULL,
     rate INTEGER,                       -- NULL = dùng giá mặc định
     active INTEGER NOT NULL DEFAULT 1,
     created_at INTEGER NOT NULL
   )`,
  `CREATE TABLE IF NOT EXISTS sessions (
     id INTEGER PRIMARY KEY,
     employee_id INTEGER NOT NULL REFERENCES employees(id),
     start_at INTEGER NOT NULL,
     end_at INTEGER,                     -- NULL = đang làm
     rate INTEGER NOT NULL               -- đơn giá chốt lúc vào ca
   )`,
  `CREATE INDEX IF NOT EXISTS sessions_emp_start ON sessions(employee_id, start_at)`,
  `CREATE INDEX IF NOT EXISTS sessions_start ON sessions(start_at)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS sessions_one_open ON sessions(employee_id) WHERE end_at IS NULL`,
  `CREATE TABLE IF NOT EXISTS bot_state (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL)`,
];

const isUniqueViolation = (err) => /UNIQUE constraint failed|SQLITE_CONSTRAINT/i.test(`${err?.code} ${err?.message}`);

export function parseRate(input) {
  // Nhận "35000", "35.000", "35,000", "35k", "35 k", "1.5tr".
  if (typeof input === 'number') return input;
  const s = String(input ?? '').trim().toLowerCase().replace(/\s+/g, '').replace(/đ|vnd$/g, '');
  const m = s.match(/^(\d+(?:[.,]\d+)*)(k|tr)?$/);
  if (!m) return NaN;
  const num = m[2]
    ? Number(m[1].replace(',', '.')) * (m[2] === 'k' ? 1000 : 1_000_000)
    : Number(m[1].replace(/[.,]/g, ''));
  return Math.round(num);
}

function checkRate(rate) {
  if (!Number.isInteger(rate) || rate < 0 || rate > MAX_RATE) {
    throw new UserError('Đơn giá phải là số tiền hợp lệ, ví dụ 35000');
  }
  return rate;
}

function checkName(name) {
  const n = String(name ?? '').trim().replace(/\s+/g, ' ');
  if (!n) throw new UserError('Nhập tên nhân viên');
  if (n.length > 80) throw new UserError('Tên dài quá 80 ký tự');
  return n;
}

const SQL = {
  defaultRate: { sql: 'SELECT value FROM settings WHERE key = ?', args: ['default_rate'] },
  allEmployees: { sql: 'SELECT * FROM employees ORDER BY active DESC, id', args: [] },
  openSessions: { sql: 'SELECT * FROM sessions WHERE end_at IS NULL', args: [] },
  sessionsBetween: (from, to) => ({
    sql: 'SELECT * FROM sessions WHERE start_at >= ? AND start_at < ? ORDER BY start_at',
    args: [from, to],
  }),
};

const num = (v) => (v == null ? v : Number(v));

export class Store {
  constructor(client) {
    this.c = client;
    this.ready = null;
  }

  init() {
    this.ready ??= this.c.batch(SCHEMA, 'write').catch((err) => {
      this.ready = null;
      throw err;
    });
    return this.ready;
  }

  async exec(sql, args = []) {
    await this.init();
    return this.c.execute({ sql, args });
  }

  async read(stmts) {
    await this.init();
    return this.c.batch(stmts, 'read');
  }

  async write(stmts) {
    await this.init();
    return this.c.batch(stmts, 'write');
  }

  // ---------- Chuyển dòng DB thành đối tượng ----------
  #def(rs) {
    return rs.rows[0] ? Number(rs.rows[0].value) : 0;
  }

  #emp(row, def) {
    const rate = num(row.rate);
    return {
      id: num(row.id),
      name: row.name,
      rate,
      usesDefault: rate == null,
      effectiveRate: rate ?? def,
      active: !!num(row.active),
    };
  }

  #sess(row, now = Date.now()) {
    const startAt = num(row.start_at);
    const endAt = num(row.end_at);
    const rate = num(row.rate);
    const ms = Math.max(0, (endAt ?? now) - startAt);
    return {
      id: num(row.id),
      employeeId: num(row.employee_id),
      startAt,
      endAt,
      open: endAt == null,
      rate,
      ms,
      money: moneyOf(ms, rate),
    };
  }

  // ---------- Cài đặt ----------
  async settings() {
    const [rs] = await this.read([SQL.defaultRate]);
    return { defaultRate: this.#def(rs) };
  }

  async defaultRate() {
    return (await this.settings()).defaultRate;
  }

  async setDefaultRate(rate, applyAll = false) {
    rate = checkRate(rate);
    const stmts = [
      {
        sql: 'INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
        args: ['default_rate', String(rate)],
      },
    ];
    if (applyAll) stmts.push('UPDATE employees SET rate = NULL');
    await this.write(stmts);
    return { defaultRate: rate };
  }

  // ---------- Nhân viên ----------
  async employees({ includeInactive = false } = {}) {
    const [d, e] = await this.read([SQL.defaultRate, SQL.allEmployees]);
    const def = this.#def(d);
    return e.rows.map((r) => this.#emp(r, def)).filter((x) => includeInactive || x.active);
  }

  async employee(id) {
    const [d, e] = await this.read([SQL.defaultRate, { sql: 'SELECT * FROM employees WHERE id = ?', args: [Number(id)] }]);
    return e.rows[0] ? this.#emp(e.rows[0], this.#def(d)) : null;
  }

  async addEmployee(name, rate = null) {
    name = checkName(name);
    if (rate !== null) rate = checkRate(rate);
    const r = await this.exec('INSERT INTO employees(name, rate, active, created_at) VALUES(?, ?, 1, ?)', [name, rate, Date.now()]);
    return this.employee(Number(r.lastInsertRowid));
  }

  async updateEmployee(id, patch) {
    const emp = await this.employee(id);
    if (!emp) throw new UserError('Không tìm thấy nhân viên');
    const stmts = [];
    if ('name' in patch) stmts.push({ sql: 'UPDATE employees SET name = ? WHERE id = ?', args: [checkName(patch.name), emp.id] });
    if ('rate' in patch) {
      const rate = patch.rate === null ? null : checkRate(patch.rate);
      stmts.push({ sql: 'UPDATE employees SET rate = ? WHERE id = ?', args: [rate, emp.id] });
    }
    if ('active' in patch) {
      if (!patch.active && (await this.openSession(emp.id))) {
        throw new UserError(`${emp.name} đang trong ca. Bấm Ra ca trước khi ngừng theo dõi.`);
      }
      stmts.push({ sql: 'UPDATE employees SET active = ? WHERE id = ?', args: [patch.active ? 1 : 0, emp.id] });
    }
    if (stmts.length) await this.write(stmts);
    return this.employee(emp.id);
  }

  // ---------- Link chấm công (chỉ Vào/Ra, không cần đăng nhập) ----------
  // Link chung (mọi nhân viên) lưu ở 'clock_token'; link riêng của một người ở 'clock_token:<id>'.
  static #clockKey(employeeId) {
    return employeeId ? `clock_token:${Number(employeeId)}` : 'clock_token';
  }

  async clockToken({ employeeId = null, create = true } = {}) {
    const [rs] = await this.read([{ sql: 'SELECT value FROM settings WHERE key = ?', args: [Store.#clockKey(employeeId)] }]);
    if (rs.rows.length) return String(rs.rows[0].value);
    return create ? this.rotateClockToken(employeeId) : '';
  }

  async rotateClockToken(employeeId = null) {
    if (employeeId && !(await this.employee(employeeId))) throw new UserError('Không tìm thấy nhân viên');
    const token = randomBytes(24).toString('base64url');
    await this.exec('INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', [
      Store.#clockKey(employeeId),
      token,
    ]);
    return token;
  }

  // Mã này mở được ai: { all: true } với link chung, { employeeId } với link riêng, null nếu không hợp lệ.
  async clockScope(key) {
    if (!/^[A-Za-z0-9_-]{20,64}$/.test(key)) return null;
    const [rs] = await this.read([
      { sql: "SELECT key FROM settings WHERE (key = 'clock_token' OR key LIKE 'clock_token:%') AND value = ?", args: [key] },
    ]);
    if (!rs.rows.length) return null;
    const k = String(rs.rows[0].key);
    if (k === 'clock_token') return { all: true };
    const emp = await this.employee(Number(k.slice('clock_token:'.length)));
    return emp ? { employeeId: emp.id } : null;
  }

  // ---------- Người được dùng bot (ngoài TELEGRAM_ALLOWED_IDS) ----------
  async botUsers() {
    const [rs] = await this.read([{ sql: 'SELECT value FROM settings WHERE key = ?', args: ['bot_users'] }]);
    try {
      return rs.rows.length ? JSON.parse(rs.rows[0].value) : [];
    } catch {
      return [];
    }
  }

  async #saveBotUsers(list) {
    await this.exec('INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', ['bot_users', JSON.stringify(list)]);
  }

  async addBotUser(id, name = '') {
    id = String(id ?? '').replace(/\s+/g, '');
    if (!/^\d{4,15}$/.test(id)) throw new UserError('ID Telegram là một dãy số, ví dụ 8932006565');
    name = String(name ?? '').trim().slice(0, 60);
    const list = (await this.botUsers()).filter((u) => u.id !== id);
    list.push({ id, name });
    await this.#saveBotUsers(list);
    return { id, name };
  }

  async removeBotUser(id) {
    const list = await this.botUsers();
    const next = list.filter((u) => u.id !== String(id));
    if (next.length === list.length) throw new UserError('Không tìm thấy ID này');
    await this.#saveBotUsers(next);
    return { ok: true };
  }

  async sessionCount(employeeId) {
    const [r] = await this.read([{ sql: 'SELECT COUNT(*) AS n FROM sessions WHERE employee_id = ?', args: [Number(employeeId)] }]);
    return Number(r.rows[0].n);
  }

  // Xoá hẳn nhân viên cùng mọi lượt chấm công của người đó.
  async deleteEmployee(id) {
    const emp = await this.employee(id);
    if (!emp) throw new UserError('Không tìm thấy nhân viên');
    const [s] = await this.write([
      { sql: 'DELETE FROM sessions WHERE employee_id = ?', args: [emp.id] },
      { sql: 'DELETE FROM employees WHERE id = ?', args: [emp.id] },
      { sql: 'DELETE FROM settings WHERE key = ?', args: [`clock_token:${emp.id}`] },
    ]);
    return { ok: true, name: emp.name, sessions: s.rowsAffected };
  }

  // ---------- Phiên làm việc ----------
  async session(id, now = Date.now()) {
    const r = await this.exec('SELECT * FROM sessions WHERE id = ?', [Number(id)]);
    return r.rows[0] ? this.#sess(r.rows[0], now) : null;
  }

  async openSession(employeeId, now = Date.now()) {
    const r = await this.exec('SELECT * FROM sessions WHERE employee_id = ? AND end_at IS NULL', [Number(employeeId)]);
    return r.rows[0] ? this.#sess(r.rows[0], now) : null;
  }

  // action: 'in' | 'out'. Bấm lặp lại (bấm 2 lần, 2 người cùng bấm) không tạo phiên rỗng.
  async clock(employeeId, action, now = Date.now()) {
    if (action !== 'in' && action !== 'out') throw new UserError('Thao tác không hợp lệ');
    const emp = await this.employee(employeeId);
    if (!emp || !emp.active) throw new UserError('Không tìm thấy nhân viên');
    const open = await this.openSession(emp.id, now);
    if (action === 'in') {
      if (open) return { action, already: true, employee: emp, session: open };
      try {
        const r = await this.exec('INSERT INTO sessions(employee_id, start_at, rate) VALUES(?, ?, ?)', [emp.id, now, emp.effectiveRate]);
        return { action, already: false, employee: emp, session: await this.session(Number(r.lastInsertRowid), now) };
      } catch (err) {
        if (isUniqueViolation(err)) return { action, already: true, employee: emp, session: await this.openSession(emp.id, now) };
        throw err;
      }
    }
    if (!open) return { action, already: true, employee: emp, session: null };
    const r = await this.exec('UPDATE sessions SET end_at = ? WHERE id = ? AND end_at IS NULL', [Math.max(now, open.startAt), open.id]);
    return { action, already: r.rowsAffected === 0, employee: emp, session: await this.session(open.id, now) };
  }

  // Hoàn tác thao tác vừa bấm (trong vòng 10 phút).
  async undo(sessionId, action, now = Date.now()) {
    const s = await this.session(sessionId, now);
    if (!s) throw new UserError('Lượt này không còn nữa');
    if (action === 'in') {
      if (!s.open || now - s.startAt > UNDO_WINDOW_MS) throw new UserError('Đã quá thời gian hoàn tác');
      await this.exec('DELETE FROM sessions WHERE id = ? AND end_at IS NULL', [s.id]);
      return { undone: 'in', employee: await this.employee(s.employeeId) };
    }
    if (action === 'out') {
      if (s.open || now - s.endAt > UNDO_WINDOW_MS) throw new UserError('Đã quá thời gian hoàn tác');
      try {
        await this.exec('UPDATE sessions SET end_at = NULL WHERE id = ?', [s.id]);
      } catch (err) {
        if (isUniqueViolation(err)) throw new UserError('Nhân viên đã vào ca mới, không hoàn tác được');
        throw err;
      }
      return { undone: 'out', employee: await this.employee(s.employeeId) };
    }
    throw new UserError('Thao tác không hợp lệ');
  }

  async updateSession(id, { startAt, endAt, rate }, now = Date.now()) {
    const s = await this.session(id, now);
    if (!s) throw new UserError('Không tìm thấy lượt chấm công');
    if (!Number.isFinite(startAt)) throw new UserError('Giờ vào không hợp lệ');
    if (startAt > now) throw new UserError('Giờ vào không được ở tương lai');
    if (endAt != null) {
      if (!Number.isFinite(endAt)) throw new UserError('Giờ ra không hợp lệ');
      if (endAt <= startAt) throw new UserError('Giờ ra phải sau giờ vào');
      if (endAt > now) throw new UserError('Giờ ra không được ở tương lai');
      if (endAt - startAt > 48 * 3600000) throw new UserError('Một lượt không dài quá 48 giờ');
    } else if (!s.open) {
      throw new UserError('Nhập giờ ra');
    }
    const newRate = rate == null ? s.rate : checkRate(rate);
    await this.exec('UPDATE sessions SET start_at = ?, end_at = ?, rate = ? WHERE id = ?', [startAt, endAt ?? null, newRate, s.id]);
    return this.session(s.id, now);
  }

  async deleteSession(id) {
    const r = await this.exec('DELETE FROM sessions WHERE id = ?', [Number(id)]);
    if (!r.rowsAffected) throw new UserError('Không tìm thấy lượt chấm công');
    return { ok: true };
  }

  // Trạng thái một ngày: danh sách nhân viên + các lượt bắt đầu trong ngày. 1 lần gọi DB.
  async day(key, now = Date.now()) {
    const [d, e, s, o] = await this.read([
      SQL.defaultRate,
      SQL.allEmployees,
      SQL.sessionsBetween(dayStart(key), dayStart(addDays(key, 1))),
      SQL.openSessions,
    ]);
    const def = this.#def(d);
    const emps = e.rows.map((r) => this.#emp(r, def));
    const sessions = s.rows.map((r) => this.#sess(r, now));
    const open = new Map(o.rows.map((r) => [num(r.employee_id), this.#sess(r, now)]));
    const byEmp = new Map();
    for (const x of sessions) {
      if (!byEmp.has(x.employeeId)) byEmp.set(x.employeeId, []);
      byEmp.get(x.employeeId).push(x);
    }
    // Người đã ngừng theo dõi nhưng có làm trong ngày vẫn hiện để tổng không bị thiếu.
    const rows = emps
      .filter((x) => x.active || byEmp.has(x.id))
      .map((x) => {
        const list = byEmp.get(x.id) ?? [];
        return {
          ...x,
          sessions: list,
          ms: list.reduce((a, y) => a + y.ms, 0),
          money: list.reduce((a, y) => a + y.money, 0),
          openSession: x.active ? open.get(x.id) ?? null : null,
        };
      });
    return {
      date: key,
      now,
      defaultRate: def,
      employees: rows,
      totals: {
        working: rows.filter((r) => r.openSession).length,
        ms: rows.reduce((a, r) => a + r.ms, 0),
        money: rows.reduce((a, r) => a + r.money, 0),
      },
    };
  }

  // Báo cáo từ ngày đến ngày (tính cả hai đầu). 1 lần gọi DB.
  async report(fromKey, toKey, now = Date.now()) {
    const [e, s] = await this.read([SQL.allEmployees, SQL.sessionsBetween(dayStart(fromKey), dayStart(addDays(toKey, 1)))]);
    const emps = new Map(e.rows.map((r) => [num(r.id), this.#emp(r, 0)]));
    const groups = new Map();
    for (const row of s.rows) {
      const x = this.#sess(row, now);
      if (!groups.has(x.employeeId)) {
        const emp = emps.get(x.employeeId);
        groups.set(x.employeeId, { id: x.employeeId, name: emp?.name ?? `#${x.employeeId}`, active: !!emp?.active, ms: 0, money: 0, count: 0, sessions: [] });
      }
      const g = groups.get(x.employeeId);
      g.ms += x.ms;
      g.money += x.money;
      g.count += 1;
      g.sessions.push(x);
    }
    const employees = [...groups.values()].sort((a, b) => a.name.localeCompare(b.name, 'vi'));
    return {
      from: fromKey,
      to: toKey,
      now,
      employees,
      totals: {
        ms: employees.reduce((a, g) => a + g.ms, 0),
        money: employees.reduce((a, g) => a + g.money, 0),
        count: s.rows.length,
      },
    };
  }

  // ---------- Trạng thái tạm của bot (đang thêm nhân viên, đang tích chọn) ----------
  async getState(key) {
    const r = await this.exec('SELECT value, updated_at FROM bot_state WHERE key = ?', [key]);
    const row = r.rows[0];
    if (!row || Date.now() - num(row.updated_at) > STATE_TTL_MS) return null;
    return JSON.parse(row.value);
  }

  async setState(key, value) {
    const now = Date.now();
    await this.write([
      {
        sql: 'INSERT INTO bot_state(key, value, updated_at) VALUES(?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at',
        args: [key, JSON.stringify(value), now],
      },
      { sql: 'DELETE FROM bot_state WHERE updated_at < ?', args: [now - STATE_TTL_MS] },
    ]);
  }

  async delState(key) {
    await this.exec('DELETE FROM bot_state WHERE key = ?', [key]);
  }
}
