import {json} from '../../../lib/members.js';
import {bindingAdmin} from '../../../lib/member-bindings.js';
import {ensureProgress,normalizeProgress,applyProgress,sendShipmentNotifications} from '../../../lib/order-progress.js';

export async function onRequestPost({request,env}){
  if(!await bindingAdmin(request,env))return json({error:'未授權的訂單進度連線。'},401);
  try{
    const raw=await request.text();if(raw.length>300000)return json({error:'同步資料過大。'},413);
    let input,rows;try{input=JSON.parse(raw);
      if(Array.isArray(input.readOrderIds)){
        if(input.readOrderIds.length>1000 || input.readOrderIds.some(id=>typeof id!=='string'||id.length>120))return json({error:'訂單編號格式錯誤'},400);
        await ensureProgress(env.DB);
        const rows=await env.DB.prepare(`SELECT p.external_order_id AS externalOrderId,p.amount_paid AS amountPaid,p.paid_at AS paidAt,
          p.is_shipped AS isShipped,p.shipped_at AS shippedAt FROM member_order_progress p JOIN web_progress_owner a ON a.order_id=p.external_order_id
          WHERE p.source='online' AND p.external_order_id IN (SELECT value FROM json_each(?))`).bind(JSON.stringify(input.readOrderIds)).all();
        return json({ok:true,confirmedProgress:rows.results});
      }
      if(!Array.isArray(input.orders)||input.orders.length>100)throw Error();rows=input.orders.map(normalizeProgress);}catch{return json({error:'訂單進度格式不正確。'},400);}
    await ensureProgress(env.DB);if(rows.length)await applyProgress(env.DB,rows);
    const notifications=await sendShipmentNotifications(env.DB,env,5);
    const pending=await env.DB.prepare("SELECT COUNT(*) n FROM member_shipment_notifications WHERE state='pending'").first();
    return json({ok:true,accepted:rows.length,pendingNotifications:Number(pending?.n)||0,notifications});
  }catch{return json({error:'會員訂單同步失敗，請保留佇列後重試。'},503);}
}

export async function onRequestGet({request,env}){
  if(!await bindingAdmin(request,env))return json({error:'未授權的訂單進度連線。'},401);
  try{
    await ensureProgress(env.DB);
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
