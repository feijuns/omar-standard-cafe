import {DatabaseSync} from 'node:sqlite';
import {readFile} from 'node:fs/promises';
import {ensureMembers,hash,SESSION_COOKIE} from '../../cloudflare-pages/lib/members.js';
export async function memberDatabase(){
  const sqlite=new DatabaseSync(':memory:');sqlite.exec(await readFile(new URL('../../cloudflare-pages/schema.sql',import.meta.url),'utf8'));
  const db={sqlite,prepare(sql){let args=[];return{bind(...values){args=values;return this},async first(){return sqlite.prepare(sql).get(...args)||null},async all(){return{results:sqlite.prepare(sql).all(...args)}},async run(){return sqlite.prepare(sql).run(...args)}}},async batch(statements){sqlite.exec('BEGIN');try{const results=[];for(const s of statements)results.push(await s.run());sqlite.exec('COMMIT');return results}catch(error){sqlite.exec('ROLLBACK');throw error}}};
  await ensureMembers(db);
  for(const id of ['a','b']){sqlite.prepare('INSERT INTO members VALUES (?,?,?,?,?)').run(id,'U'+id.repeat(32),'會員'+id,'2026-11-30','2026-11-30');sqlite.prepare('INSERT INTO member_sessions VALUES (?,?,?)').run(await hash(id.repeat(64)),id,Math.floor(Date.now()/1000)+3600);}
  sqlite.prepare(`INSERT INTO orders (id,created_at,customer_name,customer_phone,shipping_method,delivery_detail,payment_method,subtotal,shipping_fee,total) VALUES (?,?,?,?,?,?,?,?,?,?)`).run('OSC-test','2026-11-30','會員a','0912345678','中華郵政宅配','桃園市楊梅區測試路1號','轉帳',500,60,560);
  sqlite.prepare('INSERT INTO member_orders VALUES (?,?)').run('OSC-test','a');return db;
}
export const memberRequest=(id='a')=>new Request('https://store.test/api/member/orders',{headers:{cookie:`${SESSION_COOKIE}=${id.repeat(64)}`}});
