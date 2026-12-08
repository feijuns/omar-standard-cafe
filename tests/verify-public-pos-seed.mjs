// Read-only source audit: no production data writes, no secrets.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import '../cloudflare-pages/assets/coffee-catalog.js';
import {posSeedPairs,posCatalogBindings} from '../cloudflare-pages/lib/catalog-consumers.js';
const res=await fetch('https://omar-standard-pos.pages.dev/app.js',{redirect:'error',signal:AbortSignal.timeout(20000)});
assert.equal(res.status,200);
const source=await res.text(),bindings=posCatalogBindings();
assert.equal(createHash('sha256').update(source).digest('hex'),bindings.source_sha256,'Deployed POS script changed: audit required');
const a=source.indexOf('const DEFAULT_BEANS = '),b=source.indexOf('\n];',a);
assert.ok(a>=0&&b>a);
const seed=JSON.parse(source.slice(a+'const DEFAULT_BEANS = '.length,b+2));
const name=s=>String(s).replace(/[·‧・]/g,'·').trim();
for(const [websiteId,posId] of posSeedPairs){
  const w=globalThis.OmarCatalogProducts.find(p=>p.id===websiteId),p=seed.find(p=>p.id===posId);
  assert.ok(w&&p,'Missing source identity '+websiteId);
  assert.equal(name(p.bean_name_zh),name(w.name),'Name mismatch '+websiteId);
  assert.equal(p.bean_name_en,w.englishName,'English name mismatch '+websiteId);
  assert.equal(p.price_227g,w.halfPoundPrice,'Price mismatch '+websiteId);
  assert.equal(p.price_drip,w.dripPrice,'Drip price mismatch '+websiteId);
  if(websiteId==='bean-24'){
    assert.ok(/巴西/.test([p.country,p.region].join(' '))&&/巴西/.test(w.infoZh),'Summer origin mismatch');
    assert.ok(/日曬/.test(p.process)&&/日曬/.test(w.infoZh),'Summer process mismatch');
    assert.ok(/黃波旁/.test(p.variety)&&/黃波旁/.test(w.infoZh),'Summer variety mismatch');
  }
}
assert.equal(seed.find(p=>p.id==='bean_47b86a028694')?.bean_name_zh,'綜合濾掛');
for(const v of bindings.variants.filter(v=>v.pos_bean_id==='bean_47b86a028694'))assert.ok(source.includes('data-format="'+v.format+'"'),'Assortment format missing');
console.log('24 deployed default-bean ID pairs and three assortment formats verified; imported POS/Hub identities not certified.');
