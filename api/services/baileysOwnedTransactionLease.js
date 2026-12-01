/**
 * Experimento local: transacciones en la misma sesión PG del advisory lock.
 * NO conectado al runtime ni al servidor. Solo callbacks internos de SQL
 * confiable y únicamente para operaciones en la misma base del coordinador.
 */
import pg from 'pg';
import {normalizePgConnectionString} from '../db/pgSslUrl.js';
import {strictNeonNodeConfig} from '../db/pgStrictNeon.js';
import {validateBaileysFence} from './baileysTenantFence.js';

export async function acquireBaileysOwnedTransactionLease(tenantId,{
 connectionString=process.env.BAILEYS_COORDINATOR_DATABASE_URL, onLost=()=>{}, Client=pg.Client,
}={}){
 if(!Number.isSafeInteger(tenantId)||tenantId<1||tenantId>2147483647)throw Error('Tenant inválido');
 let url;try{url=new URL(connectionString)}catch(_){throw Error('Falta conexión directa al coordinador')}
 if(!['postgres:','postgresql:'].includes(url.protocol)||url.hostname.toLowerCase().includes('-pooler')||typeof onLost!=='function')
  throw Error('Coordinador inválido: requiere conexión PostgreSQL directa');
 const config=process.env.PG_STRICT_TLS_ENABLED==='true'?strictNeonNodeConfig(connectionString):{connectionString:normalizePgConnectionString(connectionString)};
 const client=new Client({...config,application_name:'gestornova-baileys-owned-transaction-experiment'});
 let state='connecting',notified=false,tail=Promise.resolve(),releasing=null;
 const lost=()=>{
  if(state==='lost'||state==='closed'||state==='releasing')return;
  state='lost';if(!notified){notified=true;try{onLost()}catch(_){}}
  void client.end().catch(()=>{});
 };
 client.on('error',lost);client.on('end',lost);
 const ensure=()=>{if(state!=='held')throw Error('Lease no disponible');};
 const serialize=fn=>{const result=tail.then(fn);tail=result.catch(()=>{});return result;};
 const held=async()=>{
  ensure();
  const r=await client.query(`SELECT EXISTS(SELECT 1 FROM pg_catalog.pg_locks WHERE pid=pg_backend_pid()
   AND locktype='advisory' AND granted AND classid::bigint=(hashtext('gestornova_baileys')::bigint & 4294967295)
   AND objid::bigint=$1 AND objsubid=2) AS held`,[tenantId]);
  ensure();if(r.rows[0]?.held!==true){lost();throw Error('Advisory lock no disponible')}
 };
 let fence;
 try{
  await client.connect();
  const lock=await client.query("SELECT pg_try_advisory_lock(hashtext('gestornova_baileys'),$1::integer) AS locked",[tenantId]);
  if(!lock.rows[0]?.locked){state='releasing';await client.end();state='closed';return null;}
  if(state==='lost')throw Error('Lease perdido');
  const result=await client.query(`WITH bumped AS (
   INSERT INTO public.baileys_tenant_fence(tenant_id,generation) VALUES($1,1)
   ON CONFLICT(tenant_id) DO UPDATE SET generation=public.baileys_tenant_fence.generation+1 RETURNING generation)
   SELECT bumped.generation::text AS generation,i.instance_id::text AS instance_id FROM bumped
   CROSS JOIN public.baileys_tenant_fence_identity i WHERE i.singleton=TRUE`,[tenantId]);
  fence=Object.freeze({tenantId,generation:result.rows[0]?.generation,instanceId:result.rows[0]?.instance_id});
  validateBaileysFence(fence);if(state==='lost')throw Error('Lease perdido');state='held';
  await held();
 }catch(e){if(state!=='lost')state='releasing';await client.end().catch(()=>{});state='closed';throw e}
 return {
  fence,
  assertHeld:()=>serialize(held),
  transaction:work=>{
   if(typeof work!=='function')return Promise.reject(Error('Transacción inválida'));
   return serialize(async()=>{
    await held();let active=true,inFlight=0,begun=false;
    const db=Object.freeze({query:async(...args)=>{
     if(!active||state!=='held')throw Error('Transacción no disponible');
     inFlight++;try{return await client.query(...args)}finally{inFlight--}
    }});
    try{
     await client.query('BEGIN');begun=true;ensure();
     const r=await client.query(`SELECT f.generation::text AS generation,i.instance_id::text AS instance_id
      FROM public.baileys_tenant_fence f CROSS JOIN public.baileys_tenant_fence_identity i
      WHERE f.tenant_id=$1 AND i.singleton=TRUE FOR UPDATE OF f`,[tenantId]);
     if(r.rows.length!==1||r.rows[0].generation!==fence.generation||r.rows[0].instance_id!==fence.instanceId)throw Error('Fencing obsoleto');
     const result=await work(db);
     active=false;
     if(inFlight!==0)throw Error('Consulta pendiente al finalizar transacción');
     await held(); // La comprobación y COMMIT usan la MISMA sesión del lock.
     const commit=await client.query('COMMIT');begun=false;
     if(commit.command!=='COMMIT')throw Error('Transacción no confirmada');
     return result;
    }catch(e){active=false;if(begun)await client.query('ROLLBACK').catch(()=>{});throw e}
   });
  },
  release:()=>{
   if(releasing)return releasing;
   if(state==='closed'||state==='lost')return Promise.resolve();
   // Bloquea inmediatamente trabajos nuevos; la operación en curso se revierte
   // al retomar. No cierra sockets ni cancela trabajo JS externo bloqueado.
   state='releasing';
   releasing=(async()=>{await tail;try{await client.query("SELECT pg_advisory_unlock(hashtext('gestornova_baileys'),$1::integer)",[tenantId])}
    finally{await client.end().catch(()=>{});state='closed'}})();return releasing;
  },
 };
}
