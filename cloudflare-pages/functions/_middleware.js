export async function onRequest(context) {
  const {pathname}=new URL(context.request.url);
  const pages=new Set(['/','/index.html','/account','/account.html','/admin','/admin.html']);
  const response=await context.next();
  if(context.request.method!=='GET'||!pages.has(pathname)||response.status!==200||
     !response.headers.get('content-type')?.includes('text/html'))return response;
  const variant=pathname.startsWith('/admin')?'dark':'light';
  return new HTMLRewriter().on('head',{element(head){
    head.append(`<link rel="icon" href="/brand-icons/omar-${variant}.svg" type="image/svg+xml"><link rel="apple-touch-icon" href="/brand-icons/omar-${variant}.png">`,{html:true});
  }}).transform(response);
}
