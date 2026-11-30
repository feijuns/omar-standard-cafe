import { SESSION_COOKIE, STATE_COOKIE, SESSION_SECONDS, callbackUrl, cookie, ensureMembers, hash, lineConfigured, randomToken, readCookie, redirect } from '../../../../lib/members.js';

export async function onRequestGet({request, env}) {
  const clearState = cookie(STATE_COOKIE,'',0);
  const failed = () => redirect('/account?login=failed',[clearState]);
  if (!lineConfigured(env)) return redirect('/account?login=unavailable',[clearState]);
  try {
    const url = new URL(request.url), state = url.searchParams.get('state') || '';
    if (!state || state !== readCookie(request,STATE_COOKIE)) return failed();
    await ensureMembers(env.DB);
    const now = Math.floor(Date.now()/1000);
    // Claim the state exactly once before redeeming an authorization code.
    const login = await env.DB.prepare('DELETE FROM member_login_states WHERE state_hash = ? AND expires_at > ? RETURNING verifier, nonce').bind(await hash(state),now).first();
    if (!login || url.searchParams.has('error') || !url.searchParams.get('code')) return failed();
    const destination=await env.DB.prepare('DELETE FROM member_login_returns WHERE state_hash=? RETURNING destination').bind(await hash(state)).first();
    const tokenResponse = await fetch('https://api.line.me/oauth2/v2.1/token', {
      method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},
      body:new URLSearchParams({grant_type:'authorization_code',code:url.searchParams.get('code'),redirect_uri:callbackUrl(request,env),client_id:String(env.LINE_LOGIN_CHANNEL_ID),client_secret:String(env.LINE_LOGIN_CHANNEL_SECRET),code_verifier:login.verifier}),
    });
    if (!tokenResponse.ok) return failed();
    const tokens = await tokenResponse.json();
    if (!tokens.id_token) return failed();
    const verification = await fetch('https://api.line.me/oauth2/v2.1/verify',{
      method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},
      body:new URLSearchParams({id_token:tokens.id_token,client_id:String(env.LINE_LOGIN_CHANNEL_ID),nonce:login.nonce}),
    });
    if (!verification.ok) return failed();
    const profile = await verification.json();
    if (profile.iss !== 'https://access.line.me' || String(profile.aud) !== String(env.LINE_LOGIN_CHANNEL_ID) || profile.nonce !== login.nonce || !Number.isFinite(profile.exp) || profile.exp <= now || !/^U[a-f0-9]{32}$/.test(profile.sub || '')) return failed();
    const memberId = crypto.randomUUID(), session = randomToken(), timestamp = new Date().toISOString();
    const oldSession = readCookie(request,SESSION_COOKIE);
    await env.DB.batch([
      env.DB.prepare(`INSERT INTO members (id,line_user_id,display_name,created_at,updated_at) VALUES (?,?,?,?,?)
        ON CONFLICT(line_user_id) DO UPDATE SET display_name=excluded.display_name,updated_at=excluded.updated_at`).bind(memberId,profile.sub,String(profile.name || 'LINE 會員').slice(0,100),timestamp,timestamp),
      ...(oldSession ? [env.DB.prepare('DELETE FROM member_sessions WHERE token_hash = ?').bind(await hash(oldSession))] : []),
      env.DB.prepare('INSERT INTO member_sessions (token_hash,member_id,expires_at) SELECT ?, id, ? FROM members WHERE line_user_id = ?').bind(await hash(session),now+SESSION_SECONDS,profile.sub),
    ]);
    await ensureMembers(env.DB);
    return redirect(destination?.destination==='/?memberLogin=1#checkout'?destination.destination:'/account',[clearState,cookie(SESSION_COOKIE,session,SESSION_SECONDS)]);
  } catch { return failed(); }
}
