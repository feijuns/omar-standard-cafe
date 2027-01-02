// Isolated migration reader. The existing admin routes and their credentials stay independent.
import '../../../assets/coffee-catalog.js';
import { initiallyHidden } from '../../../lib/product-availability.js';
import { buildCatalog } from '../../../lib/catalog-core.mjs';
const json=(obj,status=200)=>Response.json(obj,{status,headers:{'cache-control':'private, no-store','x-robots-tag':'noindex'}});
const text=value=>value==null?'':String(value);
const clean=(v,n=160)=>text(v).trim().slice(0,n);
const key=s=>String(s||'').normalize('NFKC').toLowerCase().replace(/[・．·‧\s]/g,'');
const hash=async s=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(s))),x=>x.toString(16).padStart(2,'0')).join('');

const error=(error,status=400)=>json({error},status);
const permissions={
 orders:['x-admin-token','6a3368809fb5b8706b83ba6f8c4fcf7c7687737b3322b97a732154c89747d589'],
 members:['x-member-admin-token','108d2ee77922b9d0bd39c231e9a6221855c01d81e449e05adbc6ec6874e282dc'],
 progress:['x-member-admin-token','108d2ee77922b9d0bd39c231e9a6221855c01d81e449e05adbc6ec6874e282dc'],
 catalog:['x-catalog-publish','e5746facdaacc417e1de28c142dd6e25463a85b4b22fcea4b0c1c44f946d64b7']
};
export async function onRequest({request,env}){
 const scope=new URL(request.url).searchParams.get('scope')||'members';
 if(!Object.hasOwn(permissions,scope))return error('Forbidden',403);
 const [header,expected]=permissions[scope],value=request.headers.get(header)||'';
 if(value.length!==64 || await hash(value)!==expected)return error('Forbidden',403);
 try{
  if(request.method==='GET'){
   if(scope==='orders')return await orders(env);
   if(scope==='members')return await members({request,env});
   if(scope==='progress')return await progress({request,env});
  }
  if(request.method==='POST' && ['progress','catalog'].includes(scope)){
   const raw=await request.text();if(raw.length>300000)return error('Payload too large',413);
   const input=JSON.parse(raw);
   if(scope==='catalog' && input?.mode==='check' && /^[a-f0-9]{64}$/.test(input.link))return await product(env.DB,input);
   if(scope==='progress' && Array.isArray(input?.readOrderIds) && Object.keys(input).length===1){
        if(input.readOrderIds.length>1000 || input.readOrderIds.some(id=>typeof id!=='string'||id.length>120))return json({error:'訂單編號格式錯誤'},400);
        
        const rows=await env.DB.prepare(`SELECT p.external_order_id AS externalOrderId,p.amount_paid AS amountPaid,p.paid_at AS paidAt,
          p.is_shipped AS isShipped,p.shipped_at AS shippedAt FROM member_order_progress p JOIN web_progress_owner a ON a.order_id=p.external_order_id
          WHERE p.source='online' AND p.external_order_id IN (SELECT value FROM json_each(?))`).bind(JSON.stringify(input.readOrderIds)).all();
        return json({ok:true,confirmedProgress:rows.results});
   }
  }
  return error('Read only',405);
 }catch{return error('Source unavailable',503)}
}
async function orders(env){
      const schema=await env.DB.prepare("SELECT count(*) AS n FROM sqlite_master WHERE type='table' AND name IN ('member_order_progress','web_progress_owner')").first();
      const hasProgress=schema.n===2;
      const result = await env.DB.prepare(`
        SELECT
          ${hasProgress ? "p.amount_paid,p.paid_at,p.is_shipped,p.shipped_at,a.edit_key," : ""}
          orders.id,
          orders.created_at,
          orders.customer_name,
          orders.customer_phone,
          orders.customer_email,
          orders.recipient_name,
          orders.recipient_phone,
          orders.shipping_method,
          orders.delivery_detail,
          orders.payment_method,
          orders.note,
          orders.subtotal,
          orders.shipping_fee,
          orders.total,
          order_items.product_name,
          order_items.variant,
          order_items.quantity,
          order_items.unit_price,
          order_items.line_total
        FROM orders
        ${hasProgress ? "LEFT JOIN member_order_progress p ON p.source='online' AND p.external_order_id=orders.id LEFT JOIN web_progress_owner a ON a.order_id=orders.id" : ""}
        JOIN order_items ON order_items.order_id = orders.id
        ORDER BY orders.created_at DESC, order_items.id ASC
        LIMIT 5001
      `).all();

      const rows = (result.results || []).map(row => ({
        "訂單編號": text(row.id),
        "訂單時間": text(row.created_at),
        "訂購人姓名": text(row.customer_name),
        "訂購人電話": text(row.customer_phone),
        "訂購人 Email": text(row.customer_email),
        "收件人姓名": text(row.recipient_name || row.customer_name),
        "收件人電話": text(row.recipient_phone || row.customer_phone),
        "商品名稱": text(row.product_name),
        "規格": text(row.variant),
        "數量": text(row.quantity),
        "單價": text(row.unit_price),
        "金額": text(row.line_total),
        "售出金額": text(row.line_total),
        "配送方式": text(row.shipping_method),
        "配送資料": text(row.delivery_detail),
        "付款方式": text(row.payment_method),
        "備註": text(row.note),
        "商品小計": text(row.subtotal),
        "運費": text(row.shipping_fee),
        "訂單總計": text(row.total),
        "發票號碼": "",
        "發票金額": "",
        "實收金額": text(row.amount_paid),
        "官網管理進度": row.edit_key ? "是" : "否",
        "出貨日期": text(row.shipped_at),
        "收款日期": text(row.paid_at),
        "是否已出貨": row.is_shipped ? "是" : "否",
      }));

      if(rows.length>5000)return error("Batch limit reached",413);return json({ ok: true, rows });

}
async function members({request,env}){
  try {
    
    const url=new URL(request.url);
    if(url.searchParams.get('action')==='customer-bindings'){
      const result=await env.DB.prepare(`SELECT b.customer_id,('OSC-'||printf('%06d',p.number)) AS member_code
        FROM member_customer_bindings b JOIN member_profiles p ON p.member_id=b.member_id`).all();
      return json({ok:true,customerBindings:result.results||[]});
    }
    if(url.searchParams.get('action')==='ownership'){
      const result=await env.DB.prepare(`SELECT mo.order_id,b.customer_id FROM member_orders mo JOIN member_customer_bindings b ON b.member_id=mo.member_id`).all();
      return json({ok:true,orderCustomers:result.results||[]});
    }
    const q=clean(url.searchParams.get('q'),100),customerId=clean(url.searchParams.get('customerId'),80);
    const result=await env.DB.prepare(`SELECT m.id,m.display_name,m.created_at,m.updated_at,p.name AS profile_name,p.phone AS profile_phone,('OSC-' || printf('%06d',p.number)) AS member_code,b.customer_id,b.customer_name,b.customer_code,b.revision,b.linked_at,
      (SELECT o.customer_name FROM orders o JOIN member_orders mo ON mo.order_id=o.id WHERE mo.member_id=m.id ORDER BY o.created_at DESC LIMIT 1) AS recent_customer_name,
      (SELECT o.customer_phone FROM orders o JOIN member_orders mo ON mo.order_id=o.id WHERE mo.member_id=m.id ORDER BY o.created_at DESC LIMIT 1) AS recent_customer_phone,
      (SELECT COUNT(*) FROM member_history_orders h WHERE h.customer_id=b.customer_id) AS history_count
      FROM members m JOIN member_profiles p ON p.member_id=m.id LEFT JOIN member_customer_bindings b ON b.member_id=m.id
      WHERE ?='' OR m.display_name LIKE ? OR m.id LIKE ? OR ('OSC-' || printf('%06d',p.number)) LIKE ? OR b.customer_id=?
      ORDER BY (b.customer_id=?) DESC,m.updated_at DESC LIMIT 200`).bind(q,`%${q}%`,`%${q}%`,`%${q}%`,customerId,customerId).all();
    // Include a selected customer's binding even if it is outside the latest 200 members.
    const current=customerId?await env.DB.prepare('SELECT * FROM member_customer_bindings WHERE customer_id=?').bind(customerId).first():null;
    const history=customerId?await env.DB.prepare('SELECT order_id FROM member_history_orders WHERE customer_id=?').bind(customerId).all():{results:[]};
    return json({ok:true,members:result.results||[],binding:current,sharedOrderIds:(history.results||[]).map(row=>row.order_id)});
  }catch{return json({error:'會員資料讀取失敗，請稍後重試。'},503);}
}


