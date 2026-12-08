import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFile} from 'node:fs/promises';
import {memberDatabase} from './helpers/member-database.mjs';
import {onRequestGet as products} from '../cloudflare-pages/functions/api/products.js';
import {onRequestPost as checkout} from '../cloudflare-pages/functions/api/orders.js';

const origin='https://store.test';
const readCatalog=async db=>{
  const r=await products({env:{DB:db},request:new Request(origin+'/api/products')});
  assert.equal(r.status,200);return r.json();
};
test('full catalog preserves all bean IDs, status override and renamed product identity',async()=>{
  const db=await memberDatabase();try{
    const a=await readCatalog(db);
    assert.equal(a.schema,'omar-product-catalog-v1');
    assert.equal(a.items.length,26);
    assert.equal(new Set(a.items.map(p=>p.product_id)).size,26);
    assert.deepEqual(a.hidden.sort(),['bean-01','bean-07','bean-11']);
    db.sqlite.prepare('INSERT INTO product_availability VALUES (?,?)').run('bean-11',1);
    db.sqlite.prepare('INSERT INTO product_edits (id,details) VALUES (?,?)').run('bean-11',JSON.stringify({name:'Review renamed bean',halfPoundPrice:600}));
    const b=await readCatalog(db),p=b.items.find(x=>x.product_id==='bean-11');
    assert.equal(p.listed,true);assert.equal(p.name_zh,'Review renamed bean');
    assert.equal(p.variants.find(x=>x.variant_id==='bean227').price,600);
    assert.notEqual(a.revision,b.revision);
  }finally{db.sqlite.close();}
});
test('real checkout saves the variant ID and rejects a later hidden item without modifying existing orders',async()=>{
  const db=await memberDatabase();try{
    const p=(await readCatalog(db)).items.find(x=>x.product_id==='bean-10');
    const v=p.variants.find(x=>x.variant_id==='bean227');
    const body={customer:{name:'Test customer',phone:'0912345678'},recipient:{name:'Test recipient',phone:'0912345678'},shippingMethod:'中華郵政宅配',deliveryDetail:'桃園市楊梅區測試路1號',paymentMethod:'LINE PAY',items:[{productId:p.product_id,variantId:v.variant_id,name:p.name_zh,variant:v.label,quantity:1,price:v.price}]};
    const submit=key=>checkout({env:{DB:db},request:new Request(origin+'/api/orders',{method:'POST',headers:{origin,'content-type':'application/json','idempotency-key':key},body:JSON.stringify(body)})});
    const first=await submit('test-catalog-order-0001');assert.equal(first.status,200);
    const id=(await first.json()).orderId;
    const get=()=>db.sqlite.prepare('SELECT * FROM order_items WHERE order_id=?').get(id);
    const old=get();assert.equal(old.product_id,p.product_id);assert.equal(old.variant_id,v.variant_id);
    db.sqlite.prepare('INSERT INTO product_availability VALUES (?,?)').run(p.product_id,0);
    const replay=await submit('test-catalog-order-0001');assert.equal(replay.status,200);
    const blocked=await submit('test-catalog-order-0002');assert.equal(blocked.status,409);
    assert.deepEqual(get(),old);
  }finally{db.sqlite.close();}
});
test('one-time migration retains old active and archived order snapshots',async()=>{
  const db=new DatabaseSync(':memory:');try{
    const schema=await readFile(new URL('../cloudflare-pages/schema.sql',import.meta.url),'utf8');
    db.exec(schema.replace('  variant_id TEXT,\n',''));
    db.exec("INSERT INTO orders (id,created_at,customer_name,customer_phone,shipping_method,delivery_detail,payment_method,subtotal,shipping_fee,total) VALUES ('legacy','2026-12-01','Test customer','0912345678','Pickup','Test','Cash',560,0,560)");
    db.exec("INSERT INTO order_items (order_id,product_id,product_name,variant,quantity,unit_price,line_total) VALUES ('legacy','bean-11','Old name','old label',1,560,560)");
    db.exec('CREATE TABLE deleted_order_items AS SELECT * FROM order_items');
    const migration=await readFile(new URL('../migrations/omar-catalog-variant-candidate.sql',import.meta.url),'utf8');
    db.exec(migration);
    for(const table of ['order_items','deleted_order_items']){
      const row=db.prepare('SELECT * FROM '+table).get();
      assert.equal(row.product_name,'Old name');assert.equal(row.unit_price,560);
      assert.equal(row.variant_id,null);assert.equal(row.product_id,'bean-11');
    }
  }finally{db.close();}
});
