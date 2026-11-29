import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { readFile } from 'node:fs/promises';
import { hash,ensureMembers,SESSION_COOKIE } from '../cloudflare-pages/lib/members.js';
import { ensureBindings } from '../cloudflare-pages/lib/member-bindings.js';
import { onRequestGet as list,onRequestPost as mutate } from '../cloudflare-pages/functions/api/admin/members.js';
import { onRequestGet as history } from '../cloudflare-pages/functions/api/member/orders.js';

const schema=await readFile(new URL('../cloudflare-pages/schema.sql',import.meta.url),'utf8');
async function database(){
  const sqlite=new DatabaseSync(':memory:');sqlite.exec(schema);
  const db={sqlite,failOn:'',prepare(sql){let args=[];return{bind(...values){args=values;return this},async first(){return sqlite.prepare(sql).get(...args)||null},async all(){return{results:sqlite.prepare(sql).all(...args)}},async run(){if(db.failOn&&sql.includes(db.failOn))throw Error('injected');const result=sqlite.prepare(sql).run(...args);return{meta:{changes:result.changes}}}}},async batch(statements){sqlite.exec('BEGIN');try{const results=[];for(const s of statements)results.push(await s.run());sqlite.exec('COMMIT');return results}catch(error){sqlite.exec('ROLLBACK');throw error}}};
  await ensureMembers(db);await ensureBindings(db);
  for(const id of ['member-a','member-b'])sqlite.prepare('INSERT INTO members VALUES (?,?,?,?,?)').run(id,id,id,'2026-11-30','2026-11-30');
  return db;
}
const token='test-connection-token';
async function context(db,input,query=''){
  return{request:new Request('https://store.test/api/admin/members'+query,{method:input?'POST':'GET',headers:{'x-member-admin-token':token},...(input?{body:JSON.stringify(input)}:{})}),env:{DB:db,MEMBER_ADMIN_TOKEN_SHA256:await hash(token)}};
}
const receipt=(id='old-1')=>({id,createdAt:'2026-10-01T00:00:00Z',source:'pos',externalOrderId:'pos-original',recipientName:'核對顧客',shippingMethod:'現場',paymentMethod:'現金',subtotal:500,shippingFee:0,total:500,note:'internal private note',phone:'private phone',email:'private email',items:[{name:'咖啡',variant:'227g',quantity:1,unitPrice:500,lineTotal:500,note:'internal item note'}]});
const bind=(overrides={})=>({action:'bind',memberId:'member-a',customerId:'customer-a',customerName:'核對顧客',customerCode:'C001',actor:'owner@example.test',reason:'已由官方 LINE 核對會員與原訂單編號',confirmed:true,expectedRevision:'',orders:[receipt()],...overrides});
const count=(db,table)=>Number(db.sqlite.prepare(`SELECT COUNT(*) n FROM ${table}`).get().n);
async function memberHistory(db,id='member-a'){
  const raw=(id==='member-a'?'a':'b').repeat(64);
  db.sqlite.prepare('INSERT OR REPLACE INTO member_sessions VALUES (?,?,?)').run(await hash(raw),id,Math.floor(Date.now()/1000)+3600);
  return history({request:new Request('https://store.test/api/member/orders',{headers:{cookie:`${SESSION_COOKIE}=${raw}`}}),env:{DB:db}});
}

