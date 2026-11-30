import { STATE_COOKIE, callbackUrl, cookie, ensureMembers, hash, lineConfigured, randomToken, redirect } from '../../../../lib/members.js';

export async function onRequestGet({request, env}) {
  if (!lineConfigured(env)) return redirect('/account?login=unavailable');
  try {
    const callback = callbackUrl(request, env);
    await ensureMembers(env.DB);
    const state = randomToken(), nonce = randomToken(), verifier = randomToken();
    const now = Math.floor(Date.now() / 1000);
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
    const challenge = btoa(String.fromCharCode(...digest)).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
    await env.DB.batch([
      env.DB.prepare('DELETE FROM member_login_states WHERE expires_at <= ?').bind(now),
      env.DB.prepare('DELETE FROM member_sessions WHERE expires_at <= ?').bind(now),
      env.DB.prepare('INSERT INTO member_login_states (state_hash, verifier, nonce, expires_at) VALUES (?,?,?,?)').bind(await hash(state),verifier,nonce,now+600),
      env.DB.prepare('DELETE FROM member_login_returns WHERE state_hash NOT IN (SELECT state_hash FROM member_login_states)'),
      env.DB.prepare('INSERT INTO member_login_returns (state_hash,destination) VALUES (?,?)').bind(await hash(state),new URL(request.url).searchParams.get('returnTo')==='checkout'?'/?memberLogin=1#checkout':'/account'),
    ]);
    const url = new URL('https://access.line.me/oauth2/v2.1/authorize');
    url.search = new URLSearchParams({response_type:'code',client_id:String(env.LINE_LOGIN_CHANNEL_ID),redirect_uri:callback,state,scope:'openid profile',nonce,code_challenge:challenge,code_challenge_method:'S256'}).toString();
    return redirect(url.href,[cookie(STATE_COOKIE,state,600)]);
  } catch { return redirect('/account?login=failed'); }
}
