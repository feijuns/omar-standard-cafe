import assert from 'node:assert/strict';
import test from 'node:test';
import {memberDatabase,memberRequest} from './helpers/member-database.mjs';
import {hash} from '../cloudflare-pages/lib/members.js';
import {ensureProgress,applyProgress,normalizeProgress,sendShipmentNotifications} from '../cloudflare-pages/lib/order-progress.js';
import {onRequestPost as sync,onRequestGet as diagnostics} from '../cloudflare-pages/functions/api/admin/order-progress.js';
import {onRequestGet as memberOrders} from '../cloudflare-pages/functions/api/member/orders.js';
import '../cloudflare-pages/assets/taiwan-address.js';
import {onRequestPost as checkout} from '../cloudflare-pages/functions/api/orders.js';
import {onRequestPatch as profileSave} from '../cloudflare-pages/functions/api/member/profile.js';
const row=(overrides={})=>normalizeProgress({hubOrderId:'WEB-OSC-test',source:'online',externalOrderId:'OSC-test',revision:1,total:560,amountPaid:0,paidAt:'',isShipped:false,shippedAt:'',shippingMethod:'中華郵政宅配',isDeleted:false,updatedAt:'2026-11-30T01:00:00Z',notifyShipment:false,...overrides});
const mockLine=(t,callback)=>t.mock.method(globalThis,'fetch',async(url,options)=>String(url).includes('/profile/')?Response.json({displayName:'會員'}):callback(url,options));

test('authorized LINE credential verification is read-only and returns no token or customer identifiers',async(t)=>{
  const db=await memberDatabase(),token='test-service-key';const mock=t.mock.method(globalThis,'fetch',async(url,options)=>{assert.equal(url,'https://api.line.me/v2/bot/info');assert.equal(options.method,undefined);assert.equal(options.redirect,'manual');return Response.json({displayName:'Fixture official account',userId:'private-bot-id'});});
  const result=await diagnostics({request:new Request('https://store.test/api/admin/order-progress?checkLine=1',{headers:{'x-member-admin-token':token}}),env:{DB:db,MEMBER_ADMIN_TOKEN_SHA256:await hash(token),LINE_CHANNEL_ACCESS_TOKEN:'private-token'}});
  const data=await result.json();assert.equal(data.lineApiStatus,200);assert.equal(mock.mock.callCount(),1);assert.ok(!JSON.stringify(data).includes('private-'));db.sqlite.close();
});

test('progress sync requires the existing server credential before touching personal data',async()=>{
  assert.equal((await sync({request:new Request('https://store.test/api/admin/order-progress',{method:'POST',body:'{}'}),env:{}})).status,401);
  const db=await memberDatabase(),token='test-token';
  const response=await sync({request:new Request('https://store.test/api/admin/order-progress',{method:'POST',headers:{'x-member-admin-token':token},body:JSON.stringify({orders:[{...row(),amountPaid:-1}]})}),env:{DB:db,MEMBER_ADMIN_TOKEN_SHA256:await hash(token)}});
  // Normalization rejects negative payment amounts before any write.
  assert.equal(response.status,400);db.sqlite.close();
});

test('member sees authoritative partial payment/shipping and cannot read another member progress',async()=>{
  const db=await memberDatabase();await ensureProgress(db);await applyProgress(db,[row({amountPaid:200,isShipped:true,shippedAt:'2026-11-30T02:00:00Z'})]);
  const response=await memberOrders({request:memberRequest(),env:{DB:db}}),orders=(await response.json()).orders;
  assert.equal(orders.length,1);assert.equal(orders[0].progress.paymentStatus,'部分付款');assert.equal(orders[0].progress.amountDue,360);assert.equal(orders[0].progress.shippingStatus,'已出貨');
  assert.deepEqual((await(await memberOrders({request:memberRequest('b'),env:{DB:db}})).json()).orders,[]);
  await applyProgress(db,[row({revision:2,amountPaid:560,isDeleted:true})]);
  assert.equal((await(await memberOrders({request:memberRequest(),env:{DB:db}})).json()).orders[0].progress.shippingStatus,'訂單已取消');db.sqlite.close();
});

test('initial backfill never sends shipment messages, and old revisions cannot revert current status',async(t)=>{
  const db=await memberDatabase();await ensureProgress(db);await applyProgress(db,[row({revision:3,isShipped:true,amountPaid:560})]);
  const mock=t.mock.method(globalThis,'fetch',()=>{throw Error('No initial push');});
  await sendShipmentNotifications(db,{LINE_CHANNEL_ACCESS_TOKEN:'test'});assert.equal(mock.mock.callCount(),0);
  await applyProgress(db,[row({revision:2,notifyShipment:true,isShipped:true}),row({revision:1})]);
  assert.equal(db.sqlite.prepare('SELECT amount_paid FROM member_order_progress').get().amount_paid,560);assert.equal(db.sqlite.prepare('SELECT COUNT(*) n FROM member_shipment_notifications').get().n,0);db.sqlite.close();
});