test('unauthorized binding reads and writes never access the database',async()=>{
  for(const handler of [list,mutate])assert.equal((await handler({request:new Request('https://store.test/api/admin/members'),env:{}})).status,401);
});
test('explicit identity confirmation and a reason are required',async()=>{
  const db=await database();
  for(const data of [bind({confirmed:false}),bind({reason:''}),bind({action:'reassign'})])assert.equal((await mutate(await context(db,data))).status,400);
  assert.equal(count(db,'member_customer_bindings'),0);db.sqlite.close();
});
test('binding exposes only selected public receipt fields to the intended member',async()=>{
  const db=await database(),response=await mutate(await context(db,bind()));assert.equal(response.status,200);
  const revision=(await response.json()).revision;assert.ok(revision);
  const result=await (await memberHistory(db)).json();assert.equal(result.orders.length,1);assert.equal(result.orders[0].id,'old-1');assert.equal(result.orders[0].total,500);
  assert.equal(result.orders[0].note,'');assert.equal('phone' in result.orders[0],false);assert.equal('email' in result.orders[0],false);assert.equal('note' in result.orders[0].items[0],false);
  assert.deepEqual((await (await memberHistory(db,'member-b')).json()).orders,[]);
  assert.equal(count(db,'member_binding_audit'),1);
  const listing=await (await list(await context(db,null,'?customerId=customer-a'))).json();assert.equal(listing.binding.member_id,'member-a');assert.deepEqual(listing.sharedOrderIds,['old-1']);
  assert.equal('line_user_id' in listing.members[0],false);db.sqlite.close();
});
test('one customer and one member cannot be rebound to another identity',async()=>{
  const db=await database();await mutate(await context(db,bind()));
  assert.equal((await mutate(await context(db,bind({memberId:'member-b'})))).status,409);
  assert.equal((await mutate(await context(db,bind({customerId:'customer-b'})))).status,409);
  assert.equal(count(db,'member_customer_bindings'),1);db.sqlite.close();
});
test('stale changes are rejected and refresh removes deselected history',async()=>{
  const db=await database();const created=await (await mutate(await context(db,bind()))).json();
  assert.equal((await mutate(await context(db,bind({action:'refresh',expectedRevision:'stale',orders:[]})))).status,409);
  assert.equal(count(db,'member_history_orders'),1);
  const refreshed=await mutate(await context(db,bind({action:'refresh',expectedRevision:created.revision,orders:[receipt('old-2')]})));assert.equal(refreshed.status,200);
  assert.deepEqual((await (await memberHistory(db)).json()).orders.map(o=>o.id),['old-2']);
  assert.equal((await mutate(await context(db,bind({action:'unbind',expectedRevision:created.revision})))).status,409);db.sqlite.close();
});
test('unbind revokes shared history while retaining native orders and CRM receipts',async()=>{
  const db=await database();
  db.sqlite.prepare('INSERT INTO orders (id,created_at,customer_name,customer_phone,shipping_method,delivery_detail,payment_method,subtotal,shipping_fee,total) VALUES (?,?,?,?,?,?,?,?,?,?)').run('OSC-NATIVE','2026-11-30T00:00:00Z','本人','0900000000','宅配','地址','轉帳',500,60,560);
  db.sqlite.prepare('INSERT INTO order_items (order_id,product_name,variant,quantity,unit_price,line_total) VALUES (?,?,?,?,?,?)').run('OSC-NATIVE','原生訂單','227g',1,500,500);
  db.sqlite.prepare('INSERT INTO member_orders VALUES (?,?)').run('OSC-NATIVE','member-a');
  const created=await (await mutate(await context(db,bind()))).json();
  assert.equal((await mutate(await context(db,bind({action:'unbind',expectedRevision:created.revision})))).status,200);
  assert.equal(count(db,'member_history_orders'),0);assert.equal(count(db,'member_customer_bindings'),0);assert.equal(count(db,'orders'),1);
  assert.deepEqual((await (await memberHistory(db)).json()).orders.map(o=>o.id),['OSC-NATIVE']);assert.equal(count(db,'member_binding_audit'),2);db.sqlite.close();
});
test('a native web order belonging to another member cannot be shared',async()=>{
  const db=await database();db.sqlite.prepare('INSERT INTO member_orders VALUES (?,?)').run('OSC-OTHER','member-b');
  const order={...receipt(),source:'online',externalOrderId:'OSC-OTHER'};
  assert.equal((await mutate(await context(db,bind({orders:[order]})))).status,409);assert.equal(count(db,'member_customer_bindings'),0);db.sqlite.close();
});
test('failed history write atomically preserves the old binding and audit trail',async()=>{
  const db=await database();const created=await (await mutate(await context(db,bind()))).json();db.failOn='INSERT INTO member_history_orders';
  assert.equal((await mutate(await context(db,bind({action:'refresh',expectedRevision:created.revision,orders:[]})))).status,409);
  assert.equal(db.sqlite.prepare('SELECT revision FROM member_customer_bindings').get().revision,created.revision);assert.equal(count(db,'member_history_orders'),1);assert.equal(count(db,'member_binding_audit'),1);db.sqlite.close();
});
test('confirmed ownership is available for future CRM order sync',async()=>{
  const db=await database();db.sqlite.prepare('INSERT INTO member_orders VALUES (?,?)').run('OSC-OWN','member-a');await mutate(await context(db,bind({orders:[]})));
  const result=await (await list(await context(db,null,'?action=ownership'))).json();assert.deepEqual(result.orderCustomers,[{order_id:'OSC-OWN',customer_id:'customer-a'}]);db.sqlite.close();
});
