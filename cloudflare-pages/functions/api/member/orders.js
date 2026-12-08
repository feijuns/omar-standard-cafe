import { ensureMembers, getMember, json } from '../../../lib/members.js';
import { ensureBindings, historyForMember } from '../../../lib/member-bindings.js';
import {ensureProgress,progressForOrders} from '../../../lib/order-progress.js';

export async function onRequestGet({request,env}) {
  try {
    await ensureMembers(env.DB);
    const member = await getMember(request,env.DB);
    if (!member) return json({error:'請先使用 LINE 登入。'},401);
    const result = await env.DB.prepare(`SELECT orders.* FROM orders
      JOIN member_orders ON member_orders.order_id = orders.id
      WHERE member_orders.member_id = ? ORDER BY orders.created_at DESC LIMIT 100`).bind(member.id).all();
    const items = await env.DB.prepare(`SELECT order_items.* FROM order_items
      JOIN member_orders ON member_orders.order_id = order_items.order_id
      WHERE member_orders.member_id = ? AND order_items.order_id IN (
        SELECT orders.id FROM orders JOIN member_orders ON member_orders.order_id = orders.id
        WHERE member_orders.member_id = ? ORDER BY orders.created_at DESC LIMIT 100)
      ORDER BY order_items.id`).bind(member.id,member.id).all();
    const nativeOrders=(result.results || []).map(order=>({
      id:order.id,createdAt:order.created_at,customerName:order.customer_name,
      recipientName:order.recipient_name || order.customer_name,
      shippingMethod:order.shipping_method,paymentMethod:order.payment_method,
      subtotal:order.subtotal,shippingFee:order.shipping_fee,total:order.total,
      note:order.note || '',
      items:(items.results || []).filter(item=>item.order_id===order.id).map(item=>({...(item.product_id?{productId:item.product_id}:{}),...(item.variant_id?{variantId:item.variant_id}:{}),name:item.product_name,variant:item.variant,quantity:item.quantity,unitPrice:item.unit_price,lineTotal:item.line_total})),
    }));
    await ensureBindings(env.DB);
    await ensureProgress(env.DB);
    return json({ok:true,orders:await progressForOrders(env.DB,await historyForMember(env.DB,member.id,nativeOrders))});
  } catch { return json({error:'暫時無法讀取訂單，請稍後重試。'},503); }
}
