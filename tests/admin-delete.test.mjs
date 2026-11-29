import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import vm from 'node:vm';

const source = await readFile(new URL('../cloudflare-pages/functions/api/admin/orders.js', import.meta.url), 'utf8');
const api = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
const schema = await readFile(new URL('../cloudflare-pages/schema.sql', import.meta.url), 'utf8');
const id = 'OSC-202611290001-TEST0001';

export function database() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('PRAGMA foreign_keys=ON');
  sqlite.exec(schema);
  sqlite.prepare(`INSERT INTO orders (id,created_at,customer_name,customer_phone,shipping_method,delivery_detail,payment_method,subtotal,shipping_fee,total) VALUES (?,?,?,?,?,?,?,?,?,?)`).run(id, '2026-11-29T00:00:00Z', '測試顧客', '0900000000', '中華郵政宅配', '測試地址', 'LINE PAY', 840, 60, 900);
  const insert = sqlite.prepare('INSERT INTO order_items (order_id,product_name,variant,quantity,unit_price,line_total) VALUES (?,?,?,?,?,?)');
  insert.run(id, '測試豆款一', '227克', 1, 560, 560);
  insert.run(id, '測試豆款二', '114克', 1, 280, 280);
  const db = {
    sqlite,
    failOn: '',
    prepare(sql) {
      let params = [];
      return {
        bind(...values) { params = values; return this; },
        async all() { return { results: sqlite.prepare(sql).all(...params) }; },
        async first() { return sqlite.prepare(sql).get(...params) ?? null; },
        async run() {
          if (db.failOn && sql.includes(db.failOn)) throw new Error('injected database failure');
          const result = sqlite.prepare(sql).run(...params);
          return { success: true, meta: { changes: result.changes } };
        },
      };
    },
    async batch(statements) {
      sqlite.exec('BEGIN');
      try {
        const result = [];
        for (const statement of statements) result.push(await statement.run());
        sqlite.exec('COMMIT');
        return result;
      } catch (error) { sqlite.exec('ROLLBACK'); throw error; }
    },
  };
  return db;
}

function context(db, method, body, extra = {}) {
  return {
    request: new Request('https://example.test/api/admin/orders', {
      method,
      headers: { 'x-admin-token': 'test-admin', 'content-type': 'application/json', ...extra },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
    env: { DB: db, ADMIN_TOKEN: 'test-admin' },
  };
}
const count = (db, table) => Number(db.sqlite.prepare(`SELECT COUNT(*) n FROM ${table}`).get().n);

test('delete archives the whole order; restore preserves every item and monetary total', async () => {
  const db = database();
  const original = db.sqlite.prepare('SELECT * FROM orders').all();
  const items = db.sqlite.prepare('SELECT * FROM order_items ORDER BY id').all();
  assert.equal((await api.onRequestDelete(context(db, 'DELETE', {orderId: id, reason: '重複訂購'}))).status, 200);
  assert.equal(count(db, 'orders'), 0);
  assert.equal(count(db, 'order_items'), 0);
  assert.equal(count(db, 'deleted_orders'), 1);
  assert.equal(count(db, 'deleted_order_items'), 2);
  const active = await api.onRequestGet(context(db, 'GET'));
  assert.deepEqual((await active.json()).rows, []);
  const archivedContext = context(db, 'GET');
  archivedContext.request = new Request('https://example.test/api/admin/orders?view=deleted', {headers: {'x-admin-token': 'test-admin'}});
  const archived = await (await api.onRequestGet(archivedContext)).json();
  assert.equal(archived.rows.length, 2);
  assert.equal(archived.rows[0]['刪除原因'], '重複訂購');
  assert.equal((await api.onRequestPatch(context(db, 'PATCH', {orderId: id}))).status, 200);
  assert.deepEqual(db.sqlite.prepare('SELECT * FROM orders').all(), original);
  assert.deepEqual(db.sqlite.prepare('SELECT * FROM order_items ORDER BY id').all(), items);
  assert.equal(count(db, 'deleted_orders'), 0);
  assert.equal(count(db, 'deleted_order_items'), 0);
  db.sqlite.close();
});

test('unauthorized delete and restore never touch the database', async () => {
  for (const [method, handler] of [['DELETE', api.onRequestDelete], ['PATCH', api.onRequestPatch]]) {
    const ctx = context(null, method, {orderId:id,reason:'duplicate'}, {'x-admin-token':'invalid'});
    assert.equal((await handler(ctx)).status, 401);
  }
});

test('cross-origin actions, invalid IDs, missing reason and nonexistent orders are rejected', async () => {
  const db = database();
  assert.equal((await api.onRequestDelete(context(db,'DELETE',{orderId:id,reason:'duplicate'}, {origin:'https://other.test'}))).status,403);
  assert.equal((await api.onRequestDelete(context(db,'DELETE',{orderId:"' OR 1=1--",reason:'duplicate'}))).status,400);
  assert.equal((await api.onRequestDelete(context(db,'DELETE',{orderId:id}))).status,400);
  assert.equal((await api.onRequestDelete(context(db,'DELETE',{orderId:'OSC-missing',reason:'duplicate'}))).status,404);
  assert.equal(count(db,'orders'),1);
  assert.equal(count(db,'order_items'),2);
  db.sqlite.close();
});

test('failed archive deletion rolls back all changes', async () => {
  const db = database();
  db.failOn = 'DELETE FROM orders';
  assert.equal((await api.onRequestDelete(context(db,'DELETE',{orderId:id,reason:'duplicate'}))).status,500);
  assert.equal(count(db,'orders'),1);
  assert.equal(count(db,'order_items'),2);
  assert.equal(count(db,'deleted_orders'),0);
  assert.equal(count(db,'deleted_order_items'),0);
  db.sqlite.close();
});

test('failed restore rolls back and keeps the deleted order recoverable', async () => {
  const db = database();
  await api.onRequestDelete(context(db,'DELETE',{orderId:id,reason:'duplicate'}));
  db.failOn = 'INSERT INTO order_items';
  assert.equal((await api.onRequestPatch(context(db,'PATCH',{orderId:id}))).status,500);
  assert.equal(count(db,'orders'),0);
  assert.equal(count(db,'order_items'),0);
  assert.equal(count(db,'deleted_orders'),1);
  assert.equal(count(db,'deleted_order_items'),2);
  db.sqlite.close();
});

test('repeated delete/restore does not duplicate orders or items', async () => {
  const db = database();
  await api.onRequestDelete(context(db,'DELETE',{orderId:id,reason:'duplicate'}));
  assert.equal((await api.onRequestDelete(context(db,'DELETE',{orderId:id,reason:'duplicate'}))).status,404);
  await api.onRequestPatch(context(db,'PATCH',{orderId:id}));
  assert.equal((await api.onRequestPatch(context(db,'PATCH',{orderId:id}))).status,404);
  assert.equal(count(db,'orders'),1);
  assert.equal(count(db,'order_items'),2);
  db.sqlite.close();
});

test('admin page JavaScript parses', async () => {
  const html = await readFile(new URL('../cloudflare-pages/admin.html',import.meta.url),'utf8');
  new vm.Script(html.match(/<script>([\s\S]*?)<\/script>/)[1]);
});
