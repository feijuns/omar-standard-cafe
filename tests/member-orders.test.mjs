import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import vm from 'node:vm';
import { ensureMembers, hash, SESSION_COOKIE, STATE_COOKIE, randomToken } from '../cloudflare-pages/lib/members.js';
import { onRequestGet as loginStart } from '../cloudflare-pages/functions/api/auth/line/start.js';
import { onRequestGet as loginCallback } from '../cloudflare-pages/functions/api/auth/line/callback.js';
import { onRequestGet as sessionGet, onRequestDelete as logout } from '../cloudflare-pages/functions/api/member/session.js';
import { onRequestGet as memberOrders } from '../cloudflare-pages/functions/api/member/orders.js';
import { onRequestPost as createOrder } from '../cloudflare-pages/functions/api/orders.js';

const schema = await readFile(new URL('../cloudflare-pages/schema.sql',import.meta.url),'utf8');
const adminSource = await readFile(new URL('../cloudflare-pages/functions/api/admin/orders.js',import.meta.url),'utf8');
const admin = await import(`data:text/javascript;base64,${Buffer.from(adminSource).toString('base64')}`);
const origin='https://omar-standard-cafe.pages.dev';
const now=()=>Math.floor(Date.now()/1000);
function database() {
  const sqlite=new DatabaseSync(':memory:');sqlite.exec(schema);sqlite.exec('PRAGMA foreign_keys=ON');
  const db={sqlite,failOn:'',prepare(sql){let args=[];return{
    bind(...values){args=values;return this;},
    async first(){return sqlite.prepare(sql).get(...args)||null;},
    async all(){return{results:sqlite.prepare(sql).all(...args)};},
    async run(){if(db.failOn&&sql.includes(db.failOn))throw new Error('test failure');return sqlite.prepare(sql).run(...args);},
  };},async batch(statements){sqlite.exec('BEGIN');try{const result=[];for(const statement of statements)result.push(await statement.run());sqlite.exec('COMMIT');return result;}catch(error){sqlite.exec('ROLLBACK');throw error;}}};
  return db;
}
function context(db,path,options={}) {
  return {request:new Request(origin+path,options),env:{DB:db,LINE_LOGIN_CHANNEL_ID:'1234567890',LINE_LOGIN_CHANNEL_SECRET:'test-secret'}};
}
async function member(db,id) {
  await ensureMembers(db);
  const token=randomToken();
  db.sqlite.prepare('INSERT INTO members VALUES (?,?,?,?,?)').run(id,'U'+(id==='member-a'?'a':'b').repeat(32),id,new Date().toISOString(),new Date().toISOString());
  db.sqlite.prepare('INSERT INTO member_sessions VALUES (?,?,?)').run(await hash(token),id,now()+3600);
  return token;
}
const payload=()=>({customer:{name:'測試顧客',phone:'0900000000'},recipient:{name:'測試收件人',phone:'0900000000'},shippingMethod:'中華郵政宅配',deliveryDetail:'桃園市楊梅區測試路1號',paymentMethod:'LINE PAY',items:[{productId:'test',name:'測試豆款',variant:'227克',quantity:2,price:560}]});
function orderContext(db,token,key,input=payload()) {
  return context(db,'/api/orders',{method:'POST',headers:{origin,'content-type':'application/json','idempotency-key':key,...(token?{cookie:`${SESSION_COOKIE}=${token}`}:{})},body:JSON.stringify(input)});
}
const count=(db,table)=>Number(db.sqlite.prepare(`SELECT COUNT(*) n FROM ${table}`).get().n);

test('LINE login is clearly unavailable until both credentials are configured',async()=>{
  const ctx=context(null,'/api/auth/line/start');ctx.env.LINE_LOGIN_CHANNEL_SECRET='';
  const response=await loginStart(ctx);
  assert.equal(response.status,303);assert.equal(response.headers.get('location'),'/account?login=unavailable');
  const session=await sessionGet({...ctx,request:new Request(origin+'/api/member/session')});
  assert.deepEqual(await session.json(),{ok:true,member:null,lineConfigured:false});
});

