/** Solo PostgreSQL local descartable. No conecta ni envía a WhatsApp. */
import {afterAll,beforeAll,describe,expect,it,vi} from 'vitest';
import {EventEmitter} from 'node:events';
import {randomBytes} from 'node:crypto';
import {readFileSync} from 'node:fs';
import pg from 'pg';
import {acquireBaileysTenantLease} from '../services/baileysTenantLease.js';
const dsn=process.env.CAMPO_OFFLINE_TEST_DATABASE_URL||'';
if(dsn){const u=new URL(dsn);if(!['postgres:','postgresql:'].includes(u.protocol)||u.hostname!=='127.0.0.1'||u.port!=='55442'||u.pathname!=='/campo_offline_test'||u.search||u.hash)throw Error('Solo PostgreSQL local descartable');}
describe.skipIf(!dsn)('outbox cifrada experimental: sin transporte real',()=>{
 let control,pool,url,created=false,createBaileysResponseOutbox,createRuntime,createGuard,apiDb;
 const originalDb=process.env.DB_CONNECTION;
 const name='gn_outbox_test_'+randomBytes(12).toString('hex');
 const keyBase64=Buffer.alloc(32,12).toString('base64');
 const payload=(id='evento-ficticio')=>({jid:'5493436980000@s.whatsapp.net',eventId:id,responseIndex:0,text:'Respuesta ficticia privada',inboundAt:1700000000000});
 const lease=id=>acquireBaileysTenantLease(id,{connectionString:url,requireFence:true});
 async function tx(work){const c=await pool.connect();try{await c.query('BEGIN');const result=await work(c);await c.query('COMMIT');return result}catch(e){await c.query('ROLLBACK');throw e}finally{c.release()}}
 const store=()=>createBaileysResponseOutbox({keyBase64,transaction:tx});
 beforeAll(async()=>{
  control=new pg.Client({connectionString:dsn});await control.connect();await control.query(`CREATE DATABASE "${name}" TEMPLATE template0`);created=true;
  const u=new URL(dsn);u.pathname='/'+name;url=u.toString();pool=new pg.Pool({connectionString:url});
  process.env.DB_CONNECTION=url;apiDb=await import('../db/neon.js');
  ({createBaileysResponseOutbox}=await import('../services/baileysResponseOutbox.js'));
  ({createBaileysTenantRuntime:createRuntime}=await import('../services/baileysTenantRuntime.js'));
  ({createBaileysGuard:createGuard}=await import('../services/baileysGuard.js'));
  await pool.query('CREATE TABLE public.clientes(id INTEGER PRIMARY KEY); CREATE TABLE public.usuarios(id INTEGER PRIMARY KEY); INSERT INTO public.clientes VALUES(1),(2)');
  for(const f of ['baileys_tenant_fence.sql','baileys_tenant_response_outbox.sql','baileys_warmup_state.sql']){
   const ddl=readFileSync(new URL('../db/migrations/'+f,import.meta.url),'utf8');await pool.query(ddl);await pool.query(ddl);
  }
  await pool.query('INSERT INTO baileys_warmup_state(tenant_id,warmup_forced_ready) VALUES(1,true),(2,true)');
 });
 afterAll(async()=>{await apiDb?.pool.end();await pool?.end();if(created)await control.query(`DROP DATABASE "${name}"`);await control?.end();if(originalDb===undefined)delete process.env.DB_CONNECTION;else process.env.DB_CONNECTION=originalDb});
 it('prepara una vez, aísla entidad y conserva el contenido cifrado',async()=>{
  let a,b;try{a=await lease(1);b=await lease(2);const box=store(),p=payload('privado-uno');
   const first=await box.prepare({fence:a.fence,payload:p});expect(first).toMatchObject({created:true,state:'prepared'});
   expect(await box.prepare({fence:a.fence,payload:p})).toEqual({...first,created:false});
   await expect(box.prepare({fence:a.fence,payload:{...p,text:'otro'}})).rejects.toThrow(/otro contenido/);
   const other=await box.prepare({fence:b.fence,payload:p});expect(other.id).not.toBe(first.id);
   expect(await box.inspect({fence:a.fence,id:first.id})).toEqual({id:first.id,state:'prepared',payload:p});
   expect(await box.inspect({fence:b.fence,id:first.id})).toBeNull();
   const r=(await pool.query("SELECT encode(ciphertext,'hex') AS cipher,encode(payload_mac,'hex') AS mac,encode(response_id,'hex') AS id FROM baileys_tenant_response_outbox WHERE tenant_id=1 AND response_id=decode($1,'hex')",[first.id])).rows[0];
   for(const x of Object.values(r)){const txt=Buffer.from(x,'hex').toString('utf8');expect(txt).not.toContain(p.text);expect(txt).not.toContain('3436980000');expect(txt).not.toContain(p.eventId)}
  }finally{await a?.release();await b?.release()}
 });
 it('tras caída antes del intento queda preparada; tras iniciarlo queda incierta y no se reinicia',async()=>{
  let owner;try{owner=await lease(1);const p=payload('reinicio'),fence=owner.fence;
   const {id}=await store().prepare({fence,payload:p});
   expect((await store().list({fence,state:'prepared'})).map(x=>x.id)).toContain(id);
   expect((await store().inspect({fence,id})).payload).toEqual(p);
   const runs=await Promise.all(Array.from({length:6},()=>store().beginAttempt({fence,id})));
   expect(runs.filter(x=>x.started)).toHaveLength(1);expect((await store().list({fence,state:'attempt_started'})).map(x=>x.id)).toContain(id);
   expect(await store().beginAttempt({fence,id})).toEqual({started:false});
   const token=runs.find(x=>x.started).attemptToken;
   await owner.release();owner=await lease(1);
   await expect(store().markTransportReturned({fence,id,attemptToken:token})).rejects.toThrow(/obsoleto/);
   expect(await store().beginAttempt({fence:owner.fence,id})).toEqual({started:false});
   expect((await store().inspect({fence:owner.fence,id})).state).toBe('attempt_started');
   await expect(store().markTransportReturned({fence:owner.fence,id,attemptToken:randomBytes(32).toString('base64url')})).rejects.toThrow(/no verificable/);
  }finally{await owner?.release()}
 });
 it('marcar retorno requiere el token correcto y nunca significa entrega',async()=>{
  let owner;try{owner=await lease(1);const fence=owner.fence,box=store(),{id}=await box.prepare({fence,payload:payload('confirmacion')});
   const started=await box.beginAttempt({fence,id});
   await expect(box.markTransportReturned({fence,id,attemptToken:randomBytes(32).toString('base64url')})).rejects.toThrow(/no verificable/);
   expect(await box.markTransportReturned({fence,id,attemptToken:started.attemptToken})).toEqual({state:'transport_returned'});
   await expect(box.markTransportReturned({fence,id,attemptToken:started.attemptToken})).rejects.toThrow(/no verificable/);
   expect(await box.beginAttempt({fence,id})).toEqual({started:false});
  }finally{await owner?.release()}
 });
 it('una generación obsoleta o de otra entidad no puede leer ni mutar',async()=>{
  let owner,other;try{owner=await lease(1);other=await lease(2);const old=owner.fence,box=store(),{id}=await box.prepare({fence:old,payload:payload('lease')});
   await owner.release();owner=await lease(1);
   await expect(box.inspect({fence:old,id})).rejects.toThrow(/obsoleto/);
   await expect(box.beginAttempt({fence:old,id})).rejects.toThrow(/obsoleto/);
   expect(await box.beginAttempt({fence:other.fence,id})).toEqual({started:false});
   expect((await box.inspect({fence:owner.fence,id})).state).toBe('prepared');
  }finally{await owner?.release();await other?.release()}
 });
 it('con clave equivocada o bytes alterados falla cerrado sin cambiar el estado',async()=>{
  let owner;try{owner=await lease(1);const fence=owner.fence,box=store(),{id}=await box.prepare({fence,payload:payload('corrupto')});
   const wrong=createBaileysResponseOutbox({keyBase64:Buffer.alloc(32,13).toString('base64'),transaction:tx});
   await expect(wrong.inspect({fence,id})).rejects.toThrow(/ilegible/);
   await pool.query("UPDATE baileys_tenant_response_outbox SET auth_tag=decode(repeat('00',16),'hex') WHERE tenant_id=1 AND response_id=decode($1,'hex')",[id]);
   await expect(box.beginAttempt({fence,id})).rejects.toThrow(/ilegible/);
   expect((await pool.query("SELECT state FROM baileys_tenant_response_outbox WHERE tenant_id=1 AND response_id=decode($1,'hex')",[id])).rows[0].state).toBe('prepared');
  }finally{await owner?.release()}
 });
 it('si la transacción falla, no marca intento iniciado ni descarta la respuesta',async()=>{
  let owner;try{owner=await lease(1);const fence=owner.fence,box=store(),{id}=await box.prepare({fence,payload:payload('rollback')});
   const failing=createBaileysResponseOutbox({keyBase64,transaction:work=>tx(async db=>{await work(db);throw Error('fallo simulado')})});
   await expect(failing.beginAttempt({fence,id})).rejects.toThrow('fallo simulado');
   expect((await box.inspect({fence,id})).state).toBe('prepared');
  }finally{await owner?.release()}
 });
 it('sin tabla falla cerrado, sin pretender que la lista está vacía',async()=>{
  let owner;try{owner=await lease(1);const fence=owner.fence,box=store();
   await pool.query('ALTER TABLE baileys_tenant_response_outbox RENAME TO outbox_ausente_temporal');
   try{await expect(box.list({fence,state:'prepared'})).rejects.toThrow();await expect(box.prepare({fence,payload:payload('sin-tabla')})).rejects.toThrow()}
   finally{await pool.query('ALTER TABLE outbox_ausente_temporal RENAME TO baileys_tenant_response_outbox')}
  }finally{await owner?.release()}
 });
 it('runtime experimental conecta outbox fenced y no reenvía tras fallo incierto y reinicio simulado',async()=>{
  const box=store(),outcomes=[],sockets=[];const jid='5493436980000@s.whatsapp.net';
  const settings={responseOutbox:box,transaction:tx,fencePolicyTransactions:true,
   guardStore:{recordInbound:async()=>({accepted:true,respond:true}),isReplyWindowOpen:async()=>true,checkAndReserve:async()=>({allowed:true})},
   safety:{recordStop:async()=>{},pauseTenant:async()=>{},checkForSend:async()=>({allowed:true})},resolveTrusted:async()=>true,
   managerDependencies:{acquireLease:id=>lease(id),loadAuth:async()=>({state:{creds:{},keys:{get:async()=>({}),set:async()=>{}}},saveCreds:async()=>{},flush:async()=>{}}),
    makeSocket:async()=>{const s={ev:new EventEmitter(),ws:{close:vi.fn()},readMessages:vi.fn(async()=>{}),sendPresenceUpdate:vi.fn(async()=>{}),sendMessage:vi.fn(async()=>{throw Error('red incierta')})};sockets.push(s);return s;},makeQr:async()=>''},
   extractText:m=>m.message.conversation,isStop:t=>t==='STOP',buildPayload:async()=>({}),sleep:async()=>{},random:()=>0,
   handleBot:async(_p,tenant,{sendReply,senderDigits})=>outcomes.push(await sendReply({tenantId:tenant,toDigits:senderDigits,bodyText:'respuesta privada'}))};
  expect(()=>createRuntime({...settings,fencePolicyTransactions:false})).toThrow(/fencing/);
  expect(()=>createRuntime({...settings,deliveryLedger:{claim:async()=>{},markTransportReturned:async()=>{}}})).toThrow(/fencing/);
  const event={type:'notify',messages:[{key:{remoteJid:jid,id:'runtime-outbox'},messageTimestamp:Math.floor(Date.now()/1000),message:{conversation:'hola'}}]};
  let runtime=createRuntime(settings);
  try{
   await runtime.start(1);sockets[0].ev.emit('connection.update',{connection:'open'});await vi.waitFor(()=>expect(runtime.status(1).status).toBe('connected'));
   sockets[0].ev.emit('messages.upsert',event);await vi.waitFor(()=>expect(outcomes).toHaveLength(1));
   expect(outcomes[0]).toMatchObject({ok:false,error:'delivery_unknown',deliveryUnknown:true});expect(sockets[0].sendMessage).toHaveBeenCalledTimes(1);
   expect((await pool.query("SELECT count(*)::int n FROM baileys_tenant_response_outbox WHERE tenant_id=1 AND state='attempt_started'")).rows[0].n).toBeGreaterThan(0);
   await runtime.stop(1);runtime=createRuntime(settings);await runtime.start(1);
   sockets[1].ev.emit('connection.update',{connection:'open'});await vi.waitFor(()=>expect(runtime.status(1).status).toBe('connected'));
   sockets[1].ev.emit('messages.upsert',event);await vi.waitFor(()=>expect(outcomes).toHaveLength(2));
   expect(outcomes[1]).toMatchObject({ok:false,error:'duplicate_or_unresolved_delivery'});expect(sockets[1].sendMessage).not.toHaveBeenCalled();
  }finally{await runtime.stop(1)}
 });
 it('cola con PostgreSQL confirma retorno y conserva preparado si la política niega',async()=>{
  let owner;try{owner=await lease(1);const fence=owner.fence,box=store(),sent=vi.fn(async()=>({id:'simulado'}));
   const sock={readMessages:async()=>{},sendPresenceUpdate:async()=>{},sendMessage:sent};let windowOpen=true,lastId;
   const make=()=>createGuard({assertLease:async()=>owner.assertHeld(),isReplyWindowOpen:async()=>windowOpen,checkAndReserve:async()=>({allowed:true}),checkBeforeSend:async()=>({allowed:true}),sleep:async()=>{},random:()=>0,
    prepareReply:async args=>{const r=await box.prepare({fence,payload:{jid:args.jid,eventId:args.messageKey.id,responseIndex:args.responseIndex,text:args.text,inboundAt:args.inboundAt}});lastId=r.id;return r;},
    beginReply:args=>box.beginAttempt({fence,id:args.id}),markReplyReturned:args=>box.markTransportReturned({fence,id:args.id,attemptToken:args.attemptToken})});
   const job={tenantId:1,jid:'5493436980000@s.whatsapp.net',text:'respuesta',messageKey:{id:'cola-exitosa'},responseIndex:0,inboundAt:1700000000000,getSocket:()=>sock};
   expect((await make().enqueue(job)).ok).toBe(true);expect(sent).toHaveBeenCalledTimes(1);
   const done=await box.list({fence,state:'transport_returned'});expect(done.length).toBeGreaterThan(0);
   expect((await make().enqueue(job)).error).toBe('duplicate_or_unresolved_delivery');expect(sent).toHaveBeenCalledTimes(1);
   windowOpen=false;const deferred={...job,messageKey:{id:'cola-denegada'}};
   expect((await make().enqueue(deferred)).error).toBe('outside_reply_window_or_muted');
   const matched=await box.inspect({fence,id:lastId});expect(matched.payload.eventId).toBe('cola-denegada');
   expect(matched.state).toBe('prepared');windowOpen=true;
   expect((await make().enqueue(deferred)).error).toBe('duplicate_or_unresolved_delivery');expect(sent).toHaveBeenCalledTimes(1);
  }finally{await owner?.release()}
 });
 it('guarda la segunda respuesta mientras otra espera en la cola, sin adelantar su envío',async()=>{
  let owner,release;const blocked=new Promise(r=>{release=r});try{
   owner=await lease(1);const fence=owner.fence,box=store(),ids={},sent=vi.fn(async()=>({id:'simulado'}));let first=true;
   const sock={readMessages:async()=>{},sendPresenceUpdate:async()=>{},sendMessage:sent};
   const guard=createGuard({assertLease:async()=>owner.assertHeld(),isReplyWindowOpen:async()=>true,checkAndReserve:async()=>({allowed:true}),
    checkBeforeSend:async()=>{if(first){first=false;await blocked}return {allowed:true}},sleep:async()=>{},random:()=>0,
    prepareReply:async a=>{const r=await box.prepare({fence,payload:{jid:a.jid,eventId:a.messageKey.id,responseIndex:a.responseIndex,text:a.text,inboundAt:a.inboundAt}});ids[a.messageKey.id]=r.id;return r;},
    beginReply:a=>box.beginAttempt({fence,id:a.id}),markReplyReturned:a=>box.markTransportReturned({fence,id:a.id,attemptToken:a.attemptToken})});
   const job=id=>({tenantId:1,jid:'5493436980000@s.whatsapp.net',text:'respuesta',messageKey:{id},responseIndex:0,inboundAt:1700000000000,getSocket:()=>sock});
   const one=guard.enqueue(job('primero-bloqueado'));await vi.waitFor(()=>expect(first).toBe(false));
   const two=guard.enqueue(job('segundo-en-espera'));await vi.waitFor(()=>expect(ids['segundo-en-espera']).toBeDefined());
   const saved=await box.inspect({fence,id:ids['segundo-en-espera']});expect(saved.state).toBe('prepared');expect(saved.payload.eventId).toBe('segundo-en-espera');expect(sent).not.toHaveBeenCalled();
   release();expect((await one).ok).toBe(true);expect((await two).ok).toBe(true);expect(sent).toHaveBeenCalledTimes(2);
  }finally{release?.();await owner?.release()}
 });
 it('valida entradas, límites e identidad sin escribir',async()=>{
  let owner;try{owner=await lease(1);const box=store(),fence=owner.fence;
   const before=(await pool.query('SELECT count(*)::int n FROM baileys_tenant_response_outbox')).rows[0].n;
   expect(()=>createBaileysResponseOutbox({keyBase64:'mala',transaction:tx})).toThrow(/Clave/);
   for(const p of [{...payload(),jid:'123456789@lid'},{...payload(),text:''},{...payload(),text:'x'.repeat(12001)},{...payload(),responseIndex:8},{...payload(),inboundAt:NaN},{...payload(),tenantId:2}])
    await expect(box.prepare({fence,payload:p})).rejects.toThrow();
   await expect(box.inspect({fence,id:'no'})).rejects.toThrow();
   await expect(box.list({fence,state:'prepared',limit:51})).rejects.toThrow();
   const after=(await pool.query('SELECT count(*)::int n FROM baileys_tenant_response_outbox')).rows[0].n;
   expect(after).toBe(before);
  }finally{await owner?.release()}
 });
});
