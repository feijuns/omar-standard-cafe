import {ensureMembers} from './members.js';
import {ensureBindings} from './member-bindings.js';

export async function ensureProgress(db){
  await ensureMembers(db);await ensureBindings(db);
  await db.batch([
    db.prepare(`CREATE TABLE IF NOT EXISTS member_order_progress (hub_order_id TEXT PRIMARY KEY,source TEXT NOT NULL,external_order_id TEXT NOT NULL,
      revision INTEGER NOT NULL,total INTEGER NOT NULL,amount_paid INTEGER NOT NULL,paid_at TEXT NOT NULL,is_shipped INTEGER NOT NULL,shipped_at TEXT NOT NULL,
      shipping_method TEXT NOT NULL,is_deleted INTEGER NOT NULL,updated_at TEXT NOT NULL,synced_at TEXT NOT NULL)`),
    db.prepare("CREATE TABLE IF NOT EXISTS web_progress_owner (order_id TEXT PRIMARY KEY, edit_key TEXT NOT NULL)"),
    db.prepare('CREATE UNIQUE INDEX IF NOT EXISTS member_progress_source_idx ON member_order_progress(source,external_order_id) WHERE external_order_id<>\'\''),
    db.prepare(`CREATE TABLE IF NOT EXISTS member_shipment_notifications (hub_order_id TEXT NOT NULL,member_id TEXT NOT NULL,retry_key TEXT NOT NULL,
      state TEXT NOT NULL DEFAULT 'pending',attempts INTEGER NOT NULL DEFAULT 0,first_attempt_at INTEGER,error TEXT NOT NULL DEFAULT '',updated_at TEXT NOT NULL,
      PRIMARY KEY(hub_order_id,member_id))`),
  ]);
}

export function normalizeProgress(raw){
  const text=(value,max=80)=>typeof value==='string'?value.trim().slice(0,max):'';
  const number=value=>typeof value==='number'&&Number.isSafeInteger(value)&&value>=0;
  if(!raw||!text(raw.hubOrderId)||!['online','pos','import','manual'].includes(raw.source)||!number(raw.revision)||raw.revision<1||!number(raw.total)||!number(raw.amountPaid)||!Number.isFinite(Date.parse(raw.updatedAt)))throw Error('invalid progress');
  return {hubOrderId:text(raw.hubOrderId),source:raw.source,externalOrderId:text(raw.externalOrderId,120),revision:raw.revision,total:raw.total,amountPaid:raw.amountPaid,
    paidAt:text(raw.paidAt,40),isShipped:raw.isShipped===true,shippedAt:text(raw.shippedAt,40),shippingMethod:text(raw.shippingMethod),isDeleted:raw.isDeleted===true,
    updatedAt:raw.updatedAt,notifyShipment:raw.notifyShipment===true};
}

