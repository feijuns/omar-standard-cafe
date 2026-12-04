import {ensureBindings} from '../../../lib/member-bindings.js';
import { SESSION_COOKIE, cookie, ensureMembers, getMember, hash, json, lineConfigured, readCookie, sameOrigin, memberProfile } from '../../../lib/members.js';

export async function onRequestGet({request,env}) {
  try {
    const token = readCookie(request,SESSION_COOKIE);
    if (!token) return json({ok:true,member:null,lineConfigured:lineConfigured(env)});
    await ensureMembers(env.DB);
    const member = await getMember(request,env.DB);
    const profile=member ? await memberProfile(env.DB,member) : null;
    let storeLinked=false;
    if(member){
      await ensureBindings(env.DB);
      storeLinked=Boolean(await env.DB.prepare('SELECT 1 FROM member_customer_bindings WHERE member_id=?').bind(member.id).first());
    }
    return json({ok:true,member:member ? {displayName:profile.name||member.display_name,memberCode:profile.memberCode,storeLinked,profile} : null,lineConfigured:lineConfigured(env)},200,member ? {} : {'set-cookie':cookie(SESSION_COOKIE,'',0)});
  } catch { return json({error:'暫時無法確認會員登入狀態，請稍後重試。'},503); }
}

export async function onRequestDelete({request,env}) {
  if (!sameOrigin(request)) return json({error:'請從本站登出。'},403);
  try {
    const token = readCookie(request,SESSION_COOKIE);
    if (token) {
      await ensureMembers(env.DB);
      await env.DB.prepare('DELETE FROM member_sessions WHERE token_hash = ?').bind(await hash(token)).run();
    }
    return json({ok:true},200,{'set-cookie':cookie(SESSION_COOKIE,'',0)});
  } catch { return json({error:'登出失敗，請稍後重試。'},503); }
}
