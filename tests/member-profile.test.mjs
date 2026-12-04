import assert from 'node:assert/strict';
import test from 'node:test';
import {DatabaseSync} from 'node:sqlite';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import {ensureMembers,hash,memberProfile,SESSION_COOKIE,STATE_COOKIE} from '../cloudflare-pages/lib/members.js';
import {onRequestGet as read,onRequestPatch as save} from '../cloudflare-pages/functions/api/member/profile.js';
import {onRequestGet as session} from '../cloudflare-pages/functions/api/member/session.js';
import {onRequestGet as start} from '../cloudflare-pages/functions/api/auth/line/start.js';
import {onRequestGet as callback} from '../cloudflare-pages/functions/api/auth/line/callback.js';
import {onRequestGet as search} from '../cloudflare-pages/functions/api/admin/members.js';
const origin='https://store.test';
async function database(){
  const sqlite=new DatabaseSync(':memory:');
  sqlite.exec(await readFile(new URL('../cloudflare-pages/schema.sql',import.meta.url),'utf8'));
  const db={sqlite,prepare(sql){let args=[];return {bind(...v){args=v;return this;},async first(){return sqlite.prepare(sql).get(...args)||null;},async all(){return {results:sqlite.prepare(sql).all(...args)};},async run(){return sqlite.prepare(sql).run(...args);}};},async batch(statements){sqlite.exec('BEGIN');try{const out=[];for(const s of statements)out.push(await s.run());sqlite.exec('COMMIT');return out;}catch(e){sqlite.exec('ROLLBACK');throw e;}}};
  await ensureMembers(db);
  for(const [i,id] of ['a','b'].entries()){
    sqlite.prepare('INSERT INTO members VALUES (?,?,?,?,?)').run(id,'U'+id.repeat(32),'LINE '+id,'2026-11-'+(i+1),'2026-11-30');
    sqlite.prepare('INSERT INTO member_sessions VALUES (?,?,?)').run(await hash(id.repeat(64)),id,Math.floor(Date.now()/1000)+3600);
  }
  return db;
}
function ctx(db,id='a',input,source=origin){return {env:{DB:db,LINE_LOGIN_CHANNEL_ID:'123',LINE_LOGIN_CHANNEL_SECRET:'test'},request:new Request(origin+'/api/member/profile',{method:input?'PATCH':'GET',headers:{cookie:`${SESSION_COOKIE}=${id.repeat(64)}`,origin:source},...(input?{body:JSON.stringify(input)}:{})})};}
const profile=()=>({name:'咖啡顧客',phone:'0912345678',email:'customer@example.test',recipientName:'收件人',recipientPhone:'0922345678',shippingMethod:'7-11 店到店',deliveryDetail:'測試門市 123456'});

test('existing members receive stable sequential public numbers without changing identity',async()=>{
  const db=await database();await ensureMembers(db);
  const a=await memberProfile(db,{id:'a'}),b=await memberProfile(db,{id:'b'});
  assert.equal(a.memberCode,'OSC-000001');assert.equal(b.memberCode,'OSC-000002');
  await ensureMembers(db);await ensureMembers(db);assert.deepEqual(await memberProfile(db,{id:'a'}),a);
  db.sqlite.prepare('INSERT INTO members VALUES (?,?,?,?,?)').run('c','U'+'c'.repeat(32),'C','2026-11-30','2026-11-30');
  await ensureMembers(db);assert.equal((await memberProfile(db,{id:'c'})).memberCode,'OSC-000003');
  assert.equal(db.sqlite.prepare('SELECT COUNT(*) n FROM members').get().n,3);db.sqlite.close();
});

test('profile save and read use session identity and do not expose internal IDs',async()=>{
  const db=await database();const response=await save(ctx(db,'a',{...profile(),memberId:'b',memberCode:'OSC-999999'}));
  assert.equal(response.status,200);const result=(await response.json()).profile;assert.equal(result.name,profile().name);assert.equal(result.memberCode,'OSC-000001');assert.equal(result.member_id,undefined);
  assert.equal((await (await read(ctx(db,'b'))).json()).profile.name,'');
  const logged=(await (await session(ctx(db))).json()).member;assert.equal(logged.displayName,profile().name);assert.equal(logged.memberId,undefined);assert.equal(logged.profile.deliveryDetail,profile().deliveryDetail);
  db.sqlite.close();
});

test('invalid profile changes and foreign origin cannot overwrite saved data',async()=>{
  const db=await database();await save(ctx(db,'a',profile()));
  for(const patch of [{name:''},{phone:'x'},{email:'invalid'},{recipientPhone:'invalid'},{shippingMethod:'fake'},{deliveryDetail:'x'.repeat(301)},{name:{unsafe:true}}])assert.equal((await save(ctx(db,'a',{...profile(),...patch}))).status,400);
  assert.equal((await save(ctx(db,'a',profile(),'https://other.test'))).status,403);
  assert.equal((await (await read(ctx(db))).json()).profile.name,profile().name);
  assert.equal((await save(ctx(db,'a',{...profile(),email:'',recipientName:'',recipientPhone:'',deliveryDetail:''}))).status,200);
  assert.equal((await (await read(ctx(db))).json()).profile.deliveryDetail,'');db.sqlite.close();
});