async function progress({request,env}){

  try{
    
    const results=await env.DB.prepare('SELECT hub_order_id,state,error,updated_at FROM member_shipment_notifications ORDER BY updated_at DESC LIMIT 500').all();
    const count=await env.DB.prepare('SELECT COUNT(*) n FROM member_order_progress').first();
    const pending=await env.DB.prepare("SELECT COUNT(*) n FROM member_shipment_notifications WHERE state='pending'").first();
    let lineApiStatus;
    if(new URL(request.url).searchParams.get('checkLine')==='1'&&env.LINE_CHANNEL_ACCESS_TOKEN){
      try{const response=await fetch('https://api.line.me/v2/bot/info',{redirect:'manual',headers:{authorization:'Bearer '+env.LINE_CHANNEL_ACCESS_TOKEN},...(typeof AbortSignal.timeout==='function'?{signal:AbortSignal.timeout(10000)}:{})});lineApiStatus=response.status;await response.text();}
      catch{lineApiStatus=0;}
    }
    return json({ok:true,syncedOrders:Number(count?.n)||0,lineConfigured:Boolean(env.LINE_CHANNEL_ACCESS_TOKEN),...(lineApiStatus===undefined?{}:{lineApiStatus}),pendingNotifications:Number(pending?.n)||0,notifications:results.results||[]});
  }catch{return json({error:'會員同步狀態暫時無法讀取。'},503);}
}

