import {ensureMembers,getMember,json,memberProfile,sameOrigin} from '../../../lib/members.js';
import '../../../assets/taiwan-address.js';

const fields={name:80,phone:30,email:160,recipientName:80,recipientPhone:30,shippingMethod:30,deliveryDetail:300};
const methods=['中華郵政宅配','7-11 店到店','全家店到店'];

export async function onRequestGet({request,env}) {
  try {
    await ensureMembers(env.DB);
    const member=await getMember(request,env.DB);
    if(!member)return json({error:'請先登入會員。'},401);
    return json({ok:true,profile:await memberProfile(env.DB,member)});
  }catch{return json({error:'會員資料暫時無法讀取，請稍後再試。'},503);}
}

export async function onRequestPatch({request,env}) {
  if(!sameOrigin(request))return json({error:'請從本站修改會員資料。'},403);
  try {
    await ensureMembers(env.DB);
    const member=await getMember(request,env.DB);
    if(!member)return json({error:'登入已逾時，請重新登入。'},401);
    const raw=await request.text();
    if(raw.length>5000)return json({error:'會員資料過長。'},400);
    let input;try{input=JSON.parse(raw);}catch{return json({error:'會員資料格式不正確。'},400);}
    if(!input||typeof input!=='object'||Array.isArray(input))return json({error:'會員資料格式不正確。'},400);
    const values={};
    for(const [key,max] of Object.entries(fields)){
      if(typeof input[key]!=='string'||input[key].length>max)return json({error:'請確認所有會員欄位與長度。'},400);
      values[key]=input[key].trim();
    }
    if(!values.name||!values.phone)return json({error:'請填寫姓名與聯絡電話。'},400);
    if(!methods.includes(values.shippingMethod))return json({error:'請選擇有效的配送方式。'},400);
    const addressError=globalThis.OmarAddress.addressError(values.shippingMethod,values.deliveryDetail);
    if(addressError)return json({error:addressError},400);
    if(values.email&&!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(values.email))return json({error:'請確認 Email 格式。'},400);
    for(const phone of [values.phone,values.recipientPhone]){
      if(phone&&!/^[+\d][\d\s()+.-]{5,29}$/.test(phone))return json({error:'請確認電話格式。'},400);
    }
    const edits=input.destinations??{};
    if(!edits || typeof edits!=='object' || Array.isArray(edits))return json({error:'配送資料格式錯誤。'},400);
    const changes={...edits,[values.shippingMethod]:values.deliveryDetail};
    const writes=[];
    // Preserve the original default for members saved by older clients.
    writes.push(env.DB.prepare('INSERT OR IGNORE INTO member_destinations SELECT member_id,shippingMethod,deliveryDetail FROM member_profiles WHERE member_id=?').bind(member.id));
    for(const [method,detail] of Object.entries(changes)){
      if(!methods.includes(method)||typeof detail!=='string'||detail.length>300)return json({error:'配送欄位格式錯誤。'},400);
      const error=globalThis.OmarAddress.addressError(method,detail);
      if(error)return json({error:method+'：'+error},400);
      writes.push(env.DB.prepare('INSERT INTO member_destinations VALUES (?,?,?) ON CONFLICT(member_id,method) DO UPDATE SET detail=excluded.detail').bind(member.id,method,globalThis.OmarAddress.formatted(method,detail)));
    }
    values.deliveryDetail=globalThis.OmarAddress.formatted(values.shippingMethod,values.deliveryDetail);
    writes.push(env.DB.prepare(`UPDATE member_profiles SET name=?,phone=?,email=?,recipientName=?,recipientPhone=?,shippingMethod=?,deliveryDetail=?,updated_at=? WHERE member_id=?`)
      .bind(...Object.keys(fields).map(key=>values[key]),new Date().toISOString(),member.id));
    await env.DB.batch(writes);
    return json({ok:true,profile:await memberProfile(env.DB,member)});
  }catch{return json({error:'會員資料儲存失敗，請稍後再試。'},503);}
}
