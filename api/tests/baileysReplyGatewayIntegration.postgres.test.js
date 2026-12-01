/** Integración experimental solo en PostgreSQL local descartable. Sin WhatsApp real. */
import {afterAll,beforeAll,describe,expect,it,vi} from 'vitest';
import {randomBytes} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {EventEmitter} from 'node:events';
import express from 'express';
import request from 'supertest';
import pg from 'pg';

const dsn=process.env.CAMPO_OFFLINE_TEST_DATABASE_URL||'';
if(dsn){const u=new URL(dsn);if(!['postgres:','postgresql:'].includes(u.protocol)||u.hostname!=='127.0.0.1'||u.port!=='55442'||u.pathname!=='/campo_offline_test'||u.search||u.hash)throw Error('Solo PostgreSQL local descartable');}

describe.skipIf(!dsn)('respuesta experimental por entidad con gateway aislado',()=>{
 const suffix=randomBytes(12).toString('hex'),name='gn_reply_test_'+suffix,role='gn_reply_gateway_'+suffix;
 const saved={},keys=['DB_CONNECTION','JWT_SECRET','BAILEYS_MULTITENANT_ENABLED','SQL_GATEWAY_DISABLED'];
 let control,pool,gateway,apiDb,createdDb=false,createdRole=false,runtime,router,adminFactory,blockedRouter,signToken,inspect,sockets,botResults,observed,url;
 const keyBase64=Buffer.alloc(32,19).toString('base64');
 beforeAll(async()=>{
  for(const k of keys)saved[k]=process.env[k];
  control=new pg.Client({connectionString:dsn});await control.connect();
  await control.query(`CREATE ROLE "${role}" LOGIN NOINHERIT`);createdRole=true;
  await control.query(`CREATE DATABASE "${name}" TEMPLATE template0`);createdDb=true;
  url=new URL(dsn);url.pathname='/'+name;
  process.env.DB_CONNECTION=url.toString();process.env.JWT_SECRET='clave-local-ficticia-minimo-treinta-y-dos-caracteres';
  process.env.BAILEYS_MULTITENANT_ENABLED='true';process.env.SQL_GATEWAY_DISABLED='true';
  pool=new pg.Pool({connectionString:url.toString()});
  await pool.query(`CREATE TABLE public.clientes(id integer PRIMARY KEY,activo boolean,tipo text,active_business_type text); CREATE TABLE public.usuarios(id integer PRIMARY KEY,email text,nombre text,rol text,activo boolean,tenant_id integer); INSERT INTO clientes VALUES(1,true,'cooperativa_electrica','electricidad'),(2,true,'cooperativa_electrica','electricidad'); INSERT INTO usuarios VALUES(1,'a@test','A','admin',true,1),(2,'b@test','B','admin',true,2),(3,'c@test','C','tecnico',true,1)`);
  for(const file of ['baileys_tenant_auth.sql','baileys_tenant_fence.sql','baileys_guard.sql','baileys_warmup_state.sql','baileys_tenant_safety.sql','baileys_trusted_contacts.sql','baileys_session_admin.sql','baileys_tenant_delivery_ledger.sql','baileys_tenant_response_outbox.sql','baileys_tenant_inbound_journal.sql'])
   await pool.query(readFileSync(new URL('../db/migrations/'+file,import.meta.url),'utf8'));
  await pool.query(`REVOKE CREATE ON SCHEMA public FROM PUBLIC; REVOKE CREATE ON DATABASE "${name}" FROM PUBLIC`);
  await pool.query('INSERT INTO baileys_warmup_state(tenant_id,warmup_forced_ready) VALUES(1,true),(2,true)');
  const gw=new URL(url);gw.username=role;gw.password='';gateway=new pg.Client({connectionString:gw.toString()});await gateway.connect();
  apiDb=await import('../db/neon.js');
  const {createBaileysTenantRuntime}=await import('../services/baileysTenantRuntime.js');
  const {createBaileysGuardPostgres}=await import('../services/baileysGuardPostgres.js');
  const {createBaileysTenantSafety}=await import('../services/baileysTenantSafety.js');
  const {createBaileysTrustedContacts}=await import('../services/baileysTrustedContacts.js');
  const {createBaileysDeliveryLedger}=await import('../services/baileysDeliveryLedger.js');
  const {acquireBaileysTenantLease}=await import('../services/baileysTenantLease.js');
  const {useFencedPostgresTenantAuthState}=await import('../services/baileysTenantFencedAuth.js');
  ({inspectBaileysGatewayIsolation:inspect}=await import('../services/baileysGatewayIsolationPreflight.js'));
  ({default:router}=await import('../routes/sql.js'));
  ({createBaileysTenantAdminRouter:adminFactory,default:blockedRouter}=await import('../routes/baileysTenantAdmin.js'));
  ({signToken}=await import('../middleware/auth.js')); 
  const baseGuard=createBaileysGuardPostgres({keyBase64}),safety=createBaileysTenantSafety({keyBase64}),trusted=createBaileysTrustedContacts({keyBase64});
  observed=[];const guard={...baseGuard,recordInbound:async args=>{const result=await baseGuard.recordInbound(args);observed.push({id:args.tenantId,result});return result}};
  sockets={};botResults=[];let clock=100000;
  runtime=createBaileysTenantRuntime({guardStore:guard,safety,resolveTrusted:trusted.isTrusted,fencePolicyTransactions:true,
   deliveryLedger:createBaileysDeliveryLedger({keyBase64}),sleep:async ms=>{clock+=ms},now:()=>clock,random:()=>0,
   managerDependencies:{
    acquireLease:(id,onLost)=>acquireBaileysTenantLease(id,{onLost,connectionString:url.toString(),requireFence:true}),
    loadAuth:(id,{assertOwnership,fence})=>useFencedPostgresTenantAuthState(id,{assertOwnership,fence,keyBase64}),
    makeSocket:async({tenantId,auth})=>{const sock={auth,ev:new EventEmitter(),ws:{close:vi.fn()},readMessages:vi.fn(async()=>{}),sendPresenceUpdate:vi.fn(async()=>{}),sendMessage:vi.fn(async()=>({id:'simulado'}))};sockets[tenantId]=sock;return sock},
    makeQr:async()=>'',
   },
   extractText:m=>m.message.conversation||'',isStop:text=>text==='STOP',buildPayload:async()=>({}),
   handleBot:async(_payload,id,{sendReply,senderDigits})=>{
    const cross=await sendReply({tenantId:id===1?2:1,toDigits:senderDigits,bodyText:'no enviar'});
    const result=await sendReply({tenantId:id,toDigits:senderDigits,bodyText:`respuesta ${id}`});
    botResults.push({id,cross,result});
   },
  });
 });
 afterAll(async()=>{
  if(runtime)await Promise.all([runtime.stop(1),runtime.stop(2)]);
  await gateway?.end();
  async function close(p){if(!p)return;const n=p.totalCount;let i=0;const done=n?new Promise(r=>p.on('remove',()=>{if(++i>=n)r()})):Promise.resolve();await p.end();await done}
  await close(apiDb?.pool);await close(pool);
  if(createdDb)await control.query(`DROP DATABASE "${name}"`);
  if(createdRole)await control.query(`DROP ROLE "${role}"`);
  await control?.end();
  for(const [k,v] of Object.entries(saved)){if(v===undefined)delete process.env[k];else process.env[k]=v}
 });
 it('respuestas aisladas con lease, fencing, libro, política y gateway restringido',async()=>{
  expect(await inspect({query:(...args)=>gateway.query(...args)})).toEqual({passed:true,issues:[],missingTables:0});
  for(const sql of ['SELECT * FROM public.baileys_tenant_auth','DELETE FROM public.baileys_tenant_delivery_ledger'])
   await expect(gateway.query(sql)).rejects.toMatchObject({code:'42501'});
  const app=express();app.use(express.json());app.use('/api/sql',router);
  app.use('/baileys',adminFactory({enforcementReady:true,runtime}));app.use('/blocked',blockedRouter);
  const token=(userId,tenant_id)=>signToken({userId,tenant_id});
  for(const path of ['query','location'])await request(app).post('/api/sql/'+path).send({query:'SELECT 1'}).expect(503);
  await request(app).post('/blocked/connection/start').set('Authorization',`Bearer ${token(1,1)}`).send({}).expect(503);
  await request(app).post('/baileys/connection/start').send({}).expect(401);
  await request(app).post('/baileys/connection/start').set('Authorization',`Bearer ${token(3,1)}`).send({}).expect(403);
  await request(app).post('/baileys/connection/start').set('Authorization',`Bearer ${token(1,2)}`).send({}).expect(403);
  for(const id of [1,2]){const r=await request(app).post('/baileys/connection/start').set('Authorization',`Bearer ${token(id,id)}`).send({}).expect(200);expect(r.body).toMatchObject({ok:true,tenant_id:id});}
  expect((await pool.query('SELECT tenant_id,usuario_id,action FROM baileys_session_admin_audit ORDER BY id')).rows).toEqual([{tenant_id:1,usuario_id:1,action:'start_request'},{tenant_id:2,usuario_id:2,action:'start_request'}]);
  for(const s of Object.values(sockets))s.ev.emit('connection.update',{connection:'open'});
  await vi.waitFor(()=>{expect(runtime.status(1).status).toBe('connected');expect(runtime.status(2).status).toBe('connected')});
  for(const socket of Object.values(sockets))socket.ev.emit('creds.update',{});
  await vi.waitFor(async()=>expect((await pool.query("SELECT tenant_id FROM baileys_tenant_auth WHERE category='creds' ORDER BY tenant_id")).rows).toEqual([{tenant_id:1},{tenant_id:2}]));
  const jid='5493436980000@s.whatsapp.net',msg=id=>({key:{remoteJid:jid,id},messageTimestamp:Math.floor(Date.now()/1000),message:{conversation:'hola'}});
  sockets[1].ev.emit('messages.upsert',{type:'notify',messages:[msg('mismo-evento')]});
  sockets[2].ev.emit('messages.upsert',{type:'notify',messages:[msg('mismo-evento')]});
  await vi.waitFor(()=>expect(botResults).toHaveLength(2),{timeout:5000});
  for(const x of botResults){expect(x.cross).toMatchObject({ok:false,error:'recipient_context_mismatch'});expect(x.result.ok).toBe(true)}
  for(const id of [1,2])expect(sockets[id].sendMessage).toHaveBeenCalledWith(jid,{text:`respuesta ${id}`});
  expect((await pool.query('SELECT tenant_id,state FROM public.baileys_tenant_delivery_ledger ORDER BY tenant_id')).rows)
   .toEqual([{tenant_id:1,state:'transport_returned'},{tenant_id:2,state:'transport_returned'}]);
  sockets[1].ev.emit('messages.upsert',{type:'notify',messages:[msg('mismo-evento')]});
  await vi.waitFor(()=>expect(observed.some(x=>x.id===1&&x.result.reason==='duplicate_event')).toBe(true));
  expect(sockets[1].sendMessage).toHaveBeenCalledTimes(1);
  sockets[1].ev.emit('messages.upsert',{type:'notify',messages:[{key:{remoteJid:jid},message:{conversation:'STOP'}}]});
  await vi.waitFor(async()=>expect((await pool.query('SELECT tenant_id FROM baileys_tenant_optout')).rows).toEqual([{tenant_id:1}]));
  expect(sockets[1].sendMessage).toHaveBeenCalledTimes(1);
  const stopped=msg('despues-stop');stopped.message.conversation='consulta nueva';
  sockets[1].ev.emit('messages.upsert',{type:'notify',messages:[stopped]});
  await vi.waitFor(()=>expect(botResults.filter(x=>x.id===1)).toHaveLength(2));
  expect(botResults.filter(x=>x.id===1).at(-1).result).toMatchObject({ok:false,error:'contact_opted_out'});
  expect(sockets[1].sendMessage).toHaveBeenCalledTimes(1);
  const other=msg('otro-evento');other.message.conversation='otra consulta';sockets[2].ev.emit('messages.upsert',{type:'notify',messages:[other]});
  await vi.waitFor(()=>expect(sockets[2].sendMessage).toHaveBeenCalledTimes(2),{timeout:5000});
 },15000);
});
