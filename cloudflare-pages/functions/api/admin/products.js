import { isAdmin } from './orders.js';
import { ensureAvailability, isBeanId } from '../../../lib/product-availability.js';

export async function onRequestPut({ request, env }) {
  const origin = request.headers.get('origin');
  if (origin && origin !== new URL(request.url).origin) return Response.json({ error: '請從本站操作' }, { status: 403 });
  if (!await isAdmin(request, env)) return Response.json({ error: '請先從管理員入口登入' }, { status: 401 });
  const input = await request.json().catch(() => null);
  if (!isBeanId(input?.id) || typeof input.listed !== 'boolean') {
    return Response.json({ error: '商品或上架狀態無效' }, { status: 400 });
  }
  try {
    await ensureAvailability(env.DB);
    await env.DB.prepare('INSERT INTO product_availability (product_id,listed) VALUES (?,?) ON CONFLICT(product_id) DO UPDATE SET listed=excluded.listed')
      .bind(input.id, Number(input.listed)).run();
    return Response.json({ id: input.id, listed: input.listed });
  } catch {
    return Response.json({ error: '儲存失敗，請稍後重試' }, { status: 503 });
  }
}
