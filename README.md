# Tính tiền theo giờ

Web và bot Telegram để bấm **Vào ca / Ra ca** cho nhân viên và tự tính tiền theo đơn giá mỗi giờ.
Hai bên dùng chung một dữ liệu: bấm trên bot thì web cập nhật theo, và ngược lại.

- Chạy trên **Vercel** (miễn phí), dữ liệu lưu ở **Turso** (miễn phí).
- Vẫn chạy được trên máy để thử: `npm install && npm start`, mở http://localhost:3030.

---

## Đưa lên mạng (Vercel + Turso)

Làm một lần, khoảng 15 phút.

### Bước 1: Tạo cơ sở dữ liệu Turso

1. Vào https://app.turso.tech, đăng ký (có thể dùng tài khoản GitHub).
2. **Create Database**, đặt tên ví dụ `cham-cong`, chọn vùng gần Việt Nam nhất (Singapore / `aws-ap-southeast-1`).
3. Mở database vừa tạo:
   - Chép **URL** (dạng `libsql://cham-cong-xxx.turso.io`) → đây là `TURSO_DATABASE_URL`.
   - Bấm **Create Token** (quyền Read & Write, không hết hạn) → chép token → đây là `TURSO_AUTH_TOKEN`.

App tự tạo bảng ở lần chạy đầu, không cần làm gì thêm.

### Bước 2: Tạo bot Telegram (nếu muốn dùng bot)

1. Trên Telegram, nhắn **@BotFather**, gõ `/newbot`, đặt tên. Chép token → đây là `TELEGRAM_BOT_TOKEN`.
2. `TELEGRAM_ALLOWED_IDS` là ID Telegram của những người được dùng bot, cách nhau bằng dấu phẩy. Sau này có thể cấp thêm người ngay trên trang **Nhân viên và giá**, mục **Người được dùng bot**, không cần sửa biến này.
   Chưa biết ID: cứ để trống lúc đầu, sau khi kết nối bot (bước 4) nhắn bất kỳ gì cho bot, bot trả lời ID của bạn.

### Bước 3: Đưa code lên Vercel

1. Tạo một repo **riêng tư** trên GitHub và đẩy thư mục này lên.
2. Vào https://vercel.com → **Add New… → Project** → chọn repo vừa tạo.
3. **Framework Preset**: để `Other`. Không cần sửa Build Command.
4. Mở **Environment Variables**, thêm:

   | Tên | Giá trị |
   | --- | --- |
   | `APP_PASSWORD` | Mật khẩu vào web (bắt buộc) |
   | `TURSO_DATABASE_URL` | URL ở bước 1 |
   | `TURSO_AUTH_TOKEN` | Token ở bước 1 |
   | `TELEGRAM_BOT_TOKEN` | Token ở bước 2 |
   | `TELEGRAM_ALLOWED_IDS` | ID Telegram, ví dụ `123456789,987654321` |

5. Bấm **Deploy**. Xong sẽ có địa chỉ dạng `https://ten-du-an.vercel.app`.

### Bước 4: Kết nối bot

1. Mở địa chỉ Vercel, đăng nhập bằng `APP_PASSWORD`.
2. Vào **Nhân viên và giá** → khung **Bot Telegram** → bấm **Kết nối bot**.
3. Nhắn `/menu` cho bot.

Đổi biến môi trường trên Vercel (ví dụ thêm ID người dùng bot) thì phải vào **Deployments → … → Redeploy** để có hiệu lực.

---

## Dùng hằng ngày

**Trên web**
1. **Nhân viên và giá**: đặt giá mặc định mỗi giờ. Tích "Áp dụng cho tất cả" để mọi người dùng chung giá này.
2. **Thêm nhân viên**: chọn giá mặc định hoặc giá riêng. Nút **Thêm và nhập tiếp** để thêm nhiều người liền nhau.
3. **Hôm nay**: bấm **Vào ca** / **Ra ca**. Tích chọn từng người để xem tổng riêng, để trống là tổng tất cả.
4. **Báo cáo**: chọn khoảng ngày, tích chọn người, **Xuất Excel**.

**Link chấm công cho nhân viên**

Ở trang **Nhân viên và giá**, mục **Link chấm công**, bấm **Sao chép** rồi gửi link cho người phụ trách chấm công. Mở link là bấm được **Vào ca / Ra ca** ngay, không cần mật khẩu. Người đó không thấy giá, tiền, báo cáo và không thêm, sửa, xoá được gì. Nếu link bị lộ hoặc người đó nghỉ, bấm **Đổi link mới**: link cũ hết tác dụng ngay.

Muốn mỗi người tự chấm công cho mình: ở ô **Link cho**, chọn tên (ví dụ Phương) rồi sao chép link. Link đó chỉ hiện và chỉ bấm được Vào/Ra của Phương. Đổi link của một người không ảnh hưởng link chung hay link của người khác. Xoá nhân viên thì link riêng của người đó cũng hết tác dụng.

**Trên bot**

| Lệnh | Việc |
| --- | --- |
| `/menu` | Danh sách nhân viên. Bấm tên để Vào ca / Ra ca |
| `/tong` | Tổng kết hôm nay, bấm tên để tích chọn từng người |
| `/them` | Thêm nhân viên (gửi nhiều tên, mỗi tên một dòng) |
| `/gia` | Đổi đơn giá của một nhân viên |
| `/xoa` | Xoá nhân viên (bot hỏi lại trước khi xoá) |
| `/giamacdinh 35000` | Đổi giá mặc định |
| `/id` | Xem ID Telegram của mình |

Sau mỗi lần bấm Vào/Ra có nút **Hoàn tác** (trong 10 phút) nếu bấm nhầm.

## Cách tính

- Tiền mỗi lượt = số phút làm ÷ 60 × đơn giá, làm tròn đến đồng. Tổng là cộng các lượt.
- Một người vào/ra bao nhiêu lần trong ngày cũng được; mỗi lần là một lượt riêng.
- Đơn giá được chốt lúc **vào ca**. Đổi giá sau đó không làm thay đổi các ca đã/đang chạy.
- Ca qua đêm (ví dụ 22:00 → 02:00) được tính vào ngày bắt đầu. Ngày tính theo giờ Việt Nam.
- Quên bấm Ra ca: bấm vào tên nhân viên để mở danh sách lượt, bấm **Sửa** để nhập giờ ra.

---

## Chạy trên máy (để thử hoặc sửa code)

```bash
npm install
cp .env.example .env
npm start
```

- Không đặt `TURSO_DATABASE_URL` thì dữ liệu nằm trong file `data/cham-cong.db`.
  Đặt `TURSO_*` giống trên Vercel thì máy và Vercel dùng chung dữ liệu.
- Bot trên máy: đặt `TELEGRAM_POLLING=1`. Chế độ này **ngắt kết nối bot khỏi bản Vercel**;
  sau khi thử xong, vào web trên Vercel bấm **Kết nối lại** ở khung Bot Telegram.

## Cấu trúc

| Đường dẫn | Việc |
| --- | --- |
| `public/` | Giao diện web (HTML, CSS, JS thuần) |
| `api/index.js` | Hàm Vercel, nhận mọi đường dẫn `/api/*` (xem `vercel.json`) |
| `src/app.js` | Các API, đăng nhập, webhook Telegram, xuất Excel |
| `src/store.js` | Đọc/ghi dữ liệu, tính giờ và tiền |
| `src/bot.js` | Bot Telegram |
| `dev-server.js` | Máy chủ để chạy trên máy (Vercel không dùng file này) |