test('shipment retries use one persistent LINE retry key and never repeat an accepted push',async(t)=>{
  const db=await memberDatabase();await ensureProgress(db);await applyProgress(db,[row({revision:2,isShipped:true,shippedAt:'2026-11-30T16:30:00Z',notifyShipment:true})]);
  let attempts=0,key='';mockLine(t,(url,options)=>{attempts++;const retry=options.headers['x-line-retry-key'];if(key)assert.equal(retry,key);key=retry;const body=JSON.parse(options.body);assert.equal(body.to,'U'+'a'.repeat(32));assert.ok(body.messages[0].text.includes('OSC-test'));if(attempts===1)assert.ok(body.messages[0].text.includes('2026/12/01'));assert.ok(!body.messages[0].text.includes('0912345678'));return new Response('',{status:attempts===1?500:200});});
  await sendShipmentNotifications(db,{LINE_CHANNEL_ACCESS_TOKEN:'test'});assert.equal(db.sqlite.prepare('SELECT state FROM member_shipment_notifications').get().state,'failed');
  await applyProgress(db,[row({revision:3,isShipped:true,notifyShipment:true})]);await sendShipmentNotifications(db,{LINE_CHANNEL_ACCESS_TOKEN:'test'});await sendShipmentNotifications(db,{LINE_CHANNEL_ACCESS_TOKEN:'test'});
  assert.equal(attempts,2);assert.equal(db.sqlite.prepare('SELECT COUNT(*) n FROM member_shipment_notifications').get().n,1);assert.equal(db.sqlite.prepare('SELECT state FROM member_shipment_notifications').get().state,'sent');db.sqlite.close();
});

test('LINE duplicate acknowledgement is accepted and uncertain old attempts require review',async(t)=>{
  const db=await memberDatabase();await ensureProgress(db);await applyProgress(db,[row({isShipped:true,notifyShipment:true})]);
  mockLine(t,()=>new Response('',{status:409,headers:{'x-line-accepted-request-id':'previous'}}));await sendShipmentNotifications(db,{LINE_CHANNEL_ACCESS_TOKEN:'test'});
  assert.equal(db.sqlite.prepare('SELECT state FROM member_shipment_notifications').get().state,'sent');
  db.sqlite.prepare("UPDATE member_shipment_notifications SET state='failed',first_attempt_at=?").run(Date.now()-24*60*60*1000);await sendShipmentNotifications(db,{LINE_CHANNEL_ACCESS_TOKEN:'test'});
  assert.equal(db.sqlite.prepare('SELECT state FROM member_shipment_notifications').get().state,'needs_review');db.sqlite.close();
});

test('unshipping cancels a pending message and an unlinked member never receives historical notifications',async(t)=>{
  const db=await memberDatabase();await ensureProgress(db);await applyProgress(db,[row({isShipped:true,notifyShipment:true})]);await applyProgress(db,[row({revision:2,isShipped:false})]);
  const mock=t.mock.method(globalThis,'fetch',()=>{throw Error('must not send');});await sendShipmentNotifications(db,{LINE_CHANNEL_ACCESS_TOKEN:'test'});assert.equal(mock.mock.callCount(),0);assert.equal(db.sqlite.prepare('SELECT state FROM member_shipment_notifications').get().state,'cancelled');
  await applyProgress(db,[row({hubOrderId:'POS-old',source:'pos',externalOrderId:'old',revision:3,isShipped:true,notifyShipment:true})]);assert.equal(db.sqlite.prepare('SELECT COUNT(*) n FROM member_shipment_notifications').get().n,1);db.sqlite.close();
});

test('not-friend failures are actionable and may retry after joining the official account',async(t)=>{
  const db=await memberDatabase();await ensureProgress(db);await applyProgress(db,[row({isShipped:true,notifyShipment:true})]);
  let friend=false,pushes=0;t.mock.method(globalThis,'fetch',async url=>{if(String(url).includes('/profile/'))return new Response('',{status:friend?200:404});pushes++;return Response.json({});});
  await sendShipmentNotifications(db,{LINE_CHANNEL_ACCESS_TOKEN:'test'});const item=db.sqlite.prepare('SELECT * FROM member_shipment_notifications').get();assert.equal(item.state,'not_friend');assert.equal(item.first_attempt_at,null);assert.equal(pushes,0);
  friend=true;await sendShipmentNotifications(db,{LINE_CHANNEL_ACCESS_TOKEN:'test'});assert.equal(pushes,1);db.sqlite.close();
});

