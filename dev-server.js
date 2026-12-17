// Chạy trên máy: phục vụ thư mục public/ và chuyển /api/* sang src/app.js (giống trên Vercel).
import http from 'node:http';
import { readFileSync, existsSync, createReadStream, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));

// Đọc .env (KEY=VALUE mỗi dòng)
const envFile = path.join(ROOT, '.env');
if (existsSync(envFile)) {
  for (const line of readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
  }
}

const { handleApi, getBot } = await import('./src/app.js');
const { startPolling } = await import('./src/bot.js');

const PORT = Number(process.env.PORT || 3030);
const HOST = process.env.HOST || '127.0.0.1';
const PUBLIC = path.join(ROOT, 'public');
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

function serveStatic(req, res, url) {
  const rel = decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname === '/cham' ? '/cham.html' : url.pathname);
  const file = path.resolve(PUBLIC, '.' + rel);
  if (!file.startsWith(PUBLIC + path.sep) || !existsSync(file) || !statSync(file).isFile()) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('Không tìm thấy');
  }
  res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
  createReadStream(file).pipe(res);
}

http
  .createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname.startsWith('/api/')) return handleApi(req, res);
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405);
      return res.end();
    }
    return serveStatic(req, res, url);
  })
  .listen(PORT, HOST, () => {
    console.log(`Web chấm công: http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}`);
    console.log(process.env.TURSO_DATABASE_URL ? 'Dữ liệu: Turso' : 'Dữ liệu: file data/cham-cong.db trên máy');
    if (HOST === '0.0.0.0' && !process.env.APP_PASSWORD) console.warn('Cảnh báo: web đang mở cho cả mạng mà chưa đặt APP_PASSWORD.');
  });

if (process.env.TELEGRAM_POLLING === '1') {
  const bot = await getBot();
  if (bot) startPolling(bot);
  else console.log('Bot Telegram: thiếu TELEGRAM_BOT_TOKEN.');
}
