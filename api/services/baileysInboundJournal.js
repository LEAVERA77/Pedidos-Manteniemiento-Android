/**
 * Diario cifrado EXPERIMENTAL de mensajes entrantes. No reejecuta el bot.
 * captureSealed requiere una transacción fenced del mismo tenant: es un
 * contrato interno; no aceptar db, payload o tenant desde HTTP.
 */
import {createCipheriv,createDecipheriv,createHmac,hkdfSync,randomBytes,timingSafeEqual} from 'node:crypto';
import {proto,jidNormalizedUser} from '@whiskeysockets/baileys';
import {validateBaileysFence,withBaileysTenantFence} from './baileysTenantFence.js';
const HEX=/^[0-9a-f]{64}$/;
function idBytes(id){if(typeof id!=='string'||!HEX.test(id))throw Error('Identificador inválido');return Buffer.from(id,'hex');}
function eq(a,b){return Buffer.isBuffer(a)&&Buffer.isBuffer(b)&&a.length===b.length&&timingSafeEqual(a,b);}
export function createBaileysInboundJournal({keyBase64,transaction}={}){
 if(typeof keyBase64!=='string'||!/^[A-Za-z0-9+/]{43}=$/.test(keyBase64)||Buffer.from(keyBase64,'base64').toString('base64')!==keyBase64||typeof transaction!=='function')
  throw Error('Configuración de diario entrante inválida');
 const root=Buffer.from(keyBase64,'base64'),sub=s=>Buffer.from(hkdfSync('sha256',root,Buffer.from('gestornova-inbox-v1'),Buffer.from(s),32));
 const enc=sub('encrypt'),idKey=sub('event-id');
 const validTenant=t=>Number.isSafeInteger(t)&&t>0&&t<=2147483647;
 const digest=(tenant,jid,id)=>createHmac('sha256',idKey).update(JSON.stringify(['inbound-v1',tenant,jid,id])).digest();
 const aad=(tenant,id)=>Buffer.from(JSON.stringify(['inbound-v1',tenant,id.toString('hex')]));
 function validate({tenantId,jid,messageId,messageTimestamp,message}){
  if(!validTenant(tenantId)||typeof jid!=='string'||!/^\d{8,22}@s\.whatsapp\.net$/.test(jid)||
   typeof messageId!=='string'||!messageId||messageId.length>512||!Number.isSafeInteger(messageTimestamp)||messageTimestamp<=0||
   !message||message.key?.fromMe||message.key?.id!==messageId||jidNormalizedUser(message.key?.remoteJid||'')!==jid||
   Number(message.messageTimestamp)*1000!==messageTimestamp||!message.message)
   throw Error('Entrada no verificable');
 }
 function seal(args){
  validate(args);
  const msg=proto.WebMessageInfo.fromObject(args.message),bytes=Buffer.from(proto.WebMessageInfo.encode(msg).finish());
  if(bytes.length===0||bytes.length>1048576)throw Error('Entrada demasiado grande');
  // Validar el snapshot resultante, no solamente el objeto fuente.
  const decoded=proto.WebMessageInfo.decode(bytes);
  validate({...args,message:decoded});
  const id=digest(args.tenantId,args.jid,args.messageId),nonce=randomBytes(12),cipher=createCipheriv('aes-256-gcm',enc,nonce);
  cipher.setAAD(aad(args.tenantId,id));const ciphertext=Buffer.concat([cipher.update(bytes),cipher.final()]);
  return {tenantId:args.tenantId,id,nonce,ciphertext,tag:cipher.getAuthTag()};
 }
 async function captureSealed({db,tenantId,sealed}){
  if(!db||typeof db.query!=='function'||!validTenant(tenantId)||sealed?.tenantId!==tenantId||
   !Buffer.isBuffer(sealed.id)||sealed.id.length!==32||!Buffer.isBuffer(sealed.nonce)||sealed.nonce.length!==12||
   !Buffer.isBuffer(sealed.ciphertext)||sealed.ciphertext.length===0||sealed.ciphertext.length>1048576||!Buffer.isBuffer(sealed.tag)||sealed.tag.length!==16)
   throw Error('Diario entrante no verificable');
  const r=await db.query(`INSERT INTO public.baileys_tenant_inbound_journal(tenant_id,event_hmac,nonce,ciphertext,auth_tag)
   VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING RETURNING 1`,[tenantId,sealed.id,sealed.nonce,sealed.ciphertext,sealed.tag]);
  if(r.rows.length!==1)throw Error('Entrada ya registrada; requiere revisión');
 }
 async function list({fence,limit=50}){
  validateBaileysFence(fence);if(!Number.isSafeInteger(limit)||limit<1||limit>50)throw Error('Consulta inválida');
  return withBaileysTenantFence({fence,transaction,work:async db=>{
   const r=await db.query("SELECT encode(event_hmac,'hex') AS id,created_at FROM public.baileys_tenant_inbound_journal WHERE tenant_id=$1 ORDER BY created_at,event_hmac LIMIT $2",[fence.tenantId,limit]);
   return r.rows;
  }});
 }
 async function inspect({fence,id}){
  validateBaileysFence(fence);const key=idBytes(id);
  return withBaileysTenantFence({fence,transaction,work:async db=>{
   const r=await db.query('SELECT nonce,ciphertext,auth_tag FROM public.baileys_tenant_inbound_journal WHERE tenant_id=$1 AND event_hmac=$2',[fence.tenantId,key]);
   const row=r.rows[0];if(!row)return null;
   try{
    const decipher=createDecipheriv('aes-256-gcm',enc,row.nonce);decipher.setAAD(aad(fence.tenantId,key));decipher.setAuthTag(row.auth_tag);
    const bytes=Buffer.concat([decipher.update(row.ciphertext),decipher.final()]);
    const message=proto.WebMessageInfo.decode(bytes),jid=jidNormalizedUser(message.key?.remoteJid||''),messageId=message.key?.id;
    validate({tenantId:fence.tenantId,jid,messageId,messageTimestamp:Number(message.messageTimestamp)*1000,message});
    if(!eq(digest(fence.tenantId,jid,messageId),key))throw Error('id');
    return {id,message};
   }catch(_){throw Error('Entrada cifrada ilegible o alterada; se conserva para revisión');}
  }});
 }
 return {seal,captureSealed,list,inspect};
}
