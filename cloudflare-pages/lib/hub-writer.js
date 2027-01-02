// Deployment-specific verifiers for separately scoped Hub grants. No plaintext keys.
const hubDefaults={"HUB_CATALOG_SHA256":"81dabf3749de7731df32cd3e0152c2c71eb97815449636f247d77d34d1562c4f","HUB_MEMBERS_SHA256":"cdb064257533fd1f30221bd74f28b92c3e6e84fd8f8927a1349dd18793f5dcd2","HUB_WRITER":"workers-v1"}
export async function writerAllowed(request,env,scope,legacyDigest) {
  env={...hubDefaults,...env};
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
