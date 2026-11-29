/** Solo PostgreSQL descartable local; base aleatoria, sin DROP FORCE. */
import {randomBytes} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {beforeAll,afterAll,describe,it,expect,vi} from 'vitest';
import {EventEmitter} from 'node:events';
import pg from 'pg';
import {acquireBaileysTenantLease} from '../services/baileysTenantLease.js';
import {withBaileysTenantFence,validateBaileysFence} from '../services/baileysTenantFence.js';
const dsn=process.env.CAMPO_OFFLINE_TEST_DATABASE_URL||'';
if(dsn){const u=new URL(dsn);if(!['postgres:','postgresql:'].includes(u.protocol)||u.hostname!=='127.0.0.1'||u.port!=='55442'||u.pathname!=='/campo_offline_test'||u.search||u.hash)throw Error('Solo 127.0.0.1:55442/campo_offline_test, sin parámetros');}
describe.skipIf(!dsn)('fencing experimental PG para estado de autenticación',()=>{
 const name='gn_fence_test_'+randomBytes(12).toString('hex');let control,pool,apiDb,url,created=false;const saved=process.env.DB_CONNECTION;
 beforeAll(async()=>{
  control=new pg.Client({connectionString:dsn});await control.connect();await control.query(`CREATE DATABASE "${name}" TEMPLATE template0`);created=true;
  url=new URL(dsn);url.pathname='/'+name;process.env.DB_CONNECTION=url.toString();pool=new pg.Pool({connectionString:url.toString()});
  await pool.query('CREATE TABLE public.clientes(id integer PRIMARY KEY); INSERT INTO public.clientes VALUES(1),(2); CREATE TABLE public.usuarios(id integer PRIMARY KEY); CREATE TABLE public.test_fence_writes(tenant_id integer, value text)');
  await pool.query(readFileSync(new URL('../db/migrations/baileys_tenant_fence.sql',import.meta.url),'utf8'));
  await pool.query(readFileSync(new URL('../db/migrations/baileys_tenant_auth.sql',import.meta.url),'utf8'));
  for(const m of ['baileys_guard.sql','baileys_warmup_state.sql','baileys_tenant_safety.sql','baileys_trusted_contacts.sql'])await pool.query(readFileSync(new URL(`../db/migrations/${m}`,import.meta.url),'utf8'));
  apiDb=await import('../db/neon.js');
 });
 afterAll(async()=>{
  async function close(p){if(!p)return;const count=p.totalCount;let removed=0;const done=count?new Promise(r=>p.on('remove',()=>{if(++removed>=count)r()})):Promise.resolve();await p.end();await done}
  await close(apiDb?.pool);await close(pool);if(created)await control.query(`DROP DATABASE "${name}"`);await control?.end();
  if(saved===undefined)delete process.env.DB_CONNECTION;else process.env.DB_CONNECTION=saved;
 });
 async function transaction(work){const c=await pool.connect();try{await c.query('BEGIN');const out=await work(c);await c.query('COMMIT');return out}catch(e){await c.query('ROLLBACK');throw e}finally{c.release()}}
 const lease=(tenantId,opts={})=>acquireBaileysTenantLease(tenantId,{connectionString:url.toString(),requireFence:true,...opts});
 const fenced=(fence,work)=>withBaileysTenantFence({fence,transaction,work});
 it('genera versiones crecientes por tenant y excluye doble propietario',async()=>{
  let a,b,c;try{a=await lease(1);b=await lease(2);expect(a.fence.tenantId).toBe(1);expect(b.fence.tenantId).toBe(2);expect(await lease(1)).toBeNull();await a.release();c=await lease(1);expect(BigInt(c.fence.generation)).toBe(BigInt(a.fence.generation)+1n)}finally{await a?.release();await b?.release();await c?.release()}
 });
 it('el modo de compatibilidad incrementa si ya existe tabla de fencing',async()=>{
  let a,b;try{a=await lease(1);const previous=a.fence.generation;await a.release();
   b=await acquireBaileysTenantLease(1,{connectionString:url.toString()});expect(BigInt(b.fence.generation)).toBe(BigInt(previous)+1n);
  }finally{await a?.release();await b?.release()}
 });
 it('rechaza token obsoleto, tenant equivocado o token inválido antes de mutar',async()=>{
  let a,b;try{a=await lease(1);const old=a.fence;await a.release();b=await lease(1);let invoked=false;
   await expect(fenced(old,async()=>{invoked=true})).rejects.toThrow(/obsoleto/);expect(invoked).toBe(false);
   await expect(fenced({...b.fence,tenantId:2,generation:'999'},async()=>{invoked=true})).rejects.toThrow(/obsoleto/);
   await expect(fenced({...b.fence,instanceId:'00000000-0000-4000-8000-000000000001'},async()=>{invoked=true})).rejects.toThrow(/obsoleto/);
   for(const invalid of [null,{tenantId:0,generation:'1'},{tenantId:1,generation:'0'},{tenantId:1,generation:'01'},{tenantId:1,generation:'9223372036854775808'}])expect(()=>validateBaileysFence(invalid)).toThrow();
  }finally{await a?.release();await b?.release()}
 });
 it('rechaza coordinador en otra base aunque ambos tenants tengan la misma generación',async()=>{
  const name2='gn_fence_test_'+randomBytes(12).toString('hex');let created2=false,other,foreignLease;
  try{
   await control.query(`CREATE DATABASE "${name2}" TEMPLATE template0`);created2=true;
   const u=new URL(dsn);u.pathname='/'+name2;other=new pg.Pool({connectionString:u.toString()});
   await other.query('CREATE TABLE public.clientes(id integer PRIMARY KEY); INSERT INTO public.clientes VALUES(1)');
   const migration=readFileSync(new URL('../db/migrations/baileys_tenant_fence.sql',import.meta.url),'utf8');
   await other.query(migration);const first=(await other.query('SELECT instance_id FROM baileys_tenant_fence_identity')).rows[0].instance_id;
   await other.query(migration);expect((await other.query('SELECT instance_id FROM baileys_tenant_fence_identity')).rows[0].instance_id).toBe(first);
   foreignLease=await acquireBaileysTenantLease(1,{connectionString:u.toString(),requireFence:true});
   await pool.query('UPDATE baileys_tenant_fence SET generation=$1 WHERE tenant_id=1',[foreignLease.fence.generation]);
   const local=(await pool.query('SELECT instance_id::text AS id FROM baileys_tenant_fence_identity')).rows[0].id;
   expect(local).not.toBe(foreignLease.fence.instanceId);
   let invoked=false;await expect(fenced(foreignLease.fence,async()=>{invoked=true})).rejects.toThrow(/obsoleto/);expect(invoked).toBe(false);
  }finally{
   await foreignLease?.release();
   if(other){const n=other.totalCount;let c=0;const closed=n?new Promise(r=>other.on('remove',()=>{if(++c>=n)r()})):Promise.resolve();await other.end();await closed}
   if(created2)await control.query(`DROP DATABASE "${name2}"`);
  }
 });
 it('relevo espera transacción anterior y bloquea la escritura del token viejo',async()=>{
  let a,b,clientA,clientB,unblock,ready,notifyLost;const entered=new Promise(r=>{ready=r}),hold=new Promise(r=>{unblock=r}),lost=new Promise(r=>{notifyLost=r});
  const tagA='gn_fence_a_'+randomBytes(8).toString('hex'),tagB='gn_fence_b_'+randomBytes(8).toString('hex');
  class ClientA extends pg.Client{constructor(o){super({...o,application_name:tagA});clientA=this}}
  class ClientB extends pg.Client{constructor(o){super({...o,application_name:tagB});clientB=this}}
  let oldWork,newPending;
  try{
   a=await lease(1,{Client:ClientA,onLost:notifyLost});oldWork=fenced(a.fence,async db=>{await db.query("INSERT INTO test_fence_writes VALUES(1,'antes')");ready();await hold});await entered;
   const target=await pool.query('SELECT pid FROM pg_stat_activity WHERE pid=$1 AND application_name=$2 AND datname=current_database()',[clientA.processID,tagA]);expect(target.rows).toHaveLength(1);
   await pool.query('SELECT pg_terminate_backend($1)',[clientA.processID]);
   let timeout;try{await Promise.race([lost,new Promise((_,rej)=>{timeout=setTimeout(()=>rej(Error('coordinador no se cerró')),3000)})])}finally{clearTimeout(timeout)}
   newPending=lease(1,{Client:ClientB});
   const until=Date.now()+3000;let waiting=false;
   while(Date.now()<until){if(clientB?.processID){const r=await pool.query('SELECT wait_event_type FROM pg_stat_activity WHERE pid=$1 AND application_name=$2',[clientB.processID,tagB]);if(r.rows[0]?.wait_event_type==='Lock'){waiting=true;break}}await new Promise(r=>setTimeout(r,20))}
   expect(waiting).toBe(true);unblock();await oldWork;b=await newPending;expect(BigInt(b.fence.generation)).toBe(BigInt(a.fence.generation)+1n);
   await expect(fenced(a.fence,db=>db.query("INSERT INTO test_fence_writes VALUES(1,'obsoleto')"))).rejects.toThrow(/obsoleto/);
   await fenced(b.fence,db=>db.query("INSERT INTO test_fence_writes VALUES(1,'nuevo')"));
   expect((await pool.query('SELECT value FROM test_fence_writes ORDER BY value')).rows.map(r=>r.value)).toEqual(['antes','nuevo']);
  }finally{unblock?.();await oldWork?.catch(()=>{});if(!b&&newPending)b=await newPending.catch(()=>null);await b?.release();await a?.release()}
 });
 it('lease exigido falla cerrado cuando no existe tabla de fencing',async()=>{
  await pool.query('ALTER TABLE public.baileys_tenant_fence RENAME TO fence_temporarily_absent');
  try{await expect(lease(1)).rejects.toThrow()}finally{await pool.query('ALTER TABLE public.fence_temporarily_absent RENAME TO baileys_tenant_fence')}
  const a=await lease(1);await a.release();
 });
 it('token viejo impide auth incluso con comprobación externa simulada defectuosa',async()=>{
  let a,b;try{a=await lease(1);const old=a.fence;await a.release();b=await lease(1);
   const {useFencedPostgresTenantAuthState}=await import('../services/baileysTenantFencedAuth.js');
   const options={keyBase64:Buffer.alloc(32,9).toString('base64'),query:(...args)=>pool.query(...args),assertOwnership:async()=>{},transaction};
   const auth=await useFencedPostgresTenantAuthState(1,{...options,fence:old});
   await expect(auth.saveCreds()).rejects.toThrow(/obsoleto/);expect((await pool.query('SELECT count(*)::int AS n FROM baileys_tenant_auth')).rows[0].n).toBe(0);
   await expect(useFencedPostgresTenantAuthState(2,{...options,fence:b.fence})).rejects.toThrow(/otro tenant/);
   const correct=await useFencedPostgresTenantAuthState(1,{...options,fence:b.fence});
   await correct.saveCreds();expect((await pool.query('SELECT count(*)::int AS n FROM baileys_tenant_auth')).rows[0].n).toBe(1);
  }finally{await a?.release();await b?.release()}
 });
 it('revalidación final también rechaza una generación superada',async()=>{
  const {createBaileysPolicy}=await import('../services/baileysPolicy.js');
  const {createBaileysTenantSafety}=await import('../services/baileysTenantSafety.js');
  const safety=createBaileysTenantSafety({keyBase64:Buffer.alloc(32,7).toString('base64')});let owner;
  try{
   owner=await lease(2);await pool.query('INSERT INTO baileys_warmup_state(tenant_id,warmup_forced_ready) VALUES(2,TRUE)');
   const policy=createBaileysPolicy({guard:{checkAndReserve:async()=>({allowed:true})},safety,resolveTrusted:async()=>true,
    transactionForTenant:(_id,work)=>fenced(owner.fence,work)});
   const params={tenantId:2,jid:'5493436980000@s.whatsapp.net'};
   expect((await policy.checkBeforeSend(params)).allowed).toBe(true);
   await pool.query('UPDATE baileys_tenant_fence SET generation=generation+1 WHERE tenant_id=2');
   await expect(policy.checkBeforeSend(params)).rejects.toThrow(/obsoleto/);
  }finally{await owner?.release()}
 });
 it('si falla la escritura de una entrada fenced revierte id, contacto y límite',async()=>{
  const {createBaileysGuardPostgres}=await import('../services/baileysGuardPostgres.js');
  const guard=createBaileysGuardPostgres({keyBase64:Buffer.alloc(32,7).toString('base64')});let owner;
  try{
   owner=await lease(2);
   const tables=['baileys_guard_inbound_ids','baileys_guard_contacts','baileys_guard_limits'];
   const before=await Promise.all(tables.map(t=>pool.query(`SELECT count(*)::int AS n FROM ${t} WHERE tenant_id=2`).then(r=>r.rows[0].n)));
   const failing=work=>fenced(owner.fence,db=>work({query:(text,...args)=>{
    if(String(text).startsWith('UPDATE baileys_guard_contacts'))throw Error('fallo local simulado');
    return db.query(text,...args);
   }}));
   await expect(guard.recordInbound({tenantId:2,jid:'5493436980000@s.whatsapp.net',messageId:'rollback-test',text:'hola',messageTimestamp:Date.now(),transaction:failing})).rejects.toThrow('fallo local simulado');
   const after=await Promise.all(tables.map(t=>pool.query(`SELECT count(*)::int AS n FROM ${t} WHERE tenant_id=2`).then(r=>r.rows[0].n)));
   expect(after).toEqual(before);
  }finally{await owner?.release()}
 });
 it('runtime rechaza entrada con fencing obsoleto antes de guardar, procesar o enviar',async()=>{
  const {createBaileysTenantRuntime}=await import('../services/baileysTenantRuntime.js');
  const {createBaileysGuardPostgres}=await import('../services/baileysGuardPostgres.js');
  const {createBaileysTenantSafety}=await import('../services/baileysTenantSafety.js');
  const keyBase64=Buffer.alloc(32,7).toString('base64');
  const guard=createBaileysGuardPostgres({keyBase64}),safety=createBaileysTenantSafety({keyBase64});
  await pool.query("INSERT INTO baileys_warmup_state (tenant_id,warmup_forced_ready) VALUES (1,TRUE)");
  const socket={ev:new EventEmitter(),ws:{close:vi.fn()},readMessages:vi.fn(async()=>{}),sendPresenceUpdate:vi.fn(async()=>{}),sendMessage:vi.fn(async()=>({id:'simulado'}))};
  const results=[],inboundResults=[];
  const tracedGuard={...guard,recordInbound:async args=>{
   try{const value=await guard.recordInbound(args);inboundResults.push({ok:true});return value}
   catch(error){inboundResults.push({ok:false,error:error.message});throw error}
  }};
  const runtime=createBaileysTenantRuntime({guardStore:tracedGuard,safety,resolveTrusted:async()=>true,fencePolicyTransactions:true,
   managerDependencies:{acquireLease:(id,onLost)=>lease(id,{onLost}),loadAuth:async()=>({state:{creds:{},keys:{get:async()=>({}),set:async()=>{}}},saveCreds:async()=>{},flush:async()=>{}}),makeSocket:async()=>socket,makeQr:async()=>''},
   extractText:m=>m.message.conversation,isStop:t=>t==='STOP',buildPayload:async()=>({}),sleep:async()=>{},random:()=>0,
   handleBot:async(_payload,tenantId,{sendReply,senderDigits})=>{results.push(await sendReply({tenantId,toDigits:senderDigits,bodyText:'respuesta'}))},
  });
  try{
   await runtime.start(1);socket.ev.emit('connection.update',{connection:'open'});await vi.waitFor(()=>expect(runtime.status(1).status).toBe('connected'));
   const msg=(id,text)=>({key:{remoteJid:'5493436980000@s.whatsapp.net',id},messageTimestamp:Math.floor(Date.now()/1000),message:{conversation:text}});
   socket.ev.emit('messages.upsert',{type:'notify',messages:[msg('m1','hola')]});
   await vi.waitFor(()=>expect(results).toHaveLength(1));expect(results[0].ok).toBe(true);expect(socket.sendMessage).toHaveBeenCalledTimes(1);
   const before=(await pool.query('SELECT count(*)::int n FROM baileys_guard_attempts WHERE tenant_id=1')).rows[0].n;
   const inboundBefore=(await pool.query('SELECT count(*)::int n FROM baileys_guard_inbound_ids WHERE tenant_id=1')).rows[0].n;
   const contactsBefore=(await pool.query('SELECT * FROM baileys_guard_contacts WHERE tenant_id=1')).rows;
   // Manipulación local únicamente para simular que el token ya fue superado.
   await pool.query('UPDATE baileys_tenant_fence SET generation=generation+1 WHERE tenant_id=1');
   socket.ev.emit('messages.upsert',{type:'notify',messages:[msg('m2','otro mensaje')]});
   await vi.waitFor(()=>expect(inboundResults).toHaveLength(2));expect(inboundResults[1]).toMatchObject({ok:false});expect(inboundResults[1].error).toMatch(/obsoleto/);
   expect(results).toHaveLength(1);expect(socket.sendMessage).toHaveBeenCalledTimes(1);
   expect((await pool.query('SELECT count(*)::int n FROM baileys_guard_attempts WHERE tenant_id=1')).rows[0].n).toBe(before);
   expect((await pool.query('SELECT count(*)::int n FROM baileys_guard_inbound_ids WHERE tenant_id=1')).rows[0].n).toBe(inboundBefore);
   expect((await pool.query('SELECT * FROM baileys_guard_contacts WHERE tenant_id=1')).rows).toEqual(contactsBefore);
   // STOP no usa el fencing de reservas: incluso con generación obsoleta se registra
   // si el lease todavía parece válido. La pérdida real del lease sigue en cuarentena.
   socket.ev.emit('messages.upsert',{type:'notify',messages:[msg('m3','STOP')]});
   await vi.waitFor(async()=>expect((await pool.query('SELECT count(*)::int n FROM baileys_tenant_optout WHERE tenant_id=1')).rows[0].n).toBe(1));
   expect(socket.sendMessage).toHaveBeenCalledTimes(1);
  }finally{await runtime.stop(1)}
 });

 it('STOP capturado antes de perder el lease se persiste tras invalidar socket',async()=>{
  const {createBaileysTenantRuntime}=await import('../services/baileysTenantRuntime.js');
  const {createBaileysTenantSafety}=await import('../services/baileysTenantSafety.js');
  const safety=createBaileysTenantSafety({keyBase64:Buffer.alloc(32,19).toString('base64')});let signalLost;
  const socket={ev:new EventEmitter(),ws:{close:vi.fn()},sendMessage:vi.fn(async()=>({id:'simulado'}))};
  const runtime=createBaileysTenantRuntime({guardStore:{recordInbound:async()=>({accepted:true,respond:true}),isReplyWindowOpen:async()=>true,checkAndReserve:async()=>({allowed:true})},safety,
   resolveTrusted:async()=>true,managerDependencies:{acquireLease:(id,onLost)=>{signalLost=onLost;return lease(id,{onLost})},
    loadAuth:async()=>({state:{creds:{},keys:{get:async()=>({}),set:async()=>{}}},saveCreds:async()=>{},flush:async()=>{}}),makeSocket:async()=>socket,makeQr:async()=>''},
   extractText:m=>m.message.conversation,isStop:t=>t==='STOP',buildPayload:async()=>({}),handleBot:async()=>{throw Error('No debe ejecutar bot')},fencePolicyTransactions:true,
  });
  const jid='5493436987777@s.whatsapp.net';
  try{
   await runtime.start(2);socket.ev.emit('connection.update',{connection:'open'});await vi.waitFor(()=>expect(runtime.status(2).status).toBe('connected'));
   socket.ev.emit('messages.upsert',{type:'notify',messages:[{key:{remoteJid:jid},message:{conversation:'STOP'}}]});signalLost();
   await vi.waitFor(async()=>expect((await safety.status(2)).reason).toBe('stop_unverified'));
   expect((await safety.checkForSend({tenantId:2,jid})).error).toBe('tenant_safety_paused');
   expect((await pool.query('SELECT count(*)::int n FROM baileys_tenant_optout WHERE tenant_id=2')).rows[0].n).toBeGreaterThan(0);
   expect(socket.sendMessage).not.toHaveBeenCalled();expect(socket.ws.close).toHaveBeenCalled();
  }finally{await runtime.stop(2)}
 });

});
