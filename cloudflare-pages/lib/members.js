import '../assets/taiwan-address.js';
export const SESSION_COOKIE = '__Host-omar-session';
export const STATE_COOKIE = '__Host-omar-line-state';
export const SESSION_SECONDS = 60 * 60 * 24 * 30;

export function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {status, headers: {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store', 'referrer-policy': 'no-referrer', ...headers,
  }});
}

export function randomToken() {
  return [...crypto.getRandomValues(new Uint8Array(32))].map(x => x.toString(16).padStart(2, '0')).join('');
}

export async function hash(value) {
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)))].map(x => x.toString(16).padStart(2, '0')).join('');
}

export function cookie(name, value, seconds) {
  return `${name}=${value}; Path=/; Max-Age=${seconds}; HttpOnly; Secure; SameSite=Lax`;
}

export function readCookie(request, name) {
  const entry = (request.headers.get('cookie') || '').split(';').map(x => x.trim()).find(x => x.startsWith(name + '='));
  const value = entry ? entry.slice(name.length + 1) : '';
  return /^[a-f0-9]{64}$/.test(value) ? value : '';
}

export function sameOrigin(request) {
  const origin = request.headers.get('origin');
  return origin === new URL(request.url).origin;
}

export function lineConfigured(env) {
  return Boolean(env.LINE_LOGIN_CHANNEL_ID && env.LINE_LOGIN_CHANNEL_SECRET);
}

export function callbackUrl(request, env) {
  const url = new URL(env.LINE_LOGIN_CALLBACK_URL || '/api/auth/line/callback', request.url);
  if (url.protocol !== 'https:' || url.origin !== new URL(request.url).origin || url.pathname !== '/api/auth/line/callback' || url.search || url.hash) {
    throw new Error('Invalid LINE callback configuration');
  }
  return url.href;
}

export async function ensureMembers(db) {
  if (!db) throw new Error('Database unavailable');
  await db.batch([
    db.prepare('CREATE TABLE IF NOT EXISTS members (id TEXT PRIMARY KEY, line_user_id TEXT NOT NULL UNIQUE, display_name TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)'),
    db.prepare('CREATE TABLE IF NOT EXISTS member_sessions (token_hash TEXT PRIMARY KEY, member_id TEXT NOT NULL, expires_at INTEGER NOT NULL)'),
    db.prepare('CREATE INDEX IF NOT EXISTS member_sessions_expiry_idx ON member_sessions(expires_at)'),
    db.prepare('CREATE TABLE IF NOT EXISTS member_login_states (state_hash TEXT PRIMARY KEY, verifier TEXT NOT NULL, nonce TEXT NOT NULL, expires_at INTEGER NOT NULL)'),
    db.prepare('CREATE TABLE IF NOT EXISTS member_orders (order_id TEXT PRIMARY KEY, member_id TEXT NOT NULL)'),
    db.prepare('CREATE INDEX IF NOT EXISTS member_orders_member_idx ON member_orders(member_id)'),
    db.prepare('CREATE TABLE IF NOT EXISTS order_submissions (key_hash TEXT PRIMARY KEY, payload_hash TEXT NOT NULL, member_id TEXT NOT NULL, order_id TEXT NOT NULL, created_at TEXT NOT NULL)'),
    db.prepare(`CREATE TABLE IF NOT EXISTS member_profiles (number INTEGER PRIMARY KEY AUTOINCREMENT, member_id TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL DEFAULT '', phone TEXT NOT NULL DEFAULT '', email TEXT NOT NULL DEFAULT '',
      recipientName TEXT NOT NULL DEFAULT '', recipientPhone TEXT NOT NULL DEFAULT '',
      shippingMethod TEXT NOT NULL DEFAULT '中華郵政宅配', deliveryDetail TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL DEFAULT '')`),
    db.prepare(`INSERT INTO member_profiles (member_id) SELECT id FROM members WHERE NOT EXISTS
      (SELECT 1 FROM member_profiles p WHERE p.member_id=members.id) ORDER BY created_at,id`),
    db.prepare('CREATE TABLE IF NOT EXISTS member_destinations (member_id TEXT NOT NULL,method TEXT NOT NULL,detail TEXT NOT NULL,PRIMARY KEY(member_id,method))'),
    db.prepare('CREATE TABLE IF NOT EXISTS member_login_returns (state_hash TEXT PRIMARY KEY, destination TEXT NOT NULL)'),
  ]);
}

export function memberCode(number) { return 'OSC-' + String(number).padStart(6,'0'); }

export async function memberProfile(db, member) {
  const row = await db.prepare('SELECT * FROM member_profiles WHERE member_id=?').bind(member.id).first();
  if (!row) throw new Error('Missing member profile');
  // Only an order explicitly linked to this signed-in member can seed a new profile.
  let needsConfirmation=false;
  if (!row.updated_at && !row.name && !row.phone && !row.deliveryDetail) {
    const draft=await db.prepare(`SELECT o.customer_name AS name,o.customer_phone AS phone,o.customer_email AS email,
      o.recipient_name AS recipientName,o.recipient_phone AS recipientPhone,o.shipping_method AS shippingMethod,o.delivery_detail AS deliveryDetail
      FROM member_orders m JOIN orders o ON o.id=m.order_id WHERE m.member_id=? ORDER BY o.created_at DESC,o.id DESC LIMIT 1`).bind(member.id).first();
    if(draft){Object.assign(row,draft);needsConfirmation=true;}
  }
  const saved=await db.prepare('SELECT method,detail FROM member_destinations WHERE member_id=?').bind(member.id).all();
  const destinations=Object.fromEntries([[row.shippingMethod,row.deliveryDetail],...saved.results.map(r=>[r.method,r.detail])]);
  for(const [method,detail] of Object.entries(destinations)){
    if(globalThis.OmarAddress.addressError(method,detail))destinations[method]='';
  }
  return {needsConfirmation,destinations,memberCode:memberCode(row.number),name:row.name,phone:row.phone,email:row.email,
    recipientName:row.recipientName,recipientPhone:row.recipientPhone,shippingMethod:row.shippingMethod,deliveryDetail:destinations[row.shippingMethod]};
}

export async function getMember(request, db) {
  const token = readCookie(request, SESSION_COOKIE);
  if (!token) return null;
  return db.prepare(`SELECT members.id, members.display_name FROM member_sessions
    JOIN members ON members.id = member_sessions.member_id
    WHERE token_hash = ? AND expires_at > ?`).bind(await hash(token), Math.floor(Date.now() / 1000)).first();
}

export function redirect(path, cookies = []) {
  const headers = new Headers({'location':path, 'cache-control':'no-store', 'referrer-policy':'no-referrer'});
  for (const value of cookies) headers.append('set-cookie', value);
  return new Response(null, {status:303, headers});
}