test('login uses browser-bound state, nonce and S256 PKCE without exposing the channel secret',async()=>{
  const db=database(),response=await loginStart(context(db,'/api/auth/line/start'));
  assert.equal(response.status,303);
  const url=new URL(response.headers.get('location')),state=url.searchParams.get('state');
  assert.equal(url.origin,'https://access.line.me');
  assert.equal(url.searchParams.get('redirect_uri'),origin+'/api/auth/line/callback');
  assert.equal(url.searchParams.get('scope'),'openid profile');
  assert.equal(url.searchParams.get('code_challenge_method'),'S256');
  assert.ok(!url.href.includes('test-secret'));
  const row=db.sqlite.prepare('SELECT * FROM member_login_states').get();
  assert.equal(row.state_hash,await hash(state));assert.notEqual(row.state_hash,state);
  assert.equal(row.nonce,url.searchParams.get('nonce'));
  const challenge=Buffer.from(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(row.verifier))).toString('base64url');
  assert.equal(challenge,url.searchParams.get('code_challenge'));
  assert.match(response.headers.get('set-cookie'),/HttpOnly; Secure; SameSite=Lax/);
  db.sqlite.close();
});

test('callback rejects missing or mismatched browser state before making a LINE request',async(t)=>{
  const fetchMock=t.mock.method(globalThis,'fetch',async()=>{throw new Error('must not call LINE');});
  const response=await loginCallback(context(null,'/api/auth/line/callback?state=anything&code=test'));
  assert.equal(response.headers.get('location'),'/account?login=failed');assert.equal(fetchMock.mock.callCount(),0);
});

test('valid callback verifies identity, consumes state once and stores only a session hash',async(t)=>{
  const db=database(),start=await loginStart(context(db,'/api/auth/line/start'));
  const url=new URL(start.headers.get('location')),state=url.searchParams.get('state'),nonce=url.searchParams.get('nonce');
  const fetchMock=t.mock.method(globalThis,'fetch',async(url,options)=>{
    assert.equal(options.method,'POST');
    if(url.endsWith('/token')) {assert.ok(options.body.get('code_verifier'));return Response.json({id_token:'verified-id-token'});}
    assert.equal(options.body.get('nonce'),nonce);
    return Response.json({iss:'https://access.line.me',aud:'1234567890',sub:'U'+'a'.repeat(32),name:'測試會員',nonce,exp:now()+3600});
  });
  const ctx=context(db,`/api/auth/line/callback?state=${state}&code=test-code`,{headers:{cookie:`${STATE_COOKIE}=${state}`}});
  const response=await loginCallback(ctx);
  assert.equal(response.headers.get('location'),'/account');assert.equal(count(db,'members'),1);assert.equal(count(db,'member_login_states'),0);
  const sessionCookie=response.headers.getSetCookie().find(value=>value.startsWith(SESSION_COOKIE+'='));
  const raw=sessionCookie.split(';')[0].split('=')[1];
  assert.equal(db.sqlite.prepare('SELECT token_hash FROM member_sessions').get().token_hash,await hash(raw));
  assert.match(sessionCookie,/HttpOnly; Secure; SameSite=Lax/);
  const session=await sessionGet(context(db,'/api/member/session',{headers:{cookie:`${SESSION_COOKIE}=${raw}`}}));
  const loggedIn=(await session.json()).member;assert.equal(loggedIn.displayName,'測試會員');assert.match(loggedIn.memberCode,/^OSC-\d{6}$/);assert.equal(loggedIn.memberId,undefined);
  assert.equal((await loginCallback(ctx)).headers.get('location'),'/account?login=failed');assert.equal(fetchMock.mock.callCount(),2);
  db.sqlite.close();
});

test('callback rejects verified payloads with wrong audience, nonce, issuer or expiry',async(t)=>{
  let profile;
  t.mock.method(globalThis,'fetch',async(url)=>Response.json(url.endsWith('/token')?{id_token:'token'}:profile));
  for(const invalid of [{aud:'other-channel'},{nonce:'wrong-nonce'},{iss:'https://other.test'},{exp:now()-1}]){
    const db=database(),start=await loginStart(context(db,'/api/auth/line/start'));
    const params=new URL(start.headers.get('location')).searchParams,state=params.get('state');
    profile={iss:'https://access.line.me',aud:'1234567890',sub:'U'+'a'.repeat(32),name:'Member',nonce:params.get('nonce'),exp:now()+3600,...invalid};
    const response=await loginCallback(context(db,`/api/auth/line/callback?state=${state}&code=test`,{headers:{cookie:`${STATE_COOKIE}=${state}`}}));
    assert.equal(response.headers.get('location'),'/account?login=failed');assert.equal(count(db,'members'),0);assert.equal(count(db,'member_sessions'),0);db.sqlite.close();
  }
});