export async function applyProgress(db,rows){
  const now=new Date().toISOString(),statements=[];
  for(const row of rows){
    statements.push(db.prepare(`INSERT INTO member_order_progress (hub_order_id,source,external_order_id,revision,total,amount_paid,paid_at,is_shipped,shipped_at,shipping_method,is_deleted,updated_at,synced_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(hub_order_id) DO UPDATE SET source=excluded.source,external_order_id=excluded.external_order_id,
      revision=excluded.revision,total=excluded.total,amount_paid=CASE WHEN excluded.source='online' AND EXISTS(SELECT 1 FROM web_progress_owner WHERE order_id=excluded.external_order_id) THEN member_order_progress.amount_paid ELSE excluded.amount_paid END,paid_at=CASE WHEN excluded.source='online' AND EXISTS(SELECT 1 FROM web_progress_owner WHERE order_id=excluded.external_order_id) THEN member_order_progress.paid_at ELSE excluded.paid_at END,is_shipped=CASE WHEN excluded.source='online' AND EXISTS(SELECT 1 FROM web_progress_owner WHERE order_id=excluded.external_order_id) THEN member_order_progress.is_shipped ELSE excluded.is_shipped END,
      shipped_at=CASE WHEN excluded.source='online' AND EXISTS(SELECT 1 FROM web_progress_owner WHERE order_id=excluded.external_order_id) THEN member_order_progress.shipped_at ELSE excluded.shipped_at END,shipping_method=excluded.shipping_method,is_deleted=excluded.is_deleted,updated_at=excluded.updated_at,synced_at=excluded.synced_at
      WHERE excluded.revision>member_order_progress.revision`).bind(row.hubOrderId,row.source,row.externalOrderId,row.revision,row.total,row.amountPaid,row.paidAt,row.isShipped?1:0,row.shippedAt,row.shippingMethod,row.isDeleted?1:0,row.updatedAt,now));
    if(row.notifyShipment&&row.isShipped&&!row.isDeleted){
      // Identify recipients only through a native member order or an explicitly shared CRM receipt.
      statements.push(db.prepare(`INSERT OR IGNORE INTO member_shipment_notifications (hub_order_id,member_id,retry_key,state,updated_at)
        SELECT ?,recipient.member_id,?,'pending',? FROM (
          SELECT mo.member_id FROM member_orders mo JOIN orders o ON o.id=mo.order_id WHERE ?='online' AND mo.order_id=?
          UNION SELECT b.member_id FROM member_history_orders h JOIN member_customer_bindings b ON b.customer_id=h.customer_id
            WHERE h.order_id=? AND NOT EXISTS (SELECT 1 FROM member_orders mo WHERE ?='online' AND mo.order_id=?)
        ) recipient WHERE EXISTS (SELECT 1 FROM member_order_progress p WHERE p.hub_order_id=? AND p.revision=? AND p.is_shipped=1 AND p.is_deleted=0)`)
        .bind(row.hubOrderId,crypto.randomUUID(),now,row.source,row.externalOrderId,row.hubOrderId,row.source,row.externalOrderId,row.hubOrderId,row.revision));
    }
    statements.push(db.prepare(`UPDATE member_shipment_notifications SET state='cancelled',error='',updated_at=?
      WHERE hub_order_id=? AND state IN ('pending','failed','not_friend','unavailable') AND EXISTS
      (SELECT 1 FROM member_order_progress p WHERE p.hub_order_id=? AND (p.is_shipped=0 OR p.is_deleted=1))`).bind(now,row.hubOrderId,row.hubOrderId));
  }
  await db.batch(statements);
}

export async function progressForOrders(db,orders){
  if(!orders.length)return [];
  const hubIds=JSON.stringify(orders.filter(row=>row.historical).map(row=>row.id)),nativeIds=JSON.stringify(orders.filter(row=>!row.historical).map(row=>row.id));
  const result=await db.prepare(`SELECT * FROM member_order_progress WHERE hub_order_id IN (SELECT value FROM json_each(?))
    OR (source='online' AND external_order_id IN (SELECT value FROM json_each(?)))`).bind(hubIds,nativeIds).all();
  return orders.map(order=>{
    const row=(result.results||[]).find(row=>order.historical?row.hub_order_id===order.id:row.source==='online'&&row.external_order_id===order.id);
    if(!row)return {...order,progress:{synced:false,paymentStatus:'待店家確認',shippingStatus:'待處理'}};
    return {...order,progress:{synced:true,paymentStatus:row.is_deleted?'訂單已取消':row.total===0||row.amount_paid>=row.total?'已付款':row.amount_paid>0?'部分付款':'未付款',
      shippingStatus:row.is_deleted?'訂單已取消':row.is_shipped?'已出貨':'備貨中',amountPaid:row.amount_paid,amountDue:Math.max(0,row.total-row.amount_paid),
      total:row.total,paidAt:row.paid_at,shippedAt:row.shipped_at,updatedAt:row.updated_at,syncedAt:row.synced_at}};
  });
}