test('expired and absent sessions cannot read or edit personal data',async()=>{
  const db=await database();db.sqlite.prepare('UPDATE member_sessions SET expires_at=0').run();
  assert.equal((await read(ctx(db))).status,401);assert.equal((await save(ctx(db,'a',profile()))).status,401);
  assert.equal((await read(ctx(db,'c'))).status,401);db.sqlite.close();
});

test('LINE login returns to checkout only through the explicit allowlist',async(t)=>{
  const db=await database();
  await save(ctx(db,'a',profile()));
  for(const [value,expected] of [['checkout','/?memberLogin=1#checkout'],['https://evil.test','/account']]){
    const context=ctx(db);context.request=new Request(origin+'/api/auth/line/start?returnTo='+encodeURIComponent(value));
    const result=await start(context),url=new URL(result.headers.get('location')),state=url.searchParams.get('state'),nonce=url.searchParams.get('nonce');
    const mock=t.mock.method(globalThis,'fetch',async url=>Response.json(url.endsWith('/token')?{id_token:'test'}:{iss:'https://access.line.me',aud:'123',sub:'U'+'a'.repeat(32),name:'Changed LINE name',nonce,exp:Math.floor(Date.now()/1000)+3600}));
    context.request=new Request(origin+'/api/auth/line/callback?state='+state+'&code=test',{headers:{cookie:`${STATE_COOKIE}=${state}`}});
    const response=await callback(context);assert.equal(response.headers.get('location'),expected);mock.mock.restore();
    assert.equal(db.sqlite.prepare('SELECT COUNT(*) n FROM member_login_returns').get().n,0);
    assert.equal((await memberProfile(db,{id:'a'})).name,profile().name);
  }
  db.sqlite.close();
});

test('manual binding can search the customer-facing member number',async()=>{
  const db=await database(),token='connection-test';
  const response=await search({request:new Request(origin+'/api/admin/members?q=OSC-000002',{headers:{'x-member-admin-token':token}}),env:{DB:db,MEMBER_ADMIN_TOKEN_SHA256:await hash(token)}});
  assert.equal(response.status,200);const result=await response.json();assert.equal(result.members.length,1);assert.equal(result.members[0].id,'b');assert.equal(result.members[0].member_code,'OSC-000002');db.sqlite.close();
});

test('checkout prefill preserves typed fields and delivery pairs',async()=>{
  const html=await readFile(new URL('../cloudflare-pages/index.html',import.meta.url),'utf8');
  const source=html.slice(html.indexOf('function fillMemberCheckout('),html.indexOf('restoreCheckoutDraft();',html.indexOf('function fillMemberCheckout(')));
  const nodes=Object.fromEntries(['customerName','customerPhone','customerEmail','recipientName','recipientPhone','shippingMethod','deliveryDetail'].map(id=>[id,{value:''}]));
  const touched=new Set();const sandbox={byId:id=>nodes[id],checkoutTouched:touched,updateShippingFields(){},renderCart(){}};vm.createContext(sandbox);new vm.Script(source).runInContext(sandbox);
  nodes.customerName.value='正在填寫的名字';touched.add('customerName');nodes.deliveryDetail.value='本次送禮地址';touched.add('deliveryDetail');nodes.shippingMethod.value='中華郵政宅配';
  sandbox.fillMemberCheckout(profile());assert.equal(nodes.customerName.value,'正在填寫的名字');assert.equal(nodes.customerPhone.value,profile().phone);assert.equal(nodes.deliveryDetail.value,'本次送禮地址');assert.equal(nodes.shippingMethod.value,'中華郵政宅配');
  for(const node of Object.values(nodes))node.value='';touched.clear();sandbox.fillMemberCheckout(profile());assert.equal(nodes.shippingMethod.value,'7-11 店到店');assert.equal(nodes.deliveryDetail.value,profile().deliveryDetail);assert.equal(nodes.recipientName.value,profile().recipientName);
});

test('switching delivery methods preserves legacy home and both independent pickup destinations',async()=>{
  const db=await database();await ensureMembers(db);
  db.sqlite.prepare("UPDATE member_profiles SET shippingMethod='中華郵政宅配',deliveryDetail='新北市樹林區測試路1號' WHERE member_id='a'").run();
  const values={...profile(),destinations:{'全家店到店':'全家測試店 023721'}};
  assert.equal((await save(ctx(db,'a',values))).status,200);
  const result=await memberProfile(db,{id:'a'});
  assert.equal(result.destinations['中華郵政宅配'],'新北市樹林區測試路1號');
  assert.equal(result.destinations['全家店到店'],'全家測試店 023721');
  assert.equal(result.destinations['7-11 店到店'],values.deliveryDetail);
  for(const shippingMethod of ['全家店到店','7-11 店到店']){
    assert.equal((await save(ctx(db,'a',{...values,shippingMethod,deliveryDetail:'新北市樹林區測試路1號'}))).status,400);
  }
  assert.equal(globalThis.OmarAddress.formatted('中華郵政宅配','999 新北市樹林區測試路1號'),'238 新北市樹林區測試路1號');
  db.sqlite.close();
});
