// Candidate Cloudflare Pages adapter. Reads the existing authoritative tables.
import '../assets/coffee-catalog.js';
import {ensureAvailability, initiallyHidden} from './product-availability.js';
import {ensureProductEdits} from './product-edits.js';
import {buildCatalog,publicCatalog} from './catalog-core.mjs';
export async function readCatalog(db){
  await ensureAvailability(db);await ensureProductEdits(db);
  // One SQLite statement gives a coherent state/edit snapshot.
  const {results}=await db.prepare(`SELECT 'availability' AS kind,product_id AS id,listed,NULL AS details,0 AS has_image FROM product_availability
    UNION ALL SELECT 'edit' AS kind,id,NULL AS listed,details,image IS NOT NULL AS has_image FROM product_edits ORDER BY kind,id`).all();
  const availability=results.filter(r=>r.kind==='availability').map(r=>({product_id:r.id,listed:r.listed}));
  const edits=results.filter(r=>r.kind==='edit').map(r=>({id:r.id,details:r.details,has_image:r.has_image}));
  return buildCatalog(globalThis.OmarCatalogProducts,availability,edits,initiallyHidden);
}
export async function catalogResponse(db){return publicCatalog(await readCatalog(db));}
