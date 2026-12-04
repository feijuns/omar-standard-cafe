// Store directory snapshot: Minato1123/taiwan-cvs-map, 2026-11-01.
function deliveryEditor(method,field,container){
  const button=document.createElement('button'), hint=document.createElement('small');
  button.type='button';button.textContent='搜尋門市';hint.setAttribute('role','status');
  container.append(button,hint);
  const dialog=document.createElement('dialog');
  dialog.className='store-picker';dialog.setAttribute('aria-label','搜尋取件門市');
  dialog.innerHTML='<form method="dialog"><button aria-label="關閉搜尋">關閉</button></form><h2>搜尋取件門市</h2><label>門市名稱、店號或地址<input type="search" autocomplete="off"></label><p role="status"></p><div class="store-results"></div><small>門市名錄更新於 2026/11/01。找不到時可關閉視窗，手動填寫店號。</small>';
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
  function search(){
    results.replaceChildren();
    const norm=v=>v.replaceAll('臺','台').replace(/\s/g,'').toLowerCase();
    const term=norm(query.value);if(!term){status.textContent='輸入名稱、店號或地址開始搜尋。';return;}
    const hits=rows.filter(r=>norm(r.join(' ')).includes(term)).slice(0,31);
    status.textContent=hits.length>30?'顯示前 30 筆，請縮小搜尋範圍。':hits.length?'找到 '+hits.length+' 筆門市':'查無符合門市，可改用店號搜尋。';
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
    rows=[];query.value='';query.disabled=true;results.replaceChildren();status.textContent='正在讀取門市…';dialog.showModal();
    try{
      if(!cache.has(brand)){
        const response=await fetch('/assets/stores-'+brand+'.json.gz');
        if(!response.ok)throw Error();
        const stream=response.body.pipeThrough(new DecompressionStream('gzip'));
        cache.set(brand,await new Response(stream).json());
      }
      if(ticket!==sequence||!dialog.open)return;
      rows=cache.get(brand);query.disabled=false;query.focus();search();
    }catch{if(ticket===sequence)status.textContent='門市名錄無法載入，可關閉視窗後手動填寫店名或六碼店號。';}
  };
  query.oninput=search;paint();
  return {load,sync,changes:()=>({...edited,[method.value]:field.value}),restore:values=>{edited={...values};sync();}};
}
