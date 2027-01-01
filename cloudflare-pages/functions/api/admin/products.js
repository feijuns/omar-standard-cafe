import {readCatalog} from '../../../lib/product-catalog.js';
import { isAdmin } from './orders.js';
import { ensureAvailability, isBeanId } from '../../../lib/product-availability.js';
import { validateProductEdit } from '../../../lib/product-edits.js';

const categories = ['日曬 & 蜜處理','水洗 & 濕剝法','獨家配方'];
const key = s => s.normalize('NFKC').replace(/\s/g,'').toLowerCase();
export const onRequestPost = ctx => save(ctx,true);
export const onRequestPatch = ctx => save(ctx,false);
async function save({ request, env },create) {
  const origin = request.headers.get('origin');
  if (origin && origin !== new URL(request.url).origin) return Response.json({ error: '請從本站操作' }, { status: 403 });
  if (!await isAdmin(request, env)) return Response.json({ error: '請先從管理員入口登入' }, { status: 401 });
  const input = await request.json().catch(() => null);
  if (!input || (!create && !isBeanId(input.id))) return Response.json({ error: '商品編號無效' }, { status: 400 });
  let details;
  try {
    details = validateProductEdit(input);
  } catch (error) {
    return Response.json({ error: error.message }, { status: 400 });
  }
  try {
    const catalog = await readCatalog(env.DB);
    const id=create?'bean-new-'+crypto.randomUUID().replaceAll('-',''):input.id;
    const prev=catalog.items.find(x=>x.id===id);
    if(!create && !prev) return Response.json({error:'找不到商品'},{status:404});
    if(prev?.hubKey)details.hubKey=prev.hubKey;
    if(prev?.review && prev.hubKey)details.review=prev.review;
    details.categoryZh=input.categoryZh??prev?.categoryZh;
    if(!categories.includes(details.categoryZh)) return Response.json({error:'請選擇分類'},{status:400});
    if(catalog.items.some(x=>x.id!==id && key(x.name)===key(details.name))) return Response.json({error:'品名已存在，請直接編輯原豆款'},{status:409});
    if(create){
      if(!input.image || !details.tastingNotes || !details.infoZh) return Response.json({error:'請補齊商品圖、風味及產地資料'},{status:400});
      const result=await env.DB.prepare("INSERT INTO product_edits(id,details,image) SELECT ?,?,? WHERE NOT EXISTS (SELECT 1 FROM product_edits WHERE lower(trim(json_extract(details,'$.name')))=lower(?))").bind(id,JSON.stringify(details),input.image,details.name).run();
      if(!result.meta.changes) return Response.json({error:'品名已存在'},{status:409});
      return Response.json({ok:true,id},{status:201});
    }
    await env.DB.prepare('INSERT INTO product_edits (id,details,image) VALUES (?,?,?) ON CONFLICT(id) DO UPDATE SET details=excluded.details, image=COALESCE(excluded.image,product_edits.image)')
      .bind(input.id, JSON.stringify(details), input.image ?? null).run();
    return Response.json({ ok: true });
  } catch {
    return Response.json({ error: '儲存失敗，請稍後重試' }, { status: 503 });
  }
}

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
    if(input.id.startsWith('bean-new-') && !await env.DB.prepare('SELECT id FROM product_edits WHERE id=?').bind(input.id).first()) return Response.json({error:'找不到商品'},{status:404});
    await env.DB.prepare('INSERT INTO product_availability (product_id,listed) VALUES (?,?) ON CONFLICT(product_id) DO UPDATE SET listed=excluded.listed')
      .bind(input.id, Number(input.listed)).run();
    return Response.json({ id: input.id, listed: input.listed });
  } catch {
    return Response.json({ error: '儲存失敗，請稍後重試' }, { status: 503 });
  }
}