async function product(db,p){
  // One SQLite statement gives a coherent state/edit snapshot.
  const {results}=await db.prepare(`SELECT 'availability' AS kind,product_id AS id,listed,NULL AS details,0 AS has_image,0 AS seq FROM product_availability
    UNION ALL SELECT 'edit' AS kind,id,NULL AS listed,details,image IS NOT NULL AS has_image,rowid AS seq FROM product_edits ORDER BY kind,id`).all();
  const availability=results.filter(r=>r.kind==='availability').map(r=>({product_id:r.id,listed:r.listed}));
  const edits=results.filter(r=>r.kind==='edit').map(r=>({id:r.id,details:r.details,has_image:r.has_image,seq:r.seq}));
  const seed = [...globalThis.OmarCatalogProducts];
  for (const edit of edits.filter(e=>e.id.startsWith('bean-new-')).sort((a,b)=>a.seq-b.seq)) {
    seed.push({id:edit.id,order:seed.length+1,image:'./assets/logo-main-transparent.png'});
  }
  const catalog=buildCatalog(seed,availability,edits,initiallyHidden);

  const matches=catalog.items.filter(x=>x.id===p.knownId||x.hubKey===p.link||key(x.name)===key(p.name));
  const old=matches[0];
  if(matches.length>1 || (p.knownId && old?.id!==p.knownId) || (old && (!old.availability_managed || (old.hubKey && old.hubKey!==p.link))))return error('商品編號與品名衝突，請先核對豆單。',409);

  const id=old?.id||'bean-new-'+p.link.slice(0,32);
  const saved=await db.prepare('SELECT details,image FROM product_edits WHERE id=?').bind(id).first();
  const revision=await hash(JSON.stringify([id,old?.listed,saved?.details,saved?.image]));
  const category=p.categoryZh||old?.categoryZh;

  return json({id,revision,category,existing:old?{name:old.name,listed:old.listed,half:old.price_227g,drip:old.price_drip,image:old.image}:null});
}
