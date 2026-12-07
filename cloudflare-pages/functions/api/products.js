import { hiddenBeans } from '../../lib/product-availability.js';

export async function onRequestGet({ env }) {
  try {
    return Response.json({ hidden: [...await hiddenBeans(env.DB)] }, { headers: { 'cache-control': 'no-store' } });
  } catch {
    return Response.json({ error: '無法讀取上架狀態' }, { status: 503 });
  }
}
