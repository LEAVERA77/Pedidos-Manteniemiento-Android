/* Servidor TLS de pruebas local explícito, no ejecutar en Neon. */
import {describe,it,expect,beforeAll,afterAll,vi} from 'vitest';
import {readFileSync} from 'node:fs';
import {randomBytes} from 'node:crypto';
import pg from 'pg';
import {EventEmitter} from 'node:events';
vi.mock('../db/neon.js',()=>({rawQuery:()=>{throw Error('pool global no permitido')},query:()=>{throw Error('pool global no permitido')},withTransaction:()=>{throw Error('pool global no permitido')}}));
import {ExperimentalChannelBindingClient} from '../db/pgRequireChannelBindingExperimental.js';
import {createBaileysTenantIsolatedRuntime} from '../services/baileysTenantIsolatedRuntime.js';
import {acquireBaileysTenantLease} from '../services/baileysTenantLease.js';
import {createExperimentalSeparatedPools as create} from '../staging/baileysSeparatedPools.js';
const cert=process.env.PG_CHANNEL_BIND_TEST_CERT||'';
if(cert&&cert!=='/home/user/pg-test-cert.pem')throw Error('Solo fixture local explícita');
const tables=['baileys_tenant_auth','baileys_tenant_fence','baileys_tenant_fence_identity','baileys_tenant_safety','baileys_tenant_optout','baileys_tenant_safety_audit','baileys_trusted_contacts','baileys_trusted_contacts_audit','baileys_tenant_delivery_ledger','baileys_tenant_response_outbox','baileys_tenant_inbound_journal','baileys_guard_contacts','baileys_guard_inbound_ids','baileys_guard_limits','baileys_guard_attempts','baileys_warmup_state','baileys_admin_audit','baileys_session_admin_audit'];
describe.skipIf(!cert)('pools independientes con PostgreSQL TLS local',()=>{
 const suffix=randomBytes(12).toString('hex'),name='gn_pool_test_'+suffix,rr='gn_pool_runtime_'+suffix,gr='gn_pool_gateway_'+suffix;
 let admin,owner,r,g,createdDb=false,createdR=false,createdG=false;
 const config=(user,database)=>({host:'127.0.0.1',port:55443,user,password:'local_disposable_test_only',database,enableChannelBinding:true,ssl:{rejectUnauthorized:true,servername:'127.0.0.1',ca:readFileSync(cert)}});
 beforeAll(async()=>{
  admin=new pg.Client(config('test_local','campo_offline_test'));await admin.connect();
  await admin.query(`CREATE ROLE "${rr}" LOGIN NOINHERIT PASSWORD 'local_disposable_test_only'`);createdR=true;
  await admin.query(`CREATE ROLE "${gr}" LOGIN NOINHERIT PASSWORD 'local_disposable_test_only'`);createdG=true;
  await admin.query(`CREATE DATABASE "${name}" TEMPLATE template0`);createdDb=true;
  owner=new pg.Client(config('test_local',name));await owner.connect();
  await owner.query('CREATE TABLE public.clientes(id integer PRIMARY KEY); CREATE TABLE public.usuarios(id integer PRIMARY KEY); INSERT INTO clientes VALUES(1),(2)');
  for(const f of ['baileys_tenant_auth.sql','baileys_tenant_fence.sql','baileys_guard.sql','baileys_warmup_state.sql','baileys_tenant_safety.sql','baileys_trusted_contacts.sql','baileys_session_admin.sql','baileys_tenant_delivery_ledger.sql','baileys_tenant_response_outbox.sql','baileys_tenant_inbound_journal.sql'])
   await owner.query(readFileSync(new URL('../db/migrations/'+f,import.meta.url),'utf8'));
  await owner.query('INSERT INTO baileys_warmup_state(tenant_id,warmup_forced_ready) VALUES(1,true),(2,true); CREATE TABLE public.gn_sample(v text)');
  await owner.query(`REVOKE CREATE ON SCHEMA public FROM PUBLIC; REVOKE CREATE ON DATABASE "${name}" FROM PUBLIC`);
  await owner.query(`GRANT SELECT,INSERT ON public.gn_sample TO "${rr}"; GRANT SELECT ON public.clientes,public.usuarios TO "${rr}"`);
  await owner.query(`GRANT SELECT,INSERT,UPDATE,DELETE ON ${tables.map(t=>'public.'+t).join(',')} TO "${rr}"`);
  r=config(rr,name);g=config(gr,name);
 });
 afterAll(async()=>{await owner?.end();if(createdDb)await admin.query(`DROP DATABASE "${name}"`);if(createdR)await admin.query(`DROP ROLE "${rr}"`);if(createdG)await admin.query(`DROP ROLE "${gr}"`);await admin?.end()});
 it('verifica roles distintos y ejecuta transacciones en el pool de runtime',async()=>{
  const pair=await create({runtimeConfig:r,gatewayConfig:g});
  try{
   expect((await pair.runtimeDb.query('SELECT current_user AS u')).rows[0].u).toBe(rr);
   await pair.runtimeDb.transaction(db=>db.query("INSERT INTO gn_sample VALUES('ficticio')"));
   await expect(pair.runtimeDb.transaction(async db=>{await db.query("INSERT INTO gn_sample VALUES('rollback')");throw Error('ficticio')})).rejects.toThrow('ficticio');
   await expect(pair.runtimeDb.transaction(async db=>{await db.query("INSERT INTO gn_sample VALUES('abortada')");try{await db.query('SELECT * FROM inexistente')}catch{}return 'no confirmado'})).rejects.toThrow('Transacción no confirmada');
   expect((await owner.query('SELECT v FROM gn_sample')).rows).toEqual([{v:'ficticio'}]);
   expect((await pair.inspectGateway()).passed).toBe(true);
  }finally{await pair.close()}
 });
 it('runtime simulado usa el pool separado y coordinación SCRAM-PLUS',async()=>{
  const pair=await create({runtimeConfig:r,gatewayConfig:g}),sockets={},results=[];
  const key=Buffer.alloc(32,20).toString('base64');let clock=100000;
  class LeaseClient extends ExperimentalChannelBindingClient {constructor(){super({...r,application_name:'test_lease'})}}
  const runtime=createBaileysTenantIsolatedRuntime({db:pair.runtimeDb,guardKeyBase64:key,authKeyBase64:key,sleep:async ms=>{clock+=ms},now:()=>clock,random:()=>0,
   managerDependencies:{acquireLease:(id,onLost)=>acquireBaileysTenantLease(id,{onLost,requireFence:true,Client:LeaseClient,connectionString:`postgresql://${rr}:local_disposable_test_only@127.0.0.1:55443/${name}`}),
    makeSocket:async({tenantId,auth})=>{const sock={auth,ev:new EventEmitter(),ws:{close:vi.fn()},readMessages:vi.fn(async()=>{}),sendPresenceUpdate:vi.fn(async()=>{}),sendMessage:vi.fn(async()=>({id:'simulado'}))};sockets[tenantId]=sock;return sock},makeQr:async()=>''},
   extractText:m=>m.message.conversation||'',isStop:t=>t==='STOP',buildPayload:async()=>({}),
   handleBot:async(_p,id,{sendReply,senderDigits})=>results.push(await sendReply({tenantId:id,toDigits:senderDigits,bodyText:`respuesta ${id}`})),
  });
  try{
   await Promise.all([runtime.start(1),runtime.start(2)]);
   for(const s of Object.values(sockets))s.ev.emit('connection.update',{connection:'open'});
   await vi.waitFor(()=>{expect(runtime.status(1).status).toBe('connected');expect(runtime.status(2).status).toBe('connected')});
   const jid='5493436980000@s.whatsapp.net';
   for(const id of [1,2])sockets[id].ev.emit('messages.upsert',{type:'notify',messages:[{key:{remoteJid:jid,id:'pool-test'},messageTimestamp:Math.floor(Date.now()/1000),message:{conversation:'hola'}}]});
   await vi.waitFor(()=>expect(results).toHaveLength(2),{timeout:5000});for(const result of results)expect(result.ok).toBe(true);
   for(const id of [1,2])expect(sockets[id].sendMessage).toHaveBeenCalledWith(jid,{text:`respuesta ${id}`});
  }finally{await Promise.all([runtime.stop(1),runtime.stop(2)]);await pair.close()}
 },15000);
 it('deniega gateway con privilegio indebido y credenciales o TLS erróneos',async()=>{
  await owner.query(`GRANT SELECT ON public.baileys_tenant_auth TO "${gr}"`);
  try{await expect(create({runtimeConfig:r,gatewayConfig:g})).rejects.toThrow('BAILEYS_POOLS_NO_VERIFICADOS')}
  finally{await owner.query(`REVOKE SELECT ON public.baileys_tenant_auth FROM "${gr}"`)}
  await expect(create({runtimeConfig:r,gatewayConfig:{...g,password:'erronea'}})).rejects.toThrow('BAILEYS_POOLS_NO_VERIFICADOS');
  await expect(create({runtimeConfig:r,gatewayConfig:{...g,ssl:{...g.ssl,ca:undefined}}})).rejects.toThrow('BAILEYS_POOLS_NO_VERIFICADOS');
 },15000);
});