test('expired login state cannot be exchanged for a session',async(t)=>{
  const db=database(),start=await loginStart(context(db,'/api/auth/line/start')),state=new URL(start.headers.get('location')).searchParams.get('state');
  db.sqlite.prepare('UPDATE member_login_states SET expires_at=?').run(now()-1);
  const fetchMock=t.mock.method(globalThis,'fetch',async()=>{throw new Error('unexpected request');});
  const response=await loginCallback(context(db,`/api/auth/line/callback?state=${state}&code=test`,{headers:{cookie:`${STATE_COOKIE}=${state}`}}));
  assert.equal(response.headers.get('location'),'/account?login=failed');assert.equal(fetchMock.mock.callCount(),0);db.sqlite.close();
});

test('member orders use the authenticated member rather than any submitted member ID',async()=>{
  const db=database(),a=await member(db,'member-a'),b=await member(db,'member-b');
  const input=payload();input.memberId='member-b';input.lineUserId='U'+'b'.repeat(32);
  const created=await createOrder(orderContext(db,a,'test-order-key-0001',input));assert.equal(created.status,200);
  assert.equal((await created.json()).memberOrder,true);
  const own=await memberOrders(context(db,'/api/member/orders',{headers:{cookie:`${SESSION_COOKIE}=${a}`}}));
  const rows=(await own.json()).orders;assert.equal(rows.length,1);assert.equal(rows[0].items.length,1);assert.equal(rows[0].items[0].quantity,2);assert.equal(rows[0].total,1120);
  assert.equal('customer_phone' in rows[0],false);
  const other=await memberOrders(context(db,'/api/member/orders?memberId=member-a',{headers:{cookie:`${SESSION_COOKIE}=${b}`}}));assert.deepEqual((await other.json()).orders,[]);
  assert.equal((await memberOrders(context(db,'/api/member/orders'))).status,401);db.sqlite.close();
});

test('guest checkout works and is never linked to a member by matching customer details',async()=>{
  const db=database(),token=await member(db,'member-a');
  const result=await createOrder(orderContext(db,null,'test-guest-key-0001'));assert.equal(result.status,200);assert.equal((await result.json()).memberOrder,false);
  assert.equal(count(db,'member_orders'),0);
  const history=await memberOrders(context(db,'/api/member/orders',{headers:{cookie:`${SESSION_COOKIE}=${token}`}}));assert.deepEqual((await history.json()).orders,[]);db.sqlite.close();
});

test('same submission key returns the original order without creating duplicate items',async()=>{
  const db=database(),token=await member(db,'member-a');
  const first=await (await createOrder(orderContext(db,token,'retry-order-key-0001'))).json();
  const response=await createOrder(orderContext(db,token,'retry-order-key-0001'));assert.equal(response.status,200);
  const second=await response.json();assert.equal(second.orderId,first.orderId);assert.equal(second.replayed,true);
  assert.equal(count(db,'orders'),1);assert.equal(count(db,'order_items'),1);assert.equal(count(db,'member_orders'),1);
  const changed=payload();changed.items[0].quantity=3;
  assert.equal((await createOrder(orderContext(db,token,'retry-order-key-0001',changed))).status,409);
  assert.equal(count(db,'orders'),1);db.sqlite.close();
});

test('different member cannot replay another member submission key',async()=>{
  const db=database(),a=await member(db,'member-a'),b=await member(db,'member-b');
  await createOrder(orderContext(db,a,'private-order-key-0001'));
  const response=await createOrder(orderContext(db,b,'private-order-key-0001'));assert.equal(response.status,409);assert.equal('orderId' in await response.json(),false);db.sqlite.close();
});

test('failed member order save rolls back the order, items and submission key so a retry succeeds',async(t)=>{
  const db=database(),token=await member(db,'member-a');
  t.mock.method(console,'error',()=>{});
  db.failOn='INSERT INTO member_orders';
  assert.equal((await createOrder(orderContext(db,token,'rollback-order-key-0001'))).status,500);
  assert.equal(count(db,'orders'),0);assert.equal(count(db,'order_items'),0);assert.equal(count(db,'order_submissions'),0);
  db.failOn='';
  assert.equal((await createOrder(orderContext(db,token,'rollback-order-key-0001'))).status,200);
  assert.equal(count(db,'orders'),1);assert.equal(count(db,'member_orders'),1);db.sqlite.close();
});

