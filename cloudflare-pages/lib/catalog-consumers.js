// Public catalog only. No customer/order data, no credentials, no write API.
// Pinned to the publicly deployed POS DEFAULT_BEANS seed reviewed 2026-12-08.
// Imported/local POS IDs and Hub IDs are NOT inferred from names or row order.
const allowedOrigins=new Set([
  'https://omar-standard-pos.pages.dev',
  'https://omar-standard-hub.feijun-yingh-2091.chatgpt.site',
]);
export function publicCatalogHeaders(request,preflight=false) {
  const headers={'cache-control':'no-store','vary':preflight?'Origin, Access-Control-Request-Method, Access-Control-Request-Headers':'Origin'};
  const origin=request.headers.get('origin');
  if(allowedOrigins.has(origin)){
    headers['access-control-allow-origin']=origin;
    if(preflight){
      headers['access-control-allow-methods']='GET, OPTIONS';
      headers['access-control-allow-headers']='Accept, Cache-Control, Pragma';
      headers['access-control-max-age']='600';
    }
  }
  return headers;
}
export function catalogPreflight(request){
  const headers=publicCatalogHeaders(request,true);
  const method=request.headers.get('access-control-request-method')?.toUpperCase();
  const requested=(request.headers.get('access-control-request-headers')||'').toLowerCase().split(',').map(s=>s.trim()).filter(Boolean);
  if(!allowedOrigins.has(request.headers.get('origin'))||method!=='GET'||requested.some(h=>!['accept','cache-control','pragma'].includes(h))){
    return new Response(null,{status:403,headers:{'cache-control':'no-store','vary':headers.vary}});
  }
  return new Response(null,{status:204,headers});
}
export const posSeedPairs=Object.freeze([
  ['bean-01', 'bean_29483ee7ce5b'],
  ['bean-02', 'bean_f9cdd3a90ba9'],
  ['bean-03', 'bean_05707b8c7ad9'],
  ['bean-04', 'bean_ccf5892c9b07'],
  ['bean-05', 'bean_3576e163db6f'],
  ['bean-06', 'bean_dfe9adaedc11'],
  ['bean-07', 'bean_754a09283eef'],
  ['bean-08', 'bean_cbaf99aaa496'],
  ['bean-09', 'bean_1b59652e30e4'],
  ['bean-10', 'bean_9a079a4d7a7e'],
  ['bean-11', 'bean_88d7f744cc3d'],
  ['bean-12', 'bean_e687b3d29493'],
  ['bean-13', 'bean_485f8b3eb787'],
  ['bean-14', 'bean_5ee7dc11d903'],
  ['bean-15', 'bean_e25bec641c3f'],
  ['bean-16', 'bean_f79c08a2a333'],
  ['bean-17', 'bean_e61faf1bc623'],
  ['bean-18', 'bean_26272be16e60'],
  ['bean-19', 'bean_4aa9070c35b6'],
  ['bean-20', 'bean_555fee5cbaac'],
  ['bean-21', 'bean_dd9d4dd8a99d'],
  ['bean-22', 'bean_4861ca0fb721'],
  ['bean-23', 'bean_e4480532bf16'],
  ['bean-24', 'bean_a704ba03b99e'],
].map(pair=>Object.freeze(pair)));
const regularFormats=Object.freeze([
  Object.freeze({type:'咖啡豆',format:'包/227克',variant_id:'bean227'}),
  Object.freeze({type:'咖啡豆',format:'包/114克',variant_id:'bean114'}),
  Object.freeze({type:'濾掛',format:'單包',variant_id:'dripSingle'}),
]);
const assortment=[
  {type:'濾掛',format:'袋/綜合濾掛10入',product_id:'assorted-drip-10',variant_id:'assorted10Bag'},
  {type:'濾掛',format:'盒/綜合濾掛10入',product_id:'assorted-drip-10',variant_id:'assorted10Box'},
  {type:'濾掛',format:'袋/綜合濾掛32入',product_id:'assorted-drip-32',variant_id:'assorted32Bag'},
];
export function posCatalogBindings(){
  return {
    schema:'omar-pos-bindings-v1',
    scope:'deployed-default-beans-only',
    source:'https://omar-standard-pos.pages.dev/app.js',
    source_sha256:'53e3e37b4205a7f192df80f1a22f17578f941a4ee24ccd8588741e71ee0afacb',
    beans:posSeedPairs.map(([product_id,pos_bean_id])=>({product_id,pos_bean_id})),
    variants:[
      ...posSeedPairs.flatMap(([product_id,pos_bean_id])=>regularFormats.map(v=>({pos_bean_id,product_id,...v}))),
      ...assortment.map(v=>({pos_bean_id:'bean_47b86a028694',...v})),
    ],
    local_only_formats:[{type:'手沖',format:'手沖'}],
  };
}
// Resolve by permanent POS id and exact product format. Never guess from name.
export function resolvePosVariant(bindings,posId,type,format){
  const matches=bindings.variants.filter(v=>v.pos_bean_id===posId&&v.type===type&&v.format===format);
  return matches.length===1?{product_id:matches[0].product_id,variant_id:matches[0].variant_id}:null;
}
