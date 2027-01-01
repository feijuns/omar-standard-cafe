// Reference implementation. No network access, no production writes.
const label = ['\u5496\u5561\u8c46 / 227\u514b','\u5496\u5561\u8c46 / 114\u514b','\u6ffe\u639b / \u55ae\u5305','\u6ffe\u639b / \u888b\u88dd10\u5165','\u6ffe\u639b / \u76d2\u88dd10\u5165'];
const bag='\u888b / \u7d9c\u5408\u6ffe\u639b',box='\u76d2 / \u7d9c\u5408\u6ffe\u639b';
export const ASSORTED = [{id:'assorted-drip-10',name:'\u7d9c\u5408\u6ffe\u639b10\u5165',variants:[{id:'assorted10Bag',label:bag,price:380},{id:'assorted10Box',label:box,price:400}]},{id:'assorted-drip-32',name:'\u7d9c\u5408\u6ffe\u639b32\u5165',variants:[{id:'assorted32Bag',label:bag,price:1000}]}];
const editable=['hubKey','review','categoryZh','name','englishName','tastingNotes','recommendation','infoZh','infoEn','halfPoundPrice','dripPrice'];
export class CatalogConflict extends Error {}
const fail = message => {throw new CatalogConflict(message)};
function uniqueRows(rows,key,allowed){const map=new Map();for(const row of rows){if(!allowed.has(row[key])||map.has(row[key]))fail('Unknown or duplicate '+key);map.set(row[key],row);}return map;}
function priceOK(p){return Number.isSafeInteger(p)&&p>0&&p<=99999;}
export function buildCatalog(seed,availability=[],edits=[],defaults=['bean-01','bean-07','bean-11']){
  if(!Array.isArray(seed)||!seed.length)fail('Empty catalog');
  const ids=new Set(seed.map(p=>p.id));if(ids.size!==seed.length||[...ids].some(id=>typeof id!=='string'||!id||ASSORTED.some(p=>p.id===id)))fail('Invalid seed ID');
  const states=uniqueRows(availability,'product_id',ids),changes=uniqueRows(edits,'id',ids),hidden=[],legacyEdits={},guards={};
  const items=seed.map(base=>{
    const id=base.id, row=states.get(id), edit=changes.get(id), defaultListed=defaults.includes(id)?0:1;
    if(row&&row.listed!==0&&row.listed!==1)fail('Invalid listed');
    const listed=Boolean(row?row.listed:defaultListed);
    const patch=edit?JSON.parse(edit.details):{};
    if(!patch||typeof patch!=='object'||Array.isArray(patch)||Object.keys(patch).some(k=>!editable.includes(k)))fail('Invalid edit');
    const p={...base,...patch};if(!p.name||typeof p.name!=='string'||!priceOK(p.halfPoundPrice)||!priceOK(p.dripPrice))fail('Invalid product');
    if(edit)legacyEdits[id]={...patch,...(edit.has_image?{image:'/api/products?image='+id}:{})};
    if(!listed)hidden.push(id);
    guards[id]={id,defaultListed,details:edit?edit.details:null};
    const prices=[p.halfPoundPrice,Math.round(p.halfPoundPrice/2),p.dripPrice,p.dripPrice*10,p.dripPrice*10+20];
    const codes=['bean227','bean114','dripSingle','dripBag10','dripBox10'];
    return {...p,...(edit?.has_image?{image:'/api/products?image='+id}:{}),product_id:id,name_zh:p.name,name_en:p.englishName||'',listed,availability_managed:true,price_227g:p.halfPoundPrice,price_drip:p.dripPrice,variants:codes.map((variant_id,i)=>({variant_id,label:label[i],price:prices[i],sku:id+':'+variant_id,sold_out:Boolean(p.soldOut)}))};
  });
  for(const p of ASSORTED)items.push({id:p.id,product_id:p.id,name:p.name,name_zh:p.name,listed:true,availability_managed:false,variants:p.variants.map(v=>({variant_id:v.id,label:v.label,price:v.price,sku:p.id+':'+v.id,sold_out:false}))});
  return {hidden,edits:legacyEdits,items,guards};
}
export async function publicCatalog(catalog){const {hidden,edits,items}=catalog;const bytes=new TextEncoder().encode(JSON.stringify({hidden,edits,items}));const revision=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),x=>x.toString(16).padStart(2,'0')).join('');return {schema:'omar-product-catalog-v1',revision,hidden,edits,items};}
// The old request accepts variant text. New clients should send variantId as well.
// Validate before writing. Preserve the existing idempotency payload hash by adding
// variantId only after the original replay check.
export function validateNewOrder(input,order,catalog){
  const raw=input?.items;if(!Array.isArray(raw)||!raw.length||raw.length>80||raw.length!==order.items.length)fail('Invalid order lines');
  const byId=new Map(catalog.items.map(p=>[p.product_id,p])),guards=new Map();
  for(let i=0;i<raw.length;i++){
    const r=raw[i],item=order.items[i],p=byId.get(item.productId);
    if(!r||typeof r!=='object')fail('Invalid order item');
    if(!p||!p.listed||r.productId!==item.productId||r.name!==p.name||item.name!==p.name)fail('Invalid, hidden or renamed product');
    const v=p.variants.find(v=>v.label===item.variant);
    if(!v||v.sold_out||r.variant!==v.label||(r.variantId!=null&&r.variantId!==v.variant_id)||!Number.isSafeInteger(r.price)||r.price!==v.price||item.unitPrice!==v.price||!Number.isSafeInteger(r.quantity)||r.quantity<1||r.quantity>99||item.quantity!==r.quantity||item.lineTotal!==v.price*r.quantity)fail('Invalid variant, price or quantity');
    item.variantId=v.variant_id;if(p.availability_managed)guards.set(p.product_id,catalog.guards[p.product_id]);
  }
  return [...guards.values()];
}
// First statement in the existing atomic D1 order batch. A mismatched status or
// metadata causes a NOT NULL violation on payload_hash and aborts the batch.
// One JSON parameter avoids the per-statement bind-variable limit.
export const GUARDED_SUBMISSION_SQL=`INSERT INTO order_submissions (key_hash,payload_hash,member_id,order_id,created_at)
VALUES (?, CASE WHEN NOT EXISTS (
 SELECT 1 FROM json_each(?) AS g
 WHERE COALESCE((SELECT listed FROM product_availability WHERE product_id=json_extract(g.value,'$.id')),json_extract(g.value,'$.defaultListed')) != 1
 OR (SELECT details FROM product_edits WHERE id=json_extract(g.value,'$.id')) IS NOT json_extract(g.value,'$.details')
) THEN ? ELSE NULL END, ?, ?, ?)`;
export const isGuardConflict=e=>String(e?.message||e).includes('order_submissions.payload_hash');
// Consumer state: invalid/failed snapshots never become fresh; keep last good
// catalog for internal viewing only. Checkout is blocked unless revalidated.
export function acceptSnapshot(previous,payload,requiredIds=[]){
  if(payload?.schema!=='omar-product-catalog-v1'||typeof payload.revision!=='string'||!/^([a-f0-9]{64})$/.test(payload.revision)||!Array.isArray(payload.items)||!payload.items.length)fail('Invalid snapshot');
  const ids=new Set();for(const p of payload.items){if(typeof p.product_id!=='string'||!p.product_id||ids.has(p.product_id)||typeof p.listed!=='boolean'||typeof p.name_zh!=='string'||!Array.isArray(p.variants)||!p.variants.length)fail('Invalid product row');ids.add(p.product_id);const variants=new Set();for(const v of p.variants){if(typeof v.variant_id!=='string'||!v.variant_id||variants.has(v.variant_id)||!Number.isSafeInteger(v.price)||v.price<=0)fail('Invalid variant row');variants.add(v.variant_id);}}
  if(requiredIds.some(id=>!ids.has(id))||previous?.snapshot?.items.some(p=>!ids.has(p.product_id)))fail('Incomplete snapshot; explicit archive required');
  return {fresh:true,snapshot:structuredClone(payload)};
}
export function markStale(previous){return {fresh:false,snapshot:previous?.snapshot??null};}
export function posOptions(state){return state?.fresh?state.snapshot.items.filter(p=>p.listed):[];}
// Never match on display name, sort order or array index. External ID mappings
// need explicit verification. Existing history is never touched here.
export function resolveExternal(rows,system,externalId){const found=rows.filter(r=>r.system===system&&r.external_id===externalId&&r.verified===true);if(found.length!==1)fail('Unverified or ambiguous external ID');return found[0].product_id;}

// Per-consumer sequencing: only the most recently issued request can refresh.
export function createSyncGate(requiredIds=[]){
  let request=0,state=markStale(null);
  return {begin(){state=markStale(state);return ++request;},
    complete(token,payload){if(token!==request)return false;try{state=acceptSnapshot(state,payload,requiredIds);return true;}catch{state=markStale(state);return false;}},
    fail(token){if(token===request)state=markStale(state);},
    state(){return structuredClone(state);}};
}
