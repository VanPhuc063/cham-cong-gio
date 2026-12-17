// Ngày được tính theo múi giờ của máy chủ (TZ, mặc định Asia/Ho_Chi_Minh).
// Một phiên làm việc thuộc về ngày mà nó bắt đầu.

export const pad = (n) => String(n).padStart(2, '0');

export function dayKey(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function dayStart(key) {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(y, m - 1, d).getTime();
}

export function addDays(key, n) {
  const [y, m, d] = key.split('-').map(Number);
  return dayKey(new Date(y, m - 1, d + n).getTime());
}

export function isDayKey(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  return dayKey(dayStart(s)) === s;
}

// Tiền của một phiên, làm tròn đến đồng. Tổng = cộng các phiên đã làm tròn,
// nên số trên màn hình, trong bot và trong file Excel luôn khớp nhau.
export function moneyOf(ms, rate) {
  return Math.round((ms / 3600000) * rate);
}

export function fmtHM(ms) {
  const m = Math.floor(ms / 60000);
  return `${Math.floor(m / 60)}h${pad(m % 60)}`;
}

export function fmtClock(ms) {
  const d = new Date(ms);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function fmtDate(ms) {
  const d = new Date(ms);
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()}`;
}

export function fmtVnd(n) {
  return `${Math.round(n).toLocaleString('vi-VN')}đ`;
}
