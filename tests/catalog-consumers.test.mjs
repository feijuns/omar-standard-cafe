import test from 'node:test';
import assert from 'node:assert/strict';
import {memberDatabase} from './helpers/member-database.mjs';
import {onRequestGet,onRequestOptions} from '../cloudflare-pages/functions/api/products.js';
import {posCatalogBindings,resolvePosVariant} from '../cloudflare-pages/lib/catalog-consumers.js';
const url='https://store.test/api/products';
const pos='https://omar-standard-pos.pages.dev';
const hub='https://omar-standard-hub.feijun-yingh-2091.chatgpt.site';
const req=(origin,method='GET',extra={})=>new Request(url,{method,headers:{...(origin?{Origin:origin}:{}),...extra}});
test('catalog CORS is exact-origin read-only and never credentialed',async()=>{
  const db=await memberDatabase();try{
    for(const origin of [pos,hub,'https://untrusted.example',null,pos+'.evil.example']){
      const r=await onRequestGet({env:{DB:db},request:req(origin)});
      assert.equal(r.status,200);
      assert.equal(r.headers.get('access-control-allow-origin'),[pos,hub].includes(origin)?origin:null);
      assert.equal(r.headers.get('access-control-allow-credentials'),null);
      assert.match(r.headers.get('vary'),/Origin/);
      assert.equal(r.headers.get('cache-control'),'no-store');
    }
  }finally{db.sqlite.close();}
});
test('CORS preflight permits only approved GET with safe headers',()=>{
  for(const origin of [pos,hub]){
    const r=onRequestOptions({request:req(origin,'OPTIONS',{'Access-Control-Request-Method':'GET','Access-Control-Request-Headers':'cache-control, accept'})});
    assert.equal(r.status,204);assert.equal(r.headers.get('access-control-allow-origin'),origin);
  }
  for(const [origin,method,header] of [[pos,'POST',''],[hub,'GET','authorization'],['https://evil.example','GET',''],[pos,'DELETE','']]){
    const r=onRequestOptions({request:req(origin,'OPTIONS',{'Access-Control-Request-Method':method,'Access-Control-Request-Headers':header})});
    assert.equal(r.status,403);assert.equal(r.headers.get('access-control-allow-origin'),null);
  }
});
test('catalog failure is readable only from approved browser origins',async()=>{
  const r=await onRequestGet({env:{DB:{prepare(){throw Error('offline')}}},request:req(pos)});
  assert.equal(r.status,503);assert.equal(r.headers.get('access-control-allow-origin'),pos);
});
test('audited POS seed bindings refer to real catalog IDs and variants, not names',async()=>{
  const db=await memberDatabase();try{
    const get=async()=> (await onRequestGet({env:{DB:db},request:req(pos)})).json();
    const a=await get(), b=a.pos_bindings;
    assert.equal(b.schema,'omar-pos-bindings-v1');assert.equal(b.scope,'deployed-default-beans-only');
    assert.equal(b.beans.length,24);assert.equal(new Set(b.beans.map(x=>x.pos_bean_id)).size,24);assert.equal(b.variants.length,75);
    for(const row of b.variants)assert.ok(a.items.find(p=>p.product_id===row.product_id)?.variants.some(v=>v.variant_id===row.variant_id));
    assert.deepEqual(resolvePosVariant(b,'bean_88d7f744cc3d','咖啡豆','包/227克'),{product_id:'bean-11',variant_id:'bean227'});
    assert.equal(resolvePosVariant(b,'unmapped','咖啡豆','包/227克'),null);
    assert.equal(resolvePosVariant(b,'bean_88d7f744cc3d','手沖','手沖'),null);
    assert.deepEqual(resolvePosVariant(b,'bean_47b86a028694','濾掛','袋/綜合濾掛32入'),{product_id:'assorted-drip-32',variant_id:'assorted32Bag'});
    db.sqlite.prepare('INSERT INTO product_availability VALUES (?,?)').run('bean-11',1);
    db.sqlite.prepare('INSERT INTO product_edits (id,details) VALUES (?,?)').run('bean-11',JSON.stringify({name:'Renamed test bean',halfPoundPrice:600}));
    const next=await get();assert.deepEqual(next.pos_bindings,b);assert.notEqual(next.revision,a.revision);
    const product=next.items.find(p=>p.product_id==='bean-11');assert.equal(product.listed,true);assert.equal(product.name_zh,'Renamed test bean');
  }finally{db.sqlite.close();}
});
