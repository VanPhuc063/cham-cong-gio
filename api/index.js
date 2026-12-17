// Hàm Vercel duy nhất: mọi đường dẫn /api/* được vercel.json chuyển về đây.
import { handleApi } from '../src/app.js';

export default function handler(req, res) {
  return handleApi(req, res);
}
