import { hash } from './members.js';

// A separate server-to-server credential; the raw key is kept in the hub's secrets.
const DEFAULT_CONNECTION_HASH = 'c6f44e9b97e49c83bd9e936a0adc1876cca7721c89e8e52ffa550611d52c6780';
export async function bindingAdmin(request, env) {
  const token = request.headers.get('x-member-admin-token') || '';
  return Boolean(token) && await hash(token) === String(env.MEMBER_ADMIN_TOKEN_SHA256 || DEFAULT_CONNECTION_HASH);
}

export async function ensureBindings(db) {
  await db.batch([
    db.prepare('CREATE TABLE IF NOT EXISTS member_customer_bindings (member_id TEXT PRIMARY KEY, customer_id TEXT NOT NULL UNIQUE, customer_code TEXT NOT NULL, customer_name TEXT NOT NULL, revision TEXT NOT NULL, linked_at TEXT NOT NULL, linked_by TEXT NOT NULL, reason TEXT NOT NULL)'),
    db.prepare('CREATE TABLE IF NOT EXISTS member_history_orders (customer_id TEXT NOT NULL, order_id TEXT NOT NULL, external_order_id TEXT NOT NULL, source TEXT NOT NULL, payload TEXT NOT NULL, PRIMARY KEY(customer_id,order_id))'),
    db.prepare('CREATE TABLE IF NOT EXISTS member_binding_audit (id TEXT PRIMARY KEY, member_id TEXT NOT NULL, customer_id TEXT NOT NULL, action TEXT NOT NULL, actor TEXT NOT NULL, reason TEXT NOT NULL, created_at TEXT NOT NULL, order_count INTEGER NOT NULL)'),
  ]);
}

const text = (v,n=160) => String(v ?? '').trim().slice(0,n);
const amount = v => Math.max(0,Math.round(Number(v)||0));
export function publicHistoryOrder(raw) {
  const id=text(raw.id,80),createdAt=text(raw.createdAt,40);
  if(!id || !Number.isFinite(Date.parse(createdAt)) || !Array.isArray(raw.items) || !raw.items.length || raw.items.length>200) throw new Error('invalid receipt');
  const items=raw.items.map(item=>({name:text(item.name),variant:text(item.variant)||'未指定',quantity:Math.max(1,Math.min(9999,Math.round(Number(item.quantity)||1))),unitPrice:amount(item.unitPrice),lineTotal:amount(item.lineTotal)}));
  if(items.some(item=>!item.name))throw new Error('invalid receipt');
  // Explicit allowlist: never copy CRM notes, phone, address, email or tags.
  return {id,createdAt,recipientName:text(raw.recipientName,80),shippingMethod:text(raw.shippingMethod,80),paymentMethod:text(raw.paymentMethod,80),subtotal:amount(raw.subtotal),shippingFee:amount(raw.shippingFee),total:amount(raw.total),note:'',items,source:text(raw.source,20),externalOrderId:text(raw.externalOrderId,120),historical:true};
}

export async function historyForMember(db,memberId,nativeOrders) {
  const archived=await db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='deleted_orders'").first();
  const result=await db.prepare(`SELECT h.payload FROM member_history_orders h JOIN member_customer_bindings b ON b.customer_id=h.customer_id
    WHERE b.member_id=? AND NOT EXISTS (SELECT 1 FROM member_orders mo WHERE h.source='online' AND mo.order_id=h.external_order_id)
    ${archived ? "AND NOT EXISTS (SELECT 1 FROM deleted_orders d WHERE h.source='online' AND d.id=h.external_order_id)" : ''}
    ORDER BY json_extract(h.payload,'$.createdAt') DESC LIMIT 100`).bind(memberId).all();
  return [...nativeOrders,...(result.results||[]).map(row=>JSON.parse(row.payload))].sort((a,b)=>Date.parse(b.createdAt)-Date.parse(a.createdAt)).slice(0,100);
}