test('expired member session cannot silently create a guest order',async()=>{
  const db=database(),token=await member(db,'member-a');db.sqlite.prepare('UPDATE member_sessions SET expires_at=?').run(now()-1);
  assert.equal((await createOrder(orderContext(db,token,'expired-order-key-0001'))).status,401);assert.equal(count(db,'orders'),0);
  const session=await sessionGet(context(db,'/api/member/session',{headers:{cookie:`${SESSION_COOKIE}=${token}`}}));assert.equal((await session.json()).member,null);assert.match(session.headers.get('set-cookie'),/Max-Age=0/);db.sqlite.close();
});

test('logout rejects cross-origin requests and revokes a valid session',async()=>{
  const db=database(),token=await member(db,'member-a');
  const options={method:'DELETE',headers:{origin:'https://other.test',cookie:`${SESSION_COOKIE}=${token}`}};
  assert.equal((await logout(context(db,'/api/member/session',options))).status,403);assert.equal(count(db,'member_sessions'),1);
  options.headers.origin=origin;
  const response=await logout(context(db,'/api/member/session',options));assert.equal(response.status,200);assert.equal(count(db,'member_sessions'),0);
  assert.equal((await memberOrders(context(db,'/api/member/orders',{headers:{cookie:`${SESSION_COOKIE}=${token}`}}))).status,401);db.sqlite.close();
});

test('recoverable deletion hides member history and restoration preserves ownership',async()=>{
  const db=database(),token=await member(db,'member-a');
  const result=await (await createOrder(orderContext(db,token,'archive-order-key-0001'))).json();
  const adminContext=method=>({request:new Request(origin+'/api/admin/orders',{method,headers:{'x-admin-token':'admin-secret','content-type':'application/json'},body:JSON.stringify({orderId:result.orderId,reason:'測試重複單'})}),env:{DB:db,ADMIN_TOKEN:'admin-secret'}});
  const history=()=>memberOrders(context(db,'/api/member/orders',{headers:{cookie:`${SESSION_COOKIE}=${token}`}}));
  assert.equal((await admin.onRequestDelete(adminContext('DELETE'))).status,200);
  assert.deepEqual((await (await history()).json()).orders,[]);assert.equal(count(db,'member_orders'),1);
  assert.equal((await createOrder(orderContext(db,token,'archive-order-key-0001'))).status,409);
  assert.equal((await admin.onRequestPatch(adminContext('PATCH'))).status,200);
  assert.equal((await (await history()).json()).orders[0].id,result.orderId);db.sqlite.close();
});

test('public and account page scripts parse and admin action is the final column',async()=>{
  for(const name of ['index.html','account.html','admin.html']){
    const html=await readFile(new URL('../cloudflare-pages/'+name,import.meta.url),'utf8');
    new vm.Script(html.match(/<script>([\s\S]*?)<\/script>/)[1]);
    if(name==='admin.html'){
      const columns=[...html.match(/<thead>([\s\S]*?)<\/thead>/)[1].matchAll(/<th[^>]*>(.*?)<\/th>/g)].map(match=>match[1]);
      assert.equal(columns.at(-1),'整筆訂單操作');
    }
  }
});

test('checkout receipt renders the actual cart shipping field and preserves the total',async()=>{
  const html=await readFile(new URL('../cloudflare-pages/index.html',import.meta.url),'utf8');
  const renderer=html.match(/function renderOrderReceipt\(receipt\) \{[\s\S]*?\n\}/)[0];
  const element={hidden:true,style:{},innerHTML:''};
  const sandbox={byId:()=>element,escapeHtml:value=>String(value),formatCurrency:value=>{assert.ok(Number.isFinite(value));return value+'元';}};
  vm.createContext(sandbox);vm.runInContext(renderer,sandbox);
  sandbox.renderOrderReceipt({id:'OSC-TEST',items:[{name:'咖啡',variant:'227克',price:560,quantity:1}],totals:{subtotal:560,shipping:60,total:620},paymentMethod:'LINE PAY',memberOrder:false});
  assert.match(element.innerHTML,/運費：60元/);assert.match(element.innerHTML,/總計：620元/);assert.equal(element.hidden,false);
});
