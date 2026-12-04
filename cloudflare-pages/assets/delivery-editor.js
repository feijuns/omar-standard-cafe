// Store directory snapshot: Minato1123/taiwan-cvs-map, 2026-11-01.
function deliveryEditor(method,field,container){
  const button=document.createElement('button'), hint=document.createElement('small');
  button.type='button';button.textContent='搜尋門市';hint.setAttribute('role','status');
  container.append(button,hint);
  const dialog=document.createElement('dialog');
  dialog.className='store-picker';dialog.setAttribute('aria-label','搜尋取件門市');
  dialog.innerHTML=`
    <div class="picker-heading"><h2>搜尋取件門市</h2><form method="dialog"><button aria-label="關閉搜尋">關閉</button></form></div>
    <div class="picker-controls">
      <label>關鍵字<input type="search" autocomplete="off" placeholder="直接輸入店名、店號或地址"></label>
      <div class="picker-region"><label>縣市<select></select></label><label>行政區<select></select></label><label>路名<select></select></label></div>
    </div>
    <p role="status"></p><div class="store-results"></div>
    <small>名錄更新於 2026/11/01。找不到時可關閉視窗，手動填寫店號。</small>`;
  document.body.append(dialog);
  const query=dialog.querySelector('input'),results=dialog.querySelector('.store-results'),status=dialog.querySelector('[role=status]');
  let saved={},edited={},previous=method.value,rows=[],sequence=0;
  function paint(){
    button.hidden=method.value==='中華郵政宅配';
    const code=button.hidden && OmarAddress.zip(field.value);
    hint.textContent=code?'郵遞區號 '+code:'';
  }
  function load(profile,overwrite=false){
    saved={...((profile.shippingMethod)?{[profile.shippingMethod]:profile.deliveryDetail}:{}),...profile.destinations};
    if(overwrite)edited={};
    previous=method.value;paint();
  }
  function sync(){previous=method.value;paint();}
  function capture(){edited[method.value]=field.value;paint();}
  method.addEventListener('change',()=>{
    edited[previous]=field.value;previous=method.value;
    field.value=edited[previous]??saved[previous]??'';paint();
  });
  field.addEventListener('input',capture);
  field.addEventListener('blur',()=>{
    if(method.value==='中華郵政宅配' && OmarAddress.zip(field.value)){
      field.value=OmarAddress.formatted(method.value,field.value);capture();
    }
  });
  const [city,area,road]=dialog.querySelectorAll('select');
  const norm=v=>v.normalize('NFKC').replaceAll('臺','台').replace(/\s/g,'').toLowerCase();
  const regions=Object.entries(OmarAddress.districts).map(([name,areas])=>({name,key:norm(name),areas}));
  function indexStore(row){
    const address=norm(row[2]).replace(/^\d{3,6}/,'');
    const region=regions.find(r=>address.startsWith(r.key));
    const local=region?address.slice(region.key.length):'';
    const district=region?.areas.find(a=>local.startsWith(norm(a)))||'';
    const street=district?local.slice(norm(district).length).match(/^(?:[^里鄰]*里)?(?:\d+鄰)?([^\d巷弄號里鄰]{1,16}?(?:路|街|大道|道)(?:[一二三四五六七八九十0-9]+段)?)/)?.[1]:'';
    return {row,city:region?.name||'',area:district,road:street||'',text:norm(row.join(' '))};
  }
  function options(select,values,label,enabled){
    select.replaceChildren(new Option(label,''));
    for(const value of [...new Set(values.filter(Boolean))].sort((a,b)=>a.localeCompare(b,'zh-TW')))select.add(new Option(value,value));
    select.disabled=!enabled;
  }
  function resetFilters(){
    options(city,rows.map(r=>r.city),'全部縣市',rows.length>0);
    options(area,[],'先選縣市',false);options(road,[],'先選行政區',false);
  }
  city.onchange=()=>{
    options(area,rows.filter(r=>r.city===city.value).map(r=>r.area),city.value?'全部行政區':'先選縣市',!!city.value);
    area.onchange();
  };
  area.onchange=()=>{
    options(road,rows.filter(r=>r.city===city.value && r.area===area.value).map(r=>r.road),area.value?'全部路名':'先選行政區',!!area.value);
    search();
  };
  road.onchange=search;
  function search(){
    results.replaceChildren();results.scrollTop=0;
    const term=norm(query.value);
    if(!term && !city.value){status.textContent='輸入關鍵字，或從縣市開始選。';return;}
    const hits=rows.filter(r=>(!city.value||r.city===city.value)&&(!area.value||r.area===area.value)&&(!road.value||r.road===road.value)&&r.text.includes(term)).map(r=>r.row);
    status.textContent=hits.length>30?'共 '+hits.length+' 筆，顯示前 30 筆，可再縮小範圍。':hits.length?'找到 '+hits.length+' 筆門市':'查無門市，請更換關鍵字或放寬地區。';
    for(const [id,name,address] of hits.slice(0,30)){
      const pick=document.createElement('button');pick.type='button';pick.textContent=name+' · '+id+'\n'+address;
      pick.onclick=()=>{field.value=name+' '+id;field.dispatchEvent(new Event('input',{bubbles:true}));dialog.close();};
      results.append(pick);
    }
  }
  const cache=new Map();
  button.onclick=async()=>{
    const brand=method.value==='全家店到店'?'family':'seven',ticket=++sequence;
    dialog.querySelector('h2').textContent=(brand==='family'?'全家':'7-ELEVEN')+'門市搜尋';
    rows=[];resetFilters();query.value='';query.disabled=true;results.replaceChildren();status.textContent='正在讀取門市…';dialog.showModal();
    try{
      if(!cache.has(brand)){
        const response=await fetch('/assets/stores-'+brand+'.json.gz');
        if(!response.ok)throw Error();
        const stream=response.body.pipeThrough(new DecompressionStream('gzip'));
        cache.set(brand,(await new Response(stream).json()).map(indexStore));
      }
      if(ticket!==sequence||!dialog.open)return;
      rows=cache.get(brand);resetFilters();query.disabled=false;search();
    }catch{if(ticket===sequence)status.textContent='門市名錄無法載入，可關閉視窗後手動填寫店名或六碼店號。';}
  };
  query.oninput=search;paint();
  return {load,sync,changes:()=>({...edited,[method.value]:field.value}),restore:values=>{edited={...values};sync();}};
}
