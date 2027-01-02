// Staged. With no selector configured, only the original Sites token is accepted.
// Any unrecognized nonempty selector fails closed. No update to the live site is needed to run tests.
export async function writerAllowed(request,env,scope,legacyDigest) {
  const catalog=scope==='catalog',url=new URL(request.url);
  const field=catalog?'x-catalog-publish':'x-member-admin-token';
  const raw=request.headers.get(field)||'';
  if(!raw||raw.length>500||catalog&&raw.length!==64)return false;
  const selector=env.HUB_WRITER||'sites';
  if(!['sites','workers-v1'].includes(selector))return false;
  let expected=legacyDigest;
  if(selector==='workers-v1'){
    if(url.origin!=='https://omar-standard-cafe.pages.dev')return false;
    if(catalog){
      if(url.pathname!=='/api/admin/publish'||request.method!=='POST')return false;
      expected=env.HUB_CATALOG_SHA256;
    }else{
      if(scope!=='members'||!['/api/admin/members','/api/admin/order-progress'].includes(url.pathname)||!['GET','POST'].includes(request.method))return false;
      expected=env.HUB_MEMBERS_SHA256;
    }
    if(!/^[0-9a-f]{64}$/.test(raw)||!expected||expected===legacyDigest||env.HUB_CATALOG_SHA256===env.HUB_MEMBERS_SHA256)return false;
  }
  if(!/^[0-9a-f]{64}$/.test(expected||''))return false;
  const hash=new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(raw)));
  let mismatch=0;
  for(let i=0;i<32;i++)mismatch|=hash[i]^Number.parseInt(expected.slice(2*i,2*i+2),16);
  return mismatch===0;
}
