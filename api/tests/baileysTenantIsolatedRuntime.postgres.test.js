/** Ensayo experimental solo PostgreSQL local descartable; sockets y bot simulados. */
import {afterAll,beforeAll,describe,expect,it,vi} from 'vitest';
import {randomBytes} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {EventEmitter} from 'node:events';
import pg from 'pg';
// Detecta cualquier fallback inesperado a las funciones globales de BD.
vi.mock('../db/neon.js',()=>({rawQuery:()=>{throw Error('pool global no permitido')},query:()=>{throw Error('pool global no permitido')},withTransaction:()=>{throw Error('pool global no permitido')}}));
import {createBaileysTenantIsolatedRuntime} from '../services/baileysTenantIsolatedRuntime.js';
import {acquireBaileysTenantLease} from '../services/baileysTenantLease.js';
import {inspectBaileysGatewayIsolation} from '../services/baileysGatewayIsolationPreflight.js';
const dsn=process.env.CAMPO_OFFLINE_TEST_DATABASE_URL||'';
if(dsn){const u=new URL(dsn);if(!['postgres:','postgresql:'].includes(u.protocol)||u.hostname!=='127.0.0.1'||u.port!=='55442'||u.pathname!=='/campo_offline_test'||u.search||u.hash)throw Error('Solo PostgreSQL local descartable');}
describe.skipIf(!dsn)('runtime inyectado con roles PG separados',()=>{
 const suffix=randomBytes(12).toString('hex'),name='gn_split_test_'+suffix,rr='gn_baileys_'+suffix,gr='gn_gateway_'+suffix;
 const key=Buffer.alloc(32,18).toString('base64'),sockets={},results=[];
 let control,owner,runtimePool,gateway,runtime,runtimeUrl,createdDb=false,createdR=false,createdG=false;
 beforeAll(async()=>{
  control=new pg.Client({connectionString:dsn});await control.connect();
  await control.query(`CREATE ROLE "${rr}" LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS`);createdR=true;
  await control.query(`CREATE ROLE "${gr}" LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS`);createdG=true;
  await control.query(`CREATE DATABASE "${name}" TEMPLATE template0`);createdDb=true;
  const base=new URL(dsn);base.pathname='/'+name;owner=new pg.Pool({connectionString:base.toString()});
  await owner.query('CREATE TABLE public.clientes(id integer PRIMARY KEY); CREATE TABLE public.usuarios(id integer PRIMARY KEY); INSERT INTO clientes VALUES(1),(2)');
  for(const file of ['baileys_tenant_auth.sql','baileys_tenant_fence.sql','baileys_guard.sql','baileys_warmup_state.sql','baileys_tenant_safety.sql','baileys_trusted_contacts.sql','baileys_session_admin.sql','baileys_tenant_delivery_ledger.sql','baileys_tenant_response_outbox.sql','baileys_tenant_inbound_journal.sql'])
   await owner.query(readFileSync(new URL('../db/migrations/'+file,import.meta.url),'utf8'));
  await owner.query(`REVOKE CREATE ON SCHEMA public FROM PUBLIC; REVOKE CREATE ON DATABASE "${name}" FROM PUBLIC`);
  await owner.query('INSERT INTO baileys_warmup_state(tenant_id,warmup_forced_ready) VALUES(1,true),(2,true)');
  // Ensayo parcial: acceso a tablas Baileys, no owner, no DDL. No es política de producción.
  await owner.query(`GRANT USAGE ON SCHEMA public TO "${rr}"; GRANT SELECT ON public.clientes,public.usuarios TO "${rr}"`);
  const tables=['baileys_tenant_auth','baileys_tenant_fence','baileys_tenant_fence_identity','baileys_tenant_safety','baileys_tenant_optout','baileys_tenant_safety_audit','baileys_trusted_contacts','baileys_trusted_contacts_audit','baileys_tenant_delivery_ledger','baileys_tenant_response_outbox','baileys_tenant_inbound_journal','baileys_guard_contacts','baileys_guard_inbound_ids','baileys_guard_limits','baileys_guard_attempts','baileys_warmup_state','baileys_admin_audit','baileys_session_admin_audit'];
  await owner.query(`GRANT SELECT,INSERT,UPDATE,DELETE ON ${tables.map(t=>'public.'+t).join(',')} TO "${rr}"`);
  await owner.query(`GRANT USAGE,SELECT ON ALL SEQUENCES IN SCHEMA public TO "${rr}"`);
  const url=new URL(base);url.username=rr;url.password='';runtimeUrl=url.toString();runtimePool=new pg.Pool({connectionString:runtimeUrl});
  const g=new URL(base);g.username=gr;g.password='';gateway=new pg.Client({connectionString:g.toString()});await gateway.connect();
  const db={query:(...args)=>runtimePool.query(...args),transaction:async work=>{
   const c=await runtimePool.connect();try{await c.query('BEGIN');const v=await work(c);await c.query('COMMIT');return v}
   catch(e){await c.query('ROLLBACK');throw e}finally{c.release()}
  }};
  let clock=100000;
  runtime=createBaileysTenantIsolatedRuntime({db,guardKeyBase64:key,authKeyBase64:key,
   sleep:async ms=>{clock+=ms},now:()=>clock,random:()=>0,
   managerDependencies:{acquireLease:(id,onLost)=>acquireBaileysTenantLease(id,{onLost,connectionString:runtimeUrl,requireFence:true}),
    makeSocket:async({tenantId,auth})=>{const s={auth,ev:new EventEmitter(),ws:{close:vi.fn()},readMessages:vi.fn(async()=>{}),sendPresenceUpdate:vi.fn(async()=>{}),sendMessage:vi.fn(async()=>({id:'simulado'}))};sockets[tenantId]=s;return s},makeQr:async()=>''},
   extractText:m=>m.message.conversation||'',isStop:text=>text==='STOP',buildPayload:async()=>({}),
   handleBot:async(_p,id,{sendReply,senderDigits})=>{results.push({id,result:await sendReply({tenantId:id,toDigits:senderDigits,bodyText:`respuesta ${id}`})})},
  });
 });
 afterAll(async()=>{
  if(runtime)await Promise.all([runtime.stop(1),runtime.stop(2)]);
  await gateway?.end();await runtimePool?.end();await owner?.end();
  if(createdDb)await control.query(`DROP DATABASE "${name}"`);
  if(createdR)await control.query(`DROP ROLE "${rr}"`);if(createdG)await control.query(`DROP ROLE "${gr}"`);await control?.end();
 });
 it('responde por tenant usando solo el pool dedicado; gateway no accede',async()=>{
  const meta=await runtimePool.query('SELECT current_user AS u,rolsuper,rolcreatedb,rolcreaterole,rolbypassrls FROM pg_roles WHERE rolname=current_user');
  expect(meta.rows[0]).toEqual({u:rr,rolsuper:false,rolcreatedb:false,rolcreaterole:false,rolbypassrls:false});
  await expect(runtimePool.query('CREATE TABLE public.no_permitido(id int)')).rejects.toMatchObject({code:'42501'});
  expect(await inspectBaileysGatewayIsolation({query:(...a)=>gateway.query(...a)})).toEqual({passed:true,issues:[],missingTables:0});
  await expect(gateway.query('SELECT * FROM public.baileys_tenant_auth')).rejects.toMatchObject({code:'42501'});
  await Promise.all([runtime.start(1),runtime.start(2)]);
  for(const s of Object.values(sockets))s.ev.emit('connection.update',{connection:'open'});
  await vi.waitFor(()=>{expect(runtime.status(1).status).toBe('connected');expect(runtime.status(2).status).toBe('connected')});
  for(const s of Object.values(sockets))s.ev.emit('creds.update',{});
  await vi.waitFor(async()=>expect((await owner.query("SELECT tenant_id FROM baileys_tenant_auth WHERE category='creds' ORDER BY tenant_id")).rows).toEqual([{tenant_id:1},{tenant_id:2}]));
  const jid='5493436980000@s.whatsapp.net';
  for(const id of [1,2])sockets[id].ev.emit('messages.upsert',{type:'notify',messages:[{key:{remoteJid:jid,id:'same'},messageTimestamp:Math.floor(Date.now()/1000),message:{conversation:'hola'}}]});
  await vi.waitFor(()=>expect(results).toHaveLength(2),{timeout:5000});
  for(const r of results)expect(r.result.ok).toBe(true);
  for(const id of [1,2])expect(sockets[id].sendMessage).toHaveBeenCalledWith(jid,{text:`respuesta ${id}`});
  expect((await owner.query('SELECT tenant_id,state FROM baileys_tenant_delivery_ledger ORDER BY tenant_id')).rows).toEqual([{tenant_id:1,state:'transport_returned'},{tenant_id:2,state:'transport_returned'}]);
 },15000);
});
