import { isBeanId } from '../../lib/product-availability.js';
import { ensureProductEdits } from '../../lib/product-edits.js';
import { catalogResponse } from '../../lib/product-catalog.js';

export async function onRequestGet({ env, request }) {
  try {
    await ensureProductEdits(env.DB);
    const headers = { 'cache-control': 'no-store' };
    const imageId = new URL(request.url).searchParams.get('image');
    if (imageId !== null) {
      const row = isBeanId(imageId) && await env.DB.prepare('SELECT image FROM product_edits WHERE id=?').bind(imageId).first();
      if (!row?.image) return new Response(null, { status: 404, headers });
      return new Response(Uint8Array.from(atob(row.image), char => char.charCodeAt(0)), {
        headers: { ...headers, 'content-type': row.image.startsWith('/9j/') ? 'image/jpeg' : 'image/webp', 'x-content-type-options': 'nosniff' },
      });
    }
    return Response.json(await catalogResponse(env.DB), { headers });
  } catch {
    return Response.json({ error: '無法讀取上架狀態' }, { status: 503 });
  }
}
