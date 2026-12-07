import { hiddenBeans, isBeanId } from '../../lib/product-availability.js';
import { ensureProductEdits } from '../../lib/product-edits.js';

export async function onRequestGet({ env, request }) {
  try {
    await ensureProductEdits(env.DB);
    const headers = { 'cache-control': 'no-store' };
    const imageId = new URL(request.url).searchParams.get('image');
    if (imageId !== null) {
      const row = isBeanId(imageId) && await env.DB.prepare('SELECT image FROM product_edits WHERE id=?').bind(imageId).first();
      if (!row?.image) return new Response(null, { status: 404, headers });
      return new Response(Uint8Array.from(atob(row.image), char => char.charCodeAt(0)), {
        headers: { ...headers, 'content-type': 'image/webp', 'x-content-type-options': 'nosniff' },
      });
    }
    const { results } = await env.DB.prepare('SELECT id, details, image IS NOT NULL AS has_image FROM product_edits').all();
    const edits = Object.fromEntries(results.map(row => [row.id, {
      ...JSON.parse(row.details), ...(row.has_image ? { image: '/api/products?image=' + row.id } : {}),
    }]));
    return Response.json({ hidden: [...await hiddenBeans(env.DB)], edits }, { headers });
  } catch {
    return Response.json({ error: '無法讀取上架狀態' }, { status: 503 });
  }
}
