import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export class ConfigError extends Error {}

// Trên Vercel: dùng Turso (TURSO_DATABASE_URL + TURSO_AUTH_TOKEN).
// Trên máy: không đặt TURSO_DATABASE_URL thì dùng file data/cham-cong.db.
export async function openClient() {
  const url = process.env.TURSO_DATABASE_URL;
  if (url) {
    const { createClient } = await import('@libsql/client/web');
    return createClient({ url, authToken: process.env.TURSO_AUTH_TOKEN });
  }
  if (process.env.VERCEL) {
    throw new ConfigError('Chưa cấu hình TURSO_DATABASE_URL trên Vercel.');
  }
  const file = path.resolve(ROOT, process.env.DB_FILE || 'data/cham-cong.db');
  mkdirSync(path.dirname(file), { recursive: true });
  const { createClient } = await import('@libsql/client');
  return createClient({ url: `file:${file}` });
}