export async function sendShipmentNotifications(db,env,limit=5){
  const candidates=await db.prepare(`SELECT n.*,m.line_user_id,p.source,p.external_order_id,p.shipping_method,p.shipped_at FROM member_shipment_notifications n
    JOIN members m ON m.id=n.member_id JOIN member_order_progress p ON p.hub_order_id=n.hub_order_id
    WHERE n.state IN ('pending','failed','not_friend','unavailable') AND p.is_shipped=1 AND p.is_deleted=0
    ORDER BY (n.state='pending') DESC,n.updated_at LIMIT ?`).bind(limit).all();
  for(const item of candidates.results||[]){
    const now=Date.now(),timestamp=new Date(now).toISOString();
    const finish=async(state,error='')=>db.prepare("UPDATE member_shipment_notifications SET state=?,error=?,updated_at=? WHERE hub_order_id=? AND member_id=? AND (state<>'sent' OR ?='sent')").bind(state,error,timestamp,item.hub_order_id,item.member_id,state).run();
    // Re-check consent to shared history after unlinking/rebinding; never send by contact matching.
    const authorized=await db.prepare(`SELECT 1 AS ok WHERE EXISTS (SELECT 1 FROM member_orders mo JOIN orders o ON o.id=mo.order_id WHERE ?='online' AND mo.order_id=? AND mo.member_id=?)
      OR (NOT EXISTS (SELECT 1 FROM member_orders mo WHERE ?='online' AND mo.order_id=?) AND EXISTS
        (SELECT 1 FROM member_history_orders h JOIN member_customer_bindings b ON b.customer_id=h.customer_id WHERE h.order_id=? AND b.member_id=?))`)
      .bind(item.source,item.external_order_id,item.member_id,item.source,item.external_order_id,item.hub_order_id,item.member_id).first();
    if(!authorized){await finish('cancelled');continue;}
    if(!env.LINE_CHANNEL_ACCESS_TOKEN){await finish('unavailable','尚未設定 LINE 推播憑證');continue;}
    if(item.first_attempt_at&&now-item.first_attempt_at>23*60*60*1000){await finish('needs_review','已超過安全重試時限，請由店家確認是否已送出');continue;}
    await db.prepare(`UPDATE member_shipment_notifications SET attempts=attempts+1,updated_at=? WHERE hub_order_id=? AND member_id=?`).bind(timestamp,item.hub_order_id,item.member_id).run();
    try{
      const headers={authorization:'Bearer '+env.LINE_CHANNEL_ACCESS_TOKEN};
      const friend=await fetch('https://api.line.me/v2/bot/profile/'+encodeURIComponent(item.line_user_id),{headers,signal:AbortSignal.timeout(10000)});
      if(!friend.ok){await finish(friend.status===404?'not_friend':'failed',friend.status===404?'請客人加入官方 LINE，並確認 LINE Login 與官方帳號使用相同 Provider':`LINE 身分查核失敗 (${friend.status})`);continue;}
      await db.prepare('UPDATE member_shipment_notifications SET first_attempt_at=COALESCE(first_attempt_at,?) WHERE hub_order_id=? AND member_id=?').bind(now,item.hub_order_id,item.member_id).run();
      const orderId=item.source==='online'&&item.external_order_id?item.external_order_id:item.hub_order_id;
      const shippedDate=Number.isFinite(Date.parse(item.shipped_at))?new Intl.DateTimeFormat('zh-TW',{timeZone:'Asia/Taipei',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(item.shipped_at)):'';
      const text=`Omar Standard Cafe 出貨通知\n\n你的訂單 ${orderId} 已出貨。\n配送方式：${item.shipping_method||'請查看訂單'}\n${shippedDate?'出貨日期：'+shippedDate+'\n':''}\n查看訂單進度：https://omar-standard-cafe.pages.dev/account#orders\n如需協助，請回覆官方 LINE。`;
      const response=await fetch('https://api.line.me/v2/bot/message/push',{method:'POST',signal:AbortSignal.timeout(10000),headers:{...headers,'content-type':'application/json','x-line-retry-key':item.retry_key},body:JSON.stringify({to:item.line_user_id,messages:[{type:'text',text}]})});
      if(response.ok||(response.status===409&&response.headers.get('x-line-accepted-request-id')))await finish('sent');
      else await finish('failed',`LINE 推播未被接受 (${response.status})`);
    }catch{await finish('failed','LINE 連線逾時或失敗，請重試');}
  }
  const result=await db.prepare('SELECT hub_order_id,state,error,updated_at FROM member_shipment_notifications ORDER BY updated_at DESC LIMIT 500').all();
  return result.results||[];
}
