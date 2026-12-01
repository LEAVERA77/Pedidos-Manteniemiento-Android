/**
 * Experimento aislado: diario cifrado para preparar una respuesta antes de intentar
 * transporte. Inyectable en el runtime de pruebas; no está conectado al
 * runtime configurado, servidor ni endpoint HTTP.
 * Jamás reintenta ni prueba entrega. El caller sigue obligado a comprobar STOP,
 * ventana, usuario, lease, socket y política inmediatamente antes del envío.
 */
import {createCipheriv,createDecipheriv,createHmac,hkdfSync,randomBytes,timingSafeEqual} from 'node:crypto';
import {canonicalBaileysPhone} from './baileysTenantSafety.js';
import {validateBaileysFence,withBaileysTenantFence} from './baileysTenantFence.js';

const idPattern=/^[0-9a-f]{64}$/;
const tokenPattern=/^[A-Za-z0-9_-]{43}$/;
function requireKey(v){
 if(typeof v!=='string'||!/^[A-Za-z0-9+/]{43}=$/.test(v)||Buffer.from(v,'base64').toString('base64')!==v)
  throw Error('Clave de outbox inválida');
 return Buffer.from(v,'base64');
}
function validatePayload(value){
 if(!value || typeof value!=='object'||Array.isArray(value)||Object.keys(value).sort().join(',')!=='eventId,inboundAt,jid,responseIndex,text'||
  typeof value.eventId!=='string'||!value.eventId||value.eventId.length>512||
  typeof value.text!=='string'||!value.text.trim()||Buffer.byteLength(value.text,'utf8')>12000||
  !Number.isSafeInteger(value.responseIndex)||value.responseIndex<0||value.responseIndex>7||
  !Number.isSafeInteger(value.inboundAt)||value.inboundAt<=0||value.inboundAt>8640000000000000)
  throw Error('Respuesta inválida');
 canonicalBaileysPhone(value.jid);
 return {jid:value.jid,eventId:value.eventId,responseIndex:value.responseIndex,text:value.text,inboundAt:value.inboundAt};
}
function validId(id){if(typeof id!=='string'||!idPattern.test(id))throw Error('Identificador inválido');return Buffer.from(id,'hex');}
function same(a,b){return Buffer.isBuffer(a)&&Buffer.isBuffer(b)&&a.length===b.length&&timingSafeEqual(a,b);}
export function createBaileysResponseOutbox({keyBase64,transaction}={}){
 const root=requireKey(keyBase64);
 if(typeof transaction!=='function')throw Error('Transacción obligatoria');
 const sub=purpose=>Buffer.from(hkdfSync('sha256',root,Buffer.from('gestornova-outbox-v1'),Buffer.from(purpose),32));
 const enc=sub('encrypt'),macKey=sub('payload-mac'),idKey=sub('response-id'),attemptKey=sub('attempt-token');
 const mac=(key,data)=>createHmac('sha256',key).update(data).digest();
 const responseId=(tenantId,p)=>mac(idKey,JSON.stringify(['id-v1',tenantId,canonicalBaileysPhone(p.jid),p.eventId,p.responseIndex]));
 const payloadBytes=p=>Buffer.from(JSON.stringify(p),'utf8');
 const aad=(tenantId,id)=>Buffer.from(JSON.stringify(['outbox-v1',tenantId,id.toString('hex')]));
 const run=(fence,work)=>{validateBaileysFence(fence);return withBaileysTenantFence({fence,transaction,work})};
 function encrypt(tenantId,id,p){
  const bytes=payloadBytes(p),nonce=randomBytes(12),cipher=createCipheriv('aes-256-gcm',enc,nonce);
  cipher.setAAD(aad(tenantId,id));const ciphertext=Buffer.concat([cipher.update(bytes),cipher.final()]);
  return {nonce,ciphertext,tag:cipher.getAuthTag(),payloadMac:mac(macKey,bytes)};
 }
 function decrypt(tenantId,id,row){
  try{
   const cipher=createDecipheriv('aes-256-gcm',enc,row.nonce);cipher.setAAD(aad(tenantId,id));cipher.setAuthTag(row.auth_tag);
   const bytes=Buffer.concat([cipher.update(row.ciphertext),cipher.final()]);
   if(!same(mac(macKey,bytes),row.payload_mac))throw Error('mac');
   const p=validatePayload(JSON.parse(bytes.toString('utf8')));
   if(!same(responseId(tenantId,p),id))throw Error('id');
   return p;
  }catch(_){throw Error('Respuesta cifrada ilegible o alterada; se conserva para revisión');}
 }
 async function prepare({fence,payload}){
  validateBaileysFence(fence);const p=validatePayload(payload),id=responseId(fence.tenantId,p),v=encrypt(fence.tenantId,id,p);
  return run(fence,async db=>{
   const r=await db.query(`INSERT INTO public.baileys_tenant_response_outbox
    (tenant_id,response_id,payload_mac,nonce,ciphertext,auth_tag,state) VALUES($1,$2,$3,$4,$5,$6,'prepared')
    ON CONFLICT DO NOTHING RETURNING state`,[fence.tenantId,id,v.payloadMac,v.nonce,v.ciphertext,v.tag]);
   if(r.rows.length)return {id:id.toString('hex'),state:'prepared',created:true};
   const old=await db.query('SELECT * FROM public.baileys_tenant_response_outbox WHERE tenant_id=$1 AND response_id=$2 FOR UPDATE',[fence.tenantId,id]);
   const row=old.rows[0];if(!row)throw Error('Respuesta no verificable');
   // No aceptar misma identidad con otro contenido, clave incorrecta o corrupción.
   const oldPayload=decrypt(fence.tenantId,id,row);
   if(!same(mac(macKey,payloadBytes(oldPayload)),v.payloadMac))throw Error('Identificador ya tiene otro contenido');
   return {id:id.toString('hex'),state:row.state,created:false};
  });
 }
 async function list({fence,state,limit=50}){
  if(!['prepared','attempt_started','transport_returned'].includes(state)||!Number.isSafeInteger(limit)||limit<1||limit>50)throw Error('Consulta inválida');
  return run(fence,async db=>{
   const r=await db.query(`SELECT encode(response_id,'hex') AS id,state,created_at,updated_at
    FROM public.baileys_tenant_response_outbox WHERE tenant_id=$1 AND state=$2
    ORDER BY created_at,response_id LIMIT $3`,[fence.tenantId,state,limit]);
   return r.rows;
  });
 }
 async function inspect({fence,id}){
  const key=validId(id);
  return run(fence,async db=>{
   const r=await db.query('SELECT * FROM public.baileys_tenant_response_outbox WHERE tenant_id=$1 AND response_id=$2',[fence.tenantId,key]);
   if(!r.rows[0])return null;
   return {id,state:r.rows[0].state,payload:decrypt(fence.tenantId,key,r.rows[0])};
  });
 }
 async function beginAttempt({fence,id}){
  const key=validId(id),token=randomBytes(32).toString('base64url');
  return run(fence,async db=>{
   const r=await db.query('SELECT * FROM public.baileys_tenant_response_outbox WHERE tenant_id=$1 AND response_id=$2 FOR UPDATE',[fence.tenantId,key]);
   const row=r.rows[0];if(!row||row.state!=='prepared')return {started:false};
   const payload=decrypt(fence.tenantId,key,row);
   const tokenMac=mac(attemptKey,JSON.stringify(['attempt-v1',fence.tenantId,id,token]));
   await db.query("UPDATE public.baileys_tenant_response_outbox SET state='attempt_started',attempt_token_mac=$3,updated_at=clock_timestamp() WHERE tenant_id=$1 AND response_id=$2",[fence.tenantId,key,tokenMac]);
   return {started:true,payload,attemptToken:token};
  });
 }
 async function markTransportReturned({fence,id,attemptToken}){
  validateBaileysFence(fence);const key=validId(id);
  if(typeof attemptToken!=='string'||!tokenPattern.test(attemptToken)||Buffer.from(attemptToken,'base64url').toString('base64url')!==attemptToken)throw Error('Token de intento inválido');
  const tokenMac=mac(attemptKey,JSON.stringify(['attempt-v1',fence.tenantId,id,attemptToken]));
  return run(fence,async db=>{
   const r=await db.query(`UPDATE public.baileys_tenant_response_outbox SET state='transport_returned',updated_at=clock_timestamp()
    WHERE tenant_id=$1 AND response_id=$2 AND state='attempt_started' AND attempt_token_mac=$3 RETURNING state`,[fence.tenantId,key,tokenMac]);
   if(!r.rows.length)throw Error('Intento no verificable');
   return {state:'transport_returned'};
  });
 }
 return {prepare,list,inspect,beginAttempt,markTransportReturned};
}
