import { ensureProgress, sendShipmentNotifications } from '../../../lib/order-progress.js';
const ADMIN_EMAIL = "feijuns@gmail.com";
// Deployment-safe fallback. Only the SHA-256 digest is stored in source, never
// the admin token itself, so a Pages redeploy cannot silently remove access.
const DEFAULT_ADMIN_TOKEN_SHA256 = "82fa3e6fe71af48f5d0e2789217748254424de1d953c72be504a9f0367a51782";

function json(data, init = {}) {
  return new Response(JSON.stringify(data), {
    ...init,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      ...(init.headers || {}),
    },
  });
}

async function sha256(value) {
  const bytes = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

function secureEqual(left, right) {
  if (left.length !== right.length) return false;
  let mismatch = 0;
  for (let index = 0; index < left.length; index += 1) {
    mismatch |= left.charCodeAt(index) ^ right.charCodeAt(index);
  }
  return mismatch === 0;
}

export async function isAdmin(request, env) {
  const allowedEmail = String(env.ADMIN_EMAIL || ADMIN_EMAIL).toLowerCase();
  const accessEmail = String(request.headers.get("cf-access-authenticated-user-email") || "").toLowerCase();
  if (accessEmail && accessEmail === allowedEmail) return true;

  const url = new URL(request.url);
  const token = request.headers.get("x-admin-token") || url.searchParams.get("token");
  if (!token) return false;

  const configuredToken = String(env.ADMIN_TOKEN || "");
  if (configuredToken && secureEqual(token, configuredToken)) return true;

  const configuredHash = String(env.ADMIN_TOKEN_SHA256 || DEFAULT_ADMIN_TOKEN_SHA256).toLowerCase();
  return secureEqual(await sha256(token), configuredHash);
}

function rowValue(value) {
  return value == null ? "" : String(value);
}

export async function onRequestGet(context) {
  try {
    if (!(await isAdmin(context.request, context.env))) {
      return json({ error: "沒有後台權限，請使用管理員專用入口重新進入。" }, { status: 401 });
    }
    if (!context.env.DB) throw new Error("Cloudflare D1 尚未設定，請確認 DB binding。");

    const archived = new URL(context.request.url).searchParams.get("view") === "deleted";
    if (archived) await ensureArchive(context.env.DB);
    await ensureProgress(context.env.DB);
    const orderTable = archived ? "deleted_orders" : "orders";
    const itemTable = archived ? "deleted_order_items" : "order_items";
    const result = await context.env.DB.prepare(`
      SELECT
        orders.id,
        orders.created_at, p.amount_paid, p.paid_at, p.is_shipped, p.shipped_at, p.synced_at, owner.edit_key,
        orders.customer_name,
        orders.customer_phone,
        orders.customer_email,
        orders.recipient_name,
        orders.recipient_phone,
        orders.shipping_method,
        orders.delivery_detail,
        orders.payment_method,
        orders.note,
        orders.subtotal,
        orders.shipping_fee,
        orders.total,
        ${archived ? "orders.deleted_at, orders.delete_reason," : ""}
        order_items.id AS order_item_id,
        order_items.product_id,
        order_items.variant_id,
        order_items.product_name,
        order_items.variant,
        order_items.quantity,
        order_items.unit_price,
        order_items.line_total
      FROM ${orderTable} AS orders
      LEFT JOIN member_order_progress p ON p.external_order_id=orders.id AND p.source='online'
      LEFT JOIN web_progress_owner owner ON owner.order_id=orders.id
      JOIN ${itemTable} AS order_items ON order_items.order_id = orders.id
      ORDER BY orders.created_at DESC, order_items.id ASC
      LIMIT 1000
    `).all();

    const rows = (result.results || []).map((row) => ({
      "訂單編號": rowValue(row.id),
      "訂單時間": rowValue(row.created_at),
      "訂購人姓名": rowValue(row.customer_name),
      "訂購人電話": rowValue(row.customer_phone),
      "訂購人 Email": rowValue(row.customer_email),
      "收件人姓名": rowValue(row.recipient_name || row.customer_name),
      "收件人電話": rowValue(row.recipient_phone || row.customer_phone),
      "商品名稱": rowValue(row.product_name),
      "商品編號": rowValue(row.product_id),
      "規格編號": rowValue(row.variant_id),
      "訂單明細編號": rowValue(row.order_item_id),
      "規格": rowValue(row.variant),
      "數量": rowValue(row.quantity),
      "單價": rowValue(row.unit_price),
      "金額": rowValue(row.line_total),
      "售出金額": rowValue(row.line_total),
      "配送方式": rowValue(row.shipping_method),
      "配送資料": rowValue(row.delivery_detail),
      "付款方式": rowValue(row.payment_method),
      "備註": rowValue(row.note),
      "商品小計": rowValue(row.subtotal),
      "運費": rowValue(row.shipping_fee),
      "訂單總計": rowValue(row.total),
      "發票號碼": "",
      "發票金額": "",
      "實收金額": rowValue(row.amount_paid),
      "收款日期": rowValue(row.paid_at),
      "出貨日期": rowValue(row.shipped_at),
      "官網管理進度": row.edit_key ? "是" : "否",
      progressVersion: (row.synced_at || "") + "|" + (row.edit_key || ""),
      "是否已出貨": row.is_shipped ? "是" : "否",
      ...(archived ? { "刪除時間": rowValue(row.deleted_at), "刪除原因": rowValue(row.delete_reason) } : {}),
    }));

    return json({ ok: true, rows });
  } catch (error) {
    console.error(error);
    return json({ error: error.message || "讀取訂單失敗" }, { status: 500 });
  }
}

// Keep the original tables as the active order source so existing CSV and
// integration readers also stop seeing removed orders. D1 batches are atomic.
async function ensureArchive(db) {
  await db.batch([
    db.prepare("CREATE TABLE IF NOT EXISTS deleted_orders AS SELECT orders.*, '' AS deleted_at, '' AS delete_reason FROM orders WHERE 0"),
    db.prepare("CREATE UNIQUE INDEX IF NOT EXISTS deleted_orders_id_idx ON deleted_orders(id)"),
    db.prepare("CREATE TABLE IF NOT EXISTS deleted_order_items AS SELECT * FROM order_items WHERE 0"),
    db.prepare("CREATE UNIQUE INDEX IF NOT EXISTS deleted_order_items_id_idx ON deleted_order_items(id)"),
    db.prepare("CREATE INDEX IF NOT EXISTS deleted_order_items_order_idx ON deleted_order_items(order_id)"),
  ]);
}

const orderColumns = "id, created_at, customer_name, customer_title, customer_phone, customer_email, customer_line, recipient_name, recipient_phone, shipping_method, delivery_detail, payment_method, note, subtotal, shipping_fee, total";
const itemColumns = "id, order_id, product_id, product_name, variant, quantity, unit_price, line_total, variant_id";

async function changeOrder(context, restore) {
  try {
    if (!(await isAdmin(context.request, context.env))) {
      return json({ error: "沒有後台權限，請使用管理員專用入口重新進入。" }, { status: 401 });
    }
    const origin = context.request.headers.get("origin");
    if (origin && origin !== new URL(context.request.url).origin) {
      return json({ error: "請從管理後台操作訂單。" }, { status: 403 });
    }
    let input;
    try { input = await context.request.json(); }
    catch { return json({ error: "請提供正確的訂單資料。" }, { status: 400 }); }
    const id = typeof input?.orderId === "string" ? input.orderId.trim() : "";
    if (!/^OSC-[A-Za-z0-9-]{1,76}$/.test(id)) {
      return json({ error: "請提供正確的訂單編號。" }, { status: 400 });
    }
    const reason = typeof input.reason === "string" ? input.reason.trim().slice(0, 500) : "";
    if (!restore && !reason) return json({ error: "請填寫刪除原因。" }, { status: 400 });
    const db = context.env.DB;
    if (!db) throw new Error("Cloudflare D1 尚未設定，請確認 DB binding。");
    await ensureArchive(db);
    const table = restore ? "deleted_orders" : "orders";
    const existing = await db.prepare(`SELECT id FROM ${table} WHERE id = ?`).bind(id).first();
    if (!existing) return json({ error: restore ? "找不到可復原的訂單，請重新整理。" : "找不到此訂單，可能已刪除，請重新整理。" }, { status: 404 });
    if (restore) {
      await db.batch([
        db.prepare(`INSERT INTO orders (${orderColumns}) SELECT ${orderColumns} FROM deleted_orders WHERE id = ?`).bind(id),
        db.prepare(`INSERT INTO order_items (${itemColumns}) SELECT ${itemColumns} FROM deleted_order_items WHERE order_id = ? AND EXISTS (SELECT 1 FROM orders WHERE id = ?)`).bind(id, id),
        db.prepare("DELETE FROM deleted_order_items WHERE order_id = ? AND EXISTS (SELECT 1 FROM orders WHERE id = ?)").bind(id, id),
        db.prepare("DELETE FROM deleted_orders WHERE id = ? AND EXISTS (SELECT 1 FROM orders WHERE id = ?)").bind(id, id),
      ]);
    } else {
      await db.batch([
        db.prepare(`INSERT INTO deleted_orders (${orderColumns}, deleted_at, delete_reason) SELECT ${orderColumns}, ?, ? FROM orders WHERE id = ?`).bind(new Date().toISOString(), reason, id),
        db.prepare(`INSERT INTO deleted_order_items (${itemColumns}) SELECT ${itemColumns} FROM order_items WHERE order_id = ? AND EXISTS (SELECT 1 FROM deleted_orders WHERE id = ?)`).bind(id, id),
        db.prepare("DELETE FROM order_items WHERE order_id = ? AND EXISTS (SELECT 1 FROM deleted_orders WHERE id = ?)").bind(id, id),
        db.prepare("DELETE FROM orders WHERE id = ? AND EXISTS (SELECT 1 FROM deleted_orders WHERE id = ?)").bind(id, id),
      ]);
    }
    return json({ ok: true, orderId: id, restored: restore });
  } catch (error) {
    console.error(error);
    return json({ error: "訂單操作失敗，請重新整理確認狀態後再試。" }, { status: 500 });
  }
}

export const onRequestDelete = (context) => changeOrder(context, false);
export const onRequestPatch = (context) => changeOrder(context, true);

export async function onRequestPut(context) {
  const {request,env}=context;
  if (!await isAdmin(request,env)) return json({error:"需要後台權限"},{status:401});
  if (request.headers.get("origin") !== new URL(request.url).origin) return json({error:"請從管理後台操作"},{status:403});
  const data = await request.json().catch(()=>null);
  if (!data || typeof data.orderId !== "string" || typeof data.version !== "string" ||
      !Number.isSafeInteger(data.amountPaid) || data.amountPaid < 0 || typeof data.shipped !== "boolean")
    return json({error:"請確認實收金額與出貨狀態"},{status:400});
  const validDate = value => value === "" || (typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    Number.isFinite(Date.parse(value)) && new Date(value).toISOString().startsWith(value));
  if (!validDate(data.paidAt) || !validDate(data.shippedAt) || (!data.shipped && data.shippedAt))
    return json({error:"請確認收款與出貨日期"},{status:400});
  const db=env.DB, id=data.orderId, key=crypto.randomUUID(), now=new Date().toISOString();
  const today=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Taipei',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(now));
  if(data.shipped && !data.shippedAt)data.shippedAt=today;
  if(data.amountPaid>0 && !data.paidAt)data.paidAt=today;
  await ensureProgress(db);
  const result=await db.batch([
    db.prepare(`INSERT INTO web_progress_owner(order_id,edit_key)
      SELECT o.id,? FROM orders o LEFT JOIN member_order_progress p ON p.source='online' AND p.external_order_id=o.id
      WHERE o.id=? AND (COALESCE(p.synced_at,'')||'|'||COALESCE((SELECT edit_key FROM web_progress_owner WHERE order_id=o.id),''))=? AND COALESCE(p.is_deleted,0)=0
      ON CONFLICT(order_id) DO UPDATE SET edit_key=excluded.edit_key`).bind(key,id,data.version),
    db.prepare(`INSERT INTO member_order_progress
      (hub_order_id,source,external_order_id,revision,total,amount_paid,paid_at,is_shipped,shipped_at,shipping_method,is_deleted,updated_at,synced_at)
      SELECT COALESCE(p.hub_order_id,'WEB-'||o.id),'online',o.id,0,COALESCE(p.total,o.total),?,?,?,?,o.shipping_method,0,?,?
      FROM orders o JOIN web_progress_owner a ON a.order_id=o.id LEFT JOIN member_order_progress p ON p.external_order_id=o.id AND p.source='online'
      WHERE o.id=? AND a.edit_key=? ON CONFLICT(hub_order_id) DO UPDATE SET amount_paid=excluded.amount_paid,paid_at=excluded.paid_at,
      is_shipped=excluded.is_shipped,shipped_at=excluded.shipped_at,updated_at=excluded.updated_at,synced_at=excluded.synced_at`)
      .bind(data.amountPaid,data.paidAt,Number(data.shipped),data.shippedAt,now,now,id,key),
    db.prepare(`INSERT OR IGNORE INTO member_shipment_notifications(hub_order_id,member_id,retry_key,state,updated_at)
      SELECT p.hub_order_id,m.member_id,?,'pending',? FROM web_progress_owner a JOIN member_orders m ON m.order_id=a.order_id
      JOIN member_order_progress p ON p.source='online' AND p.external_order_id=a.order_id
      WHERE a.order_id=? AND a.edit_key=? AND p.is_shipped=1
      ON CONFLICT(hub_order_id,member_id) DO UPDATE SET state='pending',updated_at=excluded.updated_at
      WHERE member_shipment_notifications.state='cancelled'`).bind(crypto.randomUUID(),now,id,key),
    db.prepare(`UPDATE member_shipment_notifications SET state='cancelled',updated_at=? WHERE state IN ('pending','failed','not_friend','unavailable')
      AND hub_order_id IN (SELECT p.hub_order_id FROM member_order_progress p JOIN web_progress_owner a ON a.order_id=p.external_order_id
      WHERE p.source='online' AND a.order_id=? AND a.edit_key=? AND p.is_shipped=0)`).bind(now,id,key)
  ]);
  const changes=result[0].meta?.changes ?? result[0].changes;
  if (changes && data.shipped && context.waitUntil) context.waitUntil(sendShipmentNotifications(db,env));
  return changes ? json({ok:true}) : json({error:"訂單已有更新，請重新整理後再修改"},{status:409});
}
