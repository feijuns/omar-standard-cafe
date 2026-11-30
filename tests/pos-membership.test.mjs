import test from 'node:test';
import assert from 'node:assert/strict';
import {memberDatabase,memberRequest} from './helpers/member-database.mjs';
import {ensureBindings,appendPosReceipts,cafeOrderTime} from '../cloudflare-pages/lib/member-bindings.js';
import {onRequestGet as history} from '../cloudflare-pages/functions/api/member/orders.js';
import {onRequestGet as members} from '../cloudflare-pages/functions/api/admin/members.js';
import {hash} from '../cloudflare-pages/lib/members.js';
const receipt=(extra={})=>({id:'POS-new',createdAt:'2026-12-01T01:00:00Z',source:'pos',externalOrderId:'OPOS-new',recipientName:'測試',shippingMethod:'現場',paymentMethod:'現金',subtotal:500,shippingFee:0,total:500,phone:'private-phone',note:'private-note',items:[{name:'豆',variant:'227g',quantity:1,unitPrice:500,lineTotal:500}],...extra});
async function setup(){const db=await memberDatabase();await ensureBindings(db);db.sqlite.prepare('INSERT INTO member_customer_bindings VALUES (?,?,?,?,?,?,?,?)').run('a','customer-a','C001','測試','r1','2026-12-01T00:00:00Z','owner','verified');return db;}

test('only explicitly bound customers receive new POS receipts with private fields removed',async()=>{
  const db=await setup();assert.equal((await appendPosReceipts(db,'customer-a',[receipt()])).shared,1);
  const a=(await(await history({request:memberRequest(),env:{DB:db}})).json()).orders;const pos=a.find(row=>row.id==='POS-new');assert.equal(pos.total,500);assert.equal(pos.note,'');assert.ok(!JSON.stringify(pos).includes('private-'));
  assert.deepEqual((await(await history({request:memberRequest('b'),env:{DB:db}})).json()).orders,[]);
  assert.equal((await appendPosReceipts(db,'unknown',[receipt({id:'POS-other'})])).unbound,true);assert.equal(db.sqlite.prepare('SELECT COUNT(*) n FROM member_history_orders').get().n,1);db.sqlite.close();
});

test('repeated POS sync updates permitted receipts without duplicates and never reopens manually revoked history',async()=>{
  const db=await setup();await appendPosReceipts(db,'customer-a',[receipt()]);await appendPosReceipts(db,'customer-a',[receipt({total:600})]);
  assert.equal(db.sqlite.prepare('SELECT COUNT(*) n FROM member_history_orders').get().n,1);assert.equal(JSON.parse(db.sqlite.prepare('SELECT payload FROM member_history_orders').get().payload).total,600);
  db.sqlite.prepare('DELETE FROM member_history_orders').run();await appendPosReceipts(db,'customer-a',[receipt()]);assert.equal(db.sqlite.prepare('SELECT COUNT(*) n FROM member_history_orders').get().n,0);db.sqlite.close();
});

test('orders from before binding stay private and Taiwan local POS times are compared correctly',async()=>{
  const db=await setup();await appendPosReceipts(db,'customer-a',[receipt({id:'old',createdAt:'2026-12-01 07:59:59'}),receipt({id:'new',createdAt:'2026-12-01 08:00:01'})]);
  assert.equal(db.sqlite.prepare('SELECT order_id FROM member_history_orders').get().order_id,'new');
  assert.equal(cafeOrderTime('2026-12-01 08:00:00'),Date.parse('2026-12-01T00:00:00Z'));
  await assert.rejects(appendPosReceipts(db,'customer-a',[receipt({source:'online'})]),/僅接受/);db.sqlite.close();
});

test('unbind stops automatic sharing, and rebind never transfers an already imported POS receipt to a different member',async()=>{
  const db=await setup();await appendPosReceipts(db,'customer-a',[receipt()]);db.sqlite.prepare('DELETE FROM member_customer_bindings').run();db.sqlite.prepare('DELETE FROM member_history_orders').run();
  assert.equal((await appendPosReceipts(db,'customer-a',[receipt({id:'unbound-new'})])).unbound,true);
  db.sqlite.prepare('INSERT INTO member_customer_bindings VALUES (?,?,?,?,?,?,?,?)').run('b','customer-a','C001','測試','r2','2026-12-01T00:00:00Z','owner','verified');
  await appendPosReceipts(db,'customer-a',[receipt()]);assert.equal(db.sqlite.prepare('SELECT COUNT(*) n FROM member_history_orders').get().n,0);db.sqlite.close();
});

test('POS member lookup exposes only verified customer IDs and readable member codes',async()=>{
  const db=await setup(),token='service-token';const response=await members({request:new Request('https://store.test/api/admin/members?action=customer-bindings',{headers:{'x-member-admin-token':token}}),env:{DB:db,MEMBER_ADMIN_TOKEN_SHA256:await hash(token)}});
  const data=await response.json();assert.deepEqual(data.customerBindings,[{customer_id:'customer-a',member_code:'OSC-000001'}]);assert.ok(!JSON.stringify(data).includes('line_user_id'));db.sqlite.close();
});
