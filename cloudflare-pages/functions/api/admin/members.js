import { ensureMembers, json } from '../../../lib/members.js';
import { bindingAdmin, ensureBindings, publicHistoryOrder,appendPosReceipts } from '../../../lib/member-bindings.js';

const clean=(v,n=160)=>String(v??'').trim().slice(0,n);

export async function onRequestGet({request,env}) {
  if(!await bindingAdmin(request,env))return json({error:'未授權的會員管理連線。'},401);
  try {
    await ensureMembers(env.DB);await ensureBindings(env.DB);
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

export async function onRequestPost({request,env}) {
  if(!await bindingAdmin(request,env))return json({error:'未授權的會員管理連線。'},401);
  try {
    const body=await request.text();if(body.length>1000000)return json({error:'歷史訂單資料過大，請減少選取筆數。'},413);
    let input;try{input=JSON.parse(body);}catch{return json({error:'請提供正確的綁定資料。'},400);}
    if(input?.action==='append-pos'){
      const customerId=clean(input.customerId,80);if(!customerId)return json({error:'缺少已選取的顧客。'},400);
      await ensureMembers(env.DB);await ensureBindings(env.DB);
      try{return json(await appendPosReceipts(env.DB,customerId,input.orders));}catch(error){return json({error:error.message||'POS 會員歸戶失敗。'},400);}
    }
    const action=clean(input.action,20),memberId=clean(input.memberId,80),customerId=clean(input.customerId,80),actor=clean(input.actor,160),reason=clean(input.reason,500),expected=clean(input.expectedRevision,80);
    if(!['bind','refresh','unbind'].includes(action)||!memberId||!customerId||!actor||!reason||input.confirmed!==true)return json({error:'請核對會員、顧客與操作原因後確認。'},400);
    await ensureMembers(env.DB);await ensureBindings(env.DB);
    if(!await env.DB.prepare('SELECT id FROM members WHERE id=?').bind(memberId).first())return json({error:'找不到此 LINE 會員，請先請客人登入官網。'},404);
    const current=await env.DB.prepare('SELECT * FROM member_customer_bindings WHERE member_id=? OR customer_id=?').bind(memberId,customerId).all();
    const rows=current.results||[];
    if(action==='bind'?(rows.length>0||expected!==''):(!expected||rows.length!==1||rows[0].member_id!==memberId||rows[0].customer_id!==customerId||rows[0].revision!==expected))return json({error:'綁定狀態已變更或已有其他綁定，請重新整理後核對。'},409);
    const rawOrders=action==='unbind'?[]:input.orders;
    if(!Array.isArray(rawOrders)||rawOrders.length>200)return json({error:'每次最多選擇 200 筆歷史訂單。'},400);
    let orders;try{orders=rawOrders.map(publicHistoryOrder);}catch{return json({error:'歷史訂單格式不正確。'},400);}
    if(new Set(orders.map(order=>order.id)).size!==orders.length)return json({error:'歷史訂單不可重複。'},400);
    const externalIds=orders.filter(order=>order.source==='online'&&order.externalOrderId).map(order=>order.externalOrderId);
    if(externalIds.length){
      const conflicts=await env.DB.prepare(`SELECT order_id FROM member_orders WHERE member_id<>? AND order_id IN (SELECT value FROM json_each(?)) LIMIT 1`).bind(memberId,JSON.stringify(externalIds)).first();
      if(conflicts)return json({error:'選取的歷史訂單屬於其他 LINE 會員，請先核對顧客資料。'},409);
    }
    const revision=crypto.randomUUID(),timestamp=new Date().toISOString(),db=env.DB;
    const guard='EXISTS (SELECT 1 FROM member_customer_bindings WHERE member_id=? AND customer_id=? AND revision=?)';
    const first=action==='bind'
      ?db.prepare('INSERT INTO member_customer_bindings (member_id,customer_id,customer_code,customer_name,revision,linked_at,linked_by,reason) VALUES (?,?,?,?,?,?,?,?)').bind(memberId,customerId,clean(input.customerCode,80),clean(input.customerName,80),revision,timestamp,actor,reason)
      :db.prepare('UPDATE member_customer_bindings SET revision=?,linked_by=?,reason=? WHERE member_id=? AND customer_id=? AND revision=?').bind(revision,actor,reason,memberId,customerId,expected);
    const statements=[first,
      db.prepare(`DELETE FROM member_history_orders WHERE customer_id=? AND ${guard}`).bind(customerId,memberId,customerId,revision),
      db.prepare(`INSERT INTO member_history_orders (customer_id,order_id,external_order_id,source,payload)
        SELECT ?,json_extract(value,'$.id'),json_extract(value,'$.externalOrderId'),json_extract(value,'$.source'),value FROM json_each(?) WHERE ${guard}`).bind(customerId,JSON.stringify(orders),memberId,customerId,revision),
      db.prepare(`INSERT INTO member_binding_audit (id,member_id,customer_id,action,actor,reason,created_at,order_count) SELECT ?,?,?,?,?,?,?,? WHERE ${guard}`).bind(crypto.randomUUID(),memberId,customerId,action,actor,reason,timestamp,orders.length,memberId,customerId,revision),
    ];
    if(action==='unbind')statements.push(db.prepare('DELETE FROM member_customer_bindings WHERE member_id=? AND customer_id=? AND revision=?').bind(memberId,customerId,revision));
    let results;try{results=await db.batch(statements);}catch{return json({error:'綁定狀態已變更，請重新整理後重試。'},409);}
    if(results[0].meta?.changes===0)return json({error:'綁定狀態已變更，請重新整理後重試。'},409);
    return json({ok:true,memberId,customerId,revision:action==='unbind'?'':revision,historyCount:orders.length});
  }catch{return json({error:'會員綁定暫時無法完成，請重新整理確認狀態。'},503);}
}
