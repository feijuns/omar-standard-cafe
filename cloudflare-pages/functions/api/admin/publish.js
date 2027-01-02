import {writerAllowed} from '../../../lib/hub-writer.js';
import {readCatalog} from '../../../lib/product-catalog.js';
import {validateProductEdit} from '../../../lib/product-edits.js';
const key=s=>String(s||'').normalize('NFKC').toLowerCase().replace(/[・．·‧\s]/g,'');
const hash=async s=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(s))),x=>x.toString(16).padStart(2,'0')).join('');
const error=(error,status=400)=>Response.json({error},{status});
const conflict=()=>error('官網商品已有異動，請重新開啟核對。',409);

export async function onRequestPost({request,env}){
  if(!await writerAllowed(request,env,'catalog','f3ecb2f3052a16b14fe8cb54a1a533872982f234c726521407d63b63552a6a6e'))return error('商品發布連線尚未授權',403);
  if(Number(request.headers.get('content-length'))>450000)return error('圖片過大');
  const p=await request.json().catch(()=>null);
  if(!p||!['check','publish','order','unlist'].includes(p.mode)||p.mode!=='order'&&!/^[a-f0-9]{64}$/.test(p.link))return error('無效的商品資料');
  const db=env.DB;
  const catalog=await readCatalog(db);
  if(p.mode==='order'){
    if(!Array.isArray(p.rows)||!p.rows.length||p.rows.length>2000)return error('請確認排序');
    const ids=[];
    for(const row of p.rows){
      const matched=catalog.items.filter(x=>x.availability_managed&&(row.knownId===x.id||(row.link&&x.hubKey===row.link)||(!row.knownId&&!x.hubKey&&key(x.name)===key(row.name))));
      if(!matched.length)continue;
      if(matched.length!==1||ids.includes(matched[0].id))return error('商品對應重複，請核對排序',409);
      ids.push(matched[0].id);
    }
    if(!ids.length)return error('沒有對應商品');
    await db.prepare('INSERT OR REPLACE INTO catalog_order(id,ids) VALUES(1,?)').bind(JSON.stringify(ids)).run();
    return Response.json({count:ids.length});
  }
  const matches=catalog.items.filter(x=>x.id===p.knownId||x.hubKey===p.link||key(x.name)===key(p.name));
  const old=matches[0];
  if(matches.length>1 || (p.knownId && old?.id!==p.knownId) || (old && (!old.availability_managed || (old.hubKey && old.hubKey!==p.link))))return error('商品編號與品名衝突，請先核對豆單。',409);
  if(p.mode==='unlist'){
    if(!old||key(old.name)!==key(p.name))return error('請核對官網品名',409);
    await db.prepare('INSERT INTO product_availability(product_id,listed) VALUES(?,0) ON CONFLICT(product_id) DO UPDATE SET listed=0').bind(old.id).run();
    return Response.json({id:old.id,listed:false,name:old.name});
  }
  const id=old?.id||'bean-new-'+p.link.slice(0,32);
  const saved=await db.prepare('SELECT details,image FROM product_edits WHERE id=?').bind(id).first();
  const revision=await hash(JSON.stringify([id,old?.listed,saved?.details,saved?.image]));
  // When previewing a published product, keep its storefront category. An explicit
  // choice in the publish dialog still takes priority on submission.
  const category=p.mode==='check' && old?.categoryZh ? old.categoryZh : p.categoryZh||old?.categoryZh;
  if(p.mode==='check')return Response.json({id,revision,category,existing:old?{name:old.name,listed:old.listed,half:old.price_227g,drip:old.price_drip,image:old.image}:null});
  if(p.revision!==revision)return conflict();
  if(!['日曬 & 蜜處理','水洗 & 濕剝法','獨家配方'].includes(category))return error('請選擇商品分類');
  if(!old&&!p.image)return error('新豆請上傳商品圖');
  let details;
  try{details=validateProductEdit(p)}catch(e){return error(e.message)}
  if(!details.tastingNotes || !details.infoZh)return error('缺少風味或產地資料');
  details.categoryZh=category;
  details.hubKey=p.link;
  if(p.review?.overall)details.review=p.review;
  else if(old?.review)details.review=old.review;
  const values=JSON.stringify(details);
  const image=p.image||saved?.image||null;
  // Both statements run in one D1 transaction. A stale edit cannot re-list a different snapshot.
  const results=await db.batch([
    db.prepare(`INSERT INTO product_edits(id,details,image)
      SELECT ?,?,? WHERE (SELECT details FROM product_edits WHERE id=?) IS ?
      AND (SELECT image FROM product_edits WHERE id=?) IS ?
      AND (SELECT listed FROM product_availability WHERE product_id=?) IS ?
      AND NOT EXISTS(SELECT 1 FROM product_edits WHERE id<>? AND lower(trim(json_extract(details,'$.name')))=lower(?))
      ON CONFLICT(id) DO UPDATE SET details=excluded.details,image=excluded.image`)
    .bind(id,values,image,id,saved?.details??null,id,saved?.image??null,id,catalog.states.get(id)??null,id,details.name),
    db.prepare(`INSERT INTO product_availability(product_id,listed) SELECT ?,1 WHERE changes()=1
      ON CONFLICT(product_id) DO UPDATE SET listed=1`).bind(id)
  ]);
  if(!results[0].meta.changes||!results[1].meta.changes)return conflict();
  return Response.json({id,name:details.name,listed:true,created:!old});
}
