import { isBeanId } from '../../lib/product-availability.js';
import { ensureProductEdits } from '../../lib/product-edits.js';
import { catalogResponse } from '../../lib/product-catalog.js';
import { publicCatalogHeaders, catalogPreflight, posCatalogBindings } from '../../lib/catalog-consumers.js';

export async function onRequestGet({ env, request }) {
  const headers = publicCatalogHeaders(request);
  try {
    await ensureProductEdits(env.DB);
    const imageId = new URL(request.url).searchParams.get('image');
    if (imageId !== null) {
      const row = isBeanId(imageId) && await env.DB.prepare('SELECT image FROM product_edits WHERE id=?').bind(imageId).first();
      if (!row?.image) return new Response(null, { status: 404, headers });
      return new Response(Uint8Array.from(atob(row.image), char => char.charCodeAt(0)), {
        headers: { ...headers, 'content-type': 'image/webp', 'x-content-type-options': 'nosniff' },
      });
    }
    const catalog=await catalogResponse(env.DB);
    return Response.json({...catalog,pos_bindings:posCatalogBindings()}, { headers });
  } catch {
    return Response.json({ error: '無法讀取上架狀態' }, { status: 503, headers });
  }
}

export function onRequestOptions({request}) { return catalogPreflight(request); }