test('home delivery requires a matching county/city and district, with 台/臺 and postal codes supported',()=>{
  const error=globalThis.OmarAddress.addressError;
  for(const address of ['桃園市楊梅區測試路1號','326 桃園市 楊梅區測試路1號','台北市中正區重慶南路1號','臺東縣臺東市中山路1號','嘉義市東區中山路1號'])assert.equal(error('中華郵政宅配',address),'',address);
  for(const address of ['中山路1號','桃園市中山路1號','桃園市大安區中山路1號','新竹市竹北市中山路1號','桃園市楊梅區'])assert.ok(error('中華郵政宅配',address),address);
  assert.equal(error('7-11 店到店','測試門市123456'),'');assert.equal(error('全家店到店','測試門市'),'');
});

test('server rejects incomplete home addresses for checkout and saved member defaults',async()=>{
  const payload={customer:{name:'測試',phone:'0912345678'},recipient:{name:'測試',phone:'0912345678'},shippingMethod:'中華郵政宅配',deliveryDetail:'桃園市中山路1號',paymentMethod:'LINE PAY',items:[{name:'測試豆',variant:'227g',price:500,quantity:1}]};
  const response=await checkout({request:new Request('https://store.test/api/orders',{method:'POST',headers:{origin:'https://store.test'},body:JSON.stringify(payload)}),env:{}});assert.equal(response.status,400);assert.match((await response.json()).error,/鄉、鎮、市或區/);
  const db=await memberDatabase();const request=new Request('https://store.test/api/member/profile',{method:'PATCH',headers:{cookie:memberRequest().headers.get('cookie'),origin:'https://store.test'},body:JSON.stringify({name:'測試',phone:'0912345678',email:'',recipientName:'',recipientPhone:'',shippingMethod:'中華郵政宅配',deliveryDetail:'中山路1號'})});
  assert.equal((await profileSave({request,env:{DB:db}})).status,400);assert.equal(db.sqlite.prepare("SELECT deliveryDetail FROM member_profiles WHERE member_id='a'").get().deliveryDetail,'');db.sqlite.close();
});

test('shared historical progress and shipment notifications follow verified binding, and unlink cancels delivery',async(t)=>{
  const db=await memberDatabase();await ensureProgress(db);
  db.sqlite.prepare('INSERT INTO member_customer_bindings VALUES (?,?,?,?,?,?,?,?)').run('b','customer-b','C001','測試','revision','2026-11-30','owner','verified');
  const receipt={id:'POS-old',createdAt:'2026-11-01',source:'pos',externalOrderId:'old',recipientName:'測試',shippingMethod:'宅配',paymentMethod:'轉帳',subtotal:500,shippingFee:0,total:500,note:'',items:[{name:'豆',variant:'227g',quantity:1,unitPrice:500,lineTotal:500}],historical:true};
  db.sqlite.prepare('INSERT INTO member_history_orders VALUES (?,?,?,?,?)').run('customer-b','POS-old','old','pos',JSON.stringify(receipt));
  await applyProgress(db,[row({hubOrderId:'POS-old',source:'pos',externalOrderId:'old',total:500,amountPaid:500,isShipped:true,notifyShipment:true})]);
  const history=(await(await memberOrders({request:memberRequest('b'),env:{DB:db}})).json()).orders;assert.equal(history[0].progress.paymentStatus,'已付款');assert.equal(db.sqlite.prepare('SELECT member_id FROM member_shipment_notifications').get().member_id,'b');
  db.sqlite.prepare("DELETE FROM member_customer_bindings WHERE member_id='b'").run();const mock=t.mock.method(globalThis,'fetch',()=>{throw Error('No push after unlink');});await sendShipmentNotifications(db,{LINE_CHANNEL_ACCESS_TOKEN:'test'});assert.equal(mock.mock.callCount(),0);assert.equal(db.sqlite.prepare('SELECT state FROM member_shipment_notifications').get().state,'cancelled');db.sqlite.close();
});

test('官網設定收款與出貨後立即反映在會員頁，拒絕舊表單並保護人工確認的金額',async()=>{
  const {onRequestPut:put}=await import('../cloudflare-pages/functions/api/admin/orders.js');
  const db=await memberDatabase();
  const env={DB:db,ADMIN_TOKEN:'local-only'};
  const save=(version,amountPaid,shipped)=>put({env,request:new Request('https://store.test/api/admin/orders',{method:'PUT',headers:{origin:'https://store.test','x-admin-token':'local-only'},body:JSON.stringify({orderId:'OSC-test',version,amountPaid,shipped,paidAt:'',shippedAt:''})})});
  assert.equal((await save('|',200,true)).status,200);
  assert.equal((await save('|',560,false)).status,409);
  await applyProgress(db,[row({amountPaid:560,isShipped:false})]);
  const data=await (await memberOrders({request:memberRequest(),env})).json();
  assert.equal(data.orders[0].progress.paymentStatus,'部分付款');
  assert.equal(data.orders[0].progress.shippingStatus,'已出貨');
  assert.equal(data.orders[0].progress.amountDue,360);
  assert.equal(db.sqlite.prepare('SELECT count(*) n FROM member_shipment_notifications').get().n,1);
  db.sqlite.close();
});
