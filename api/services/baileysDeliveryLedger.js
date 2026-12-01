/** Libro experimental de un intento por mensaje entrante; no promete entrega. */
import {createHmac} from 'node:crypto';
import {withTransaction} from '../db/neon.js';
import {canonicalBaileysPhone} from './baileysTenantSafety.js';
export function createBaileysDeliveryLedger({keyBase64=process.env.BAILEYS_GUARD_HASH_KEY,transaction=withTransaction}={}){
 if(typeof keyBase64!=='string'||!/^[A-Za-z0-9+/]{43}=$/.test(keyBase64)||Buffer.from(keyBase64,'base64').toString('base64')!==keyBase64||typeof transaction!=='function')
  throw Error('Configuración de libro de entrega inválida');
 const key=Buffer.from(keyBase64,'base64');
 function digest(tenantId,jid,messageKey,responseIndex=0){
  if(!Number.isSafeInteger(tenantId)||tenantId<1||tenantId>2147483647||typeof messageKey?.id!=='string'||!messageKey.id||messageKey.id.length>512)
   throw Error('Mensaje entrante no verificable');
  if(!Number.isSafeInteger(responseIndex)||responseIndex<0||responseIndex>7)throw Error('Índice de respuesta inválido');
  // Compatibilidad con reclamaciones v1: el primer intento mantiene su digest.
  // Las siguientes respuestas usan dominio separado; no dependen del texto.
  const identity=responseIndex===0?['baileys-delivery-v1',tenantId,canonicalBaileysPhone(jid),messageKey.id]
   :['baileys-delivery-response-v2',tenantId,canonicalBaileysPhone(jid),messageKey.id,responseIndex];
  return createHmac('sha256',key).update(JSON.stringify(identity)).digest();
 }
 async function claim({tenantId,jid,messageKey,responseIndex=0,transaction:run=transaction}){
  const h=digest(tenantId,jid,messageKey,responseIndex);if(typeof run!=='function')throw Error('Transacción inválida');
  return run(async db=>{
   const r=await db.query(`INSERT INTO public.baileys_tenant_delivery_ledger(tenant_id,event_hmac,state)
    VALUES($1,$2,'claimed') ON CONFLICT DO NOTHING RETURNING 1`,[tenantId,h]);
   return {claimed:r.rows.length===1};
  });
 }
 async function markTransportReturned({tenantId,jid,messageKey,responseIndex=0,transaction:run=transaction}){
  const h=digest(tenantId,jid,messageKey,responseIndex);if(typeof run!=='function')throw Error('Transacción inválida');
  return run(async db=>{
   const r=await db.query(`UPDATE public.baileys_tenant_delivery_ledger SET state='transport_returned',updated_at=clock_timestamp()
    WHERE tenant_id=$1 AND event_hmac=$2 AND state='claimed' RETURNING 1`,[tenantId,h]);
   if(r.rows.length!==1)throw Error('Intento no verificable');
  });
 }
 return {claim,markTransportReturned};
}
