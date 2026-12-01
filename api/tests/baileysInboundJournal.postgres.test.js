/** Ensayo experimental aislado: PostgreSQL descartable y sockets simulados. */
import {afterAll,beforeAll,describe,expect,it,vi} from 'vitest';
import {randomBytes} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {EventEmitter} from 'node:events';
import pg from 'pg';
const dsn=process.env.CAMPO_OFFLINE_TEST_DATABASE_URL||'';
if(dsn){const u=new URL(dsn);if(!['postgres:','postgresql:'].includes(u.protocol)||u.hostname!=='127.0.0.1'||u.port!=='55442'||u.pathname!=='/campo_offline_test'||u.search||u.hash)throw Error('Solo PostgreSQL local descartable');}
describe.skipIf(!dsn)('entrada cifrada y deduplicación bajo transacción fenced',()=>{
 const name='gn_inbox_test_'+randomBytes(12).toString('hex'),keyBase64=Buffer.alloc(32,17).toString('base64');
 const originalDb=process.env.DB_CONNECTION;let control,pool,url,created=false,apiDb,createInbox,createRuntime,createGuard,createOutbox,acquire;
 const jid='5493436980000@s.whatsapp.net';
 const lease=id=>acquire(id,{connectionString:url,requireFence:true});
 async function transaction(work){const c=await pool.connect();try{await c.query('BEGIN');const v=await work(c);await c.query('COMMIT');return v}catch(e){await c.query('ROLLBACK');throw e}finally{c.release()}}
 const message=(id,text='texto privado ficticio')=>({key:{remoteJid:jid,id},messageTimestamp:Math.floor(Date.now()/1000),message:{conversation:text}});
 beforeAll(async()=>{
  control=new pg.Client({connectionString:dsn});await control.connect();await control.query(`CREATE DATABASE "${name}" TEMPLATE template0`);created=true;
  const u=new URL(dsn);u.pathname='/'+name;url=u.toString();pool=new pg.Pool({connectionString:url});
  await pool.query('CREATE TABLE public.clientes(id INTEGER PRIMARY KEY); CREATE TABLE public.usuarios(id INTEGER PRIMARY KEY); INSERT INTO public.clientes VALUES(1),(2)');
  for(const f of ['baileys_tenant_fence.sql','baileys_tenant_inbound_journal.sql','baileys_tenant_response_outbox.sql','baileys_guard.sql','baileys_warmup_state.sql']){
   const ddl=readFileSync(new URL('../db/migrations/'+f,import.meta.url),'utf8');await pool.query(ddl);await pool.query(ddl);
  }
  await pool.query('INSERT INTO baileys_warmup_state(tenant_id,warmup_forced_ready) VALUES(1,true),(2,true)');
  process.env.DB_CONNECTION=url;apiDb=await import('../db/neon.js');
  ({createBaileysInboundJournal:createInbox}=await import('../services/baileysInboundJournal.js'));
  ({createBaileysTenantRuntime:createRuntime}=await import('../services/baileysTenantRuntime.js'));
  ({createBaileysGuardPostgres:createGuard}=await import('../services/baileysGuardPostgres.js'));
  ({createBaileysResponseOutbox:createOutbox}=await import('../services/baileysResponseOutbox.js'));
  ({acquireBaileysTenantLease:acquire}=await import('../services/baileysTenantLease.js'));
 });
 afterAll(async()=>{await apiDb?.pool.end();await pool?.end();if(created)await control.query(`DROP DATABASE "${name}"`);await control?.end();if(originalDb===undefined)delete process.env.DB_CONNECTION;else process.env.DB_CONNECTION=originalDb});
 function fixture({journal,handleBot=vi.fn(async()=>{}),onGuardError=()=>{}}={}){
  const sockets={};const guard=createGuard({keyBase64});
  const actual=guard.recordInbound;
  guard.recordInbound=async args=>{try{return await actual(args)}catch(e){onGuardError(e);throw e}};
  const options={guardStore:guard,inboundJournal:journal,responseOutbox:createOutbox({keyBase64,transaction}),fencePolicyTransactions:true,transaction,
   safety:{recordStop:async()=>{},pauseTenant:async()=>{},checkForSend:async()=>({allowed:true})},resolveTrusted:async()=>true,
   managerDependencies:{acquireLease:id=>lease(id),loadAuth:async()=>({state:{creds:{},keys:{get:async()=>({}),set:async()=>{}}},saveCreds:async()=>{},flush:async()=>{}}),
    makeSocket:async({tenantId})=>{const s={ev:new EventEmitter(),ws:{close:vi.fn()},readMessages:vi.fn(),sendPresenceUpdate:vi.fn(),sendMessage:vi.fn(async()=>({id:'ok'}))};sockets[tenantId]=s;return s;},makeQr:async()=>''},
   extractText:m=>m.message.conversation||'',isStop:t=>t==='STOP',buildPayload:async()=>({}),handleBot,sleep:async()=>{},random:()=>0};
  return {runtime:createRuntime(options),sockets,options,handleBot};
 }
 async function open(f,id){await f.runtime.start(id);f.sockets[id].ev.emit('connection.update',{connection:'open'});await vi.waitFor(()=>expect(f.runtime.status(id).status).toBe('connected'))}
 function emit(f,id,m){f.sockets[id].ev.emit('messages.upsert',{type:'notify',messages:[m]})}
 it('el bot solo corre después de confirmar snapshot y deduplicación, aislados por tenant',async()=>{
  const journal=createInbox({keyBase64,transaction});let committedAtBot=false;
  const bot=vi.fn(async(_p,tenant)=>{const r=await pool.query('SELECT count(*)::int n FROM baileys_tenant_inbound_journal WHERE tenant_id=$1',[tenant]);committedAtBot=r.rows[0].n>0});
  const f=fixture({journal,handleBot:bot});const m=message('inbox-uno');
  try{
   await open(f,1);emit(f,1,m);await vi.waitFor(()=>expect(bot).toHaveBeenCalledOnce());expect(committedAtBot).toBe(true);
   emit(f,1,m);await vi.waitFor(async()=>expect((await pool.query('SELECT count(*)::int n FROM baileys_guard_inbound_ids WHERE tenant_id=1')).rows[0].n).toBe(1));
   expect(bot).toHaveBeenCalledTimes(1);
   const row=(await pool.query("SELECT encode(event_hmac,'hex') id,encode(ciphertext,'hex') cipher FROM baileys_tenant_inbound_journal WHERE tenant_id=1")).rows[0];
   expect(Buffer.from(row.cipher,'hex').toString('utf8')).not.toContain('texto privado ficticio');
   await f.runtime.stop(1);const a=await lease(1),b=await lease(2);
   try{
    const recovered=await journal.inspect({fence:a.fence,id:row.id});expect(recovered.message.message.conversation).toBe('texto privado ficticio');expect(recovered.message.key.id).toBe('inbox-uno');
    expect(await journal.inspect({fence:b.fence,id:row.id})).toBeNull();
   }finally{await a.release();await b.release()}
  }finally{await f.runtime.stop(1)}
 });
 it('si falla el guardado se revierten tanto deduplicación como snapshot y el bot no ejecuta',async()=>{
  const journal=createInbox({keyBase64,transaction}),bot=vi.fn(async()=>{});let errorDone;
  const error=new Promise(resolve=>{errorDone=resolve});
  const broken={...journal,captureSealed:async args=>{await journal.captureSealed(args);throw Error('fallo simulado después de INSERT')}};
  let f=fixture({journal:broken,handleBot:bot,onGuardError:errorDone});const m=message('rollback-entrada','distinto');
  try{
   await open(f,2);emit(f,2,m);await error;expect(bot).not.toHaveBeenCalled();
   expect((await pool.query('SELECT count(*)::int n FROM baileys_guard_inbound_ids WHERE tenant_id=2')).rows[0].n).toBe(0);
   expect((await pool.query('SELECT count(*)::int n FROM baileys_tenant_inbound_journal WHERE tenant_id=2')).rows[0].n).toBe(0);
   await f.runtime.stop(2);f=fixture({journal,handleBot:bot});await open(f,2);emit(f,2,m);
   await vi.waitFor(()=>expect(bot).toHaveBeenCalledOnce());
   expect((await pool.query('SELECT count(*)::int n FROM baileys_guard_inbound_ids WHERE tenant_id=2')).rows[0].n).toBe(1);
   expect((await pool.query('SELECT count(*)::int n FROM baileys_tenant_inbound_journal WHERE tenant_id=2')).rows[0].n).toBe(1);
  }finally{await f.runtime.stop(2)}
 });
 it('una captura previa rechaza una deduplicación perdida sin ejecutar el bot',async()=>{
  const journal=createInbox({keyBase64,transaction}),bot=vi.fn(async()=>{});let done;
  const error=new Promise(resolve=>{done=resolve});const m=message('captura-repetida','distinto otra vez');
  let f=fixture({journal,handleBot:bot,onGuardError:done});
  try{
   await open(f,1);emit(f,1,m);await vi.waitFor(()=>expect(bot).toHaveBeenCalledOnce());await f.runtime.stop(1);
   // Solo en esta BD descartable: simula borrado/restauración de la tabla de deduplicación.
   await pool.query('DELETE FROM baileys_guard_inbound_ids WHERE tenant_id=1');
   f=fixture({journal,handleBot:bot,onGuardError:done});await open(f,1);emit(f,1,m);await error;
   expect(bot).toHaveBeenCalledTimes(1);
   expect((await pool.query('SELECT count(*)::int n FROM baileys_guard_inbound_ids WHERE tenant_id=1')).rows[0].n).toBe(0);
  }finally{await f.runtime.stop(1)}
 });
 it('duplicados concurrentes solo confirman un snapshot y una ejecución del bot',async()=>{
  const journal=createInbox({keyBase64,transaction}),bot=vi.fn(async()=>{}),f=fixture({journal,handleBot:bot});let finished=0;
  const actual=f.options.guardStore.recordInbound;f.options.guardStore.recordInbound=async args=>{try{return await actual(args)}finally{finished++}};
  f.runtime=createRuntime(f.options);const m=message('concurrencia-real','concurrencia nueva');
  try{
   const before=(await pool.query('SELECT count(*)::int n FROM baileys_tenant_inbound_journal WHERE tenant_id=2')).rows[0].n;
   await open(f,2);for(let i=0;i<10;i++)emit(f,2,m);
   await vi.waitFor(()=>expect(finished).toBe(10));await vi.waitFor(()=>expect(bot).toHaveBeenCalledTimes(1));
   expect((await pool.query('SELECT count(*)::int n FROM baileys_tenant_inbound_journal WHERE tenant_id=2')).rows[0].n).toBe(before+1);
  }finally{await f.runtime.stop(2)}
 });
 it('generación obsoleta no captura ni ejecuta bot, STOP permanece fuera del diario',async()=>{
  const journal=createInbox({keyBase64,transaction}),bot=vi.fn();let done;const error=new Promise(resolve=>{done=resolve});
  const f=fixture({journal,handleBot:bot,onGuardError:done}),stops=vi.fn(async()=>{});f.options.safety.recordStop=stops;f.runtime=createRuntime(f.options);
  try{
   await open(f,2);const before=(await pool.query('SELECT count(*)::int n FROM baileys_tenant_inbound_journal WHERE tenant_id=2')).rows[0].n;
   await pool.query('UPDATE baileys_tenant_fence SET generation=generation+1 WHERE tenant_id=2');
   emit(f,2,message('obsoleto','generacion distinta'));expect((await error).message).toMatch(/obsoleto/);
   expect(bot).not.toHaveBeenCalled();expect((await pool.query('SELECT count(*)::int n FROM baileys_tenant_inbound_journal WHERE tenant_id=2')).rows[0].n).toBe(before);
   emit(f,2,message('baja','STOP'));await vi.waitFor(()=>expect(stops).toHaveBeenCalledTimes(1));
   expect((await pool.query('SELECT count(*)::int n FROM baileys_tenant_inbound_journal WHERE tenant_id=2')).rows[0].n).toBe(before);
  }finally{await f.runtime.stop(2)}
 });
 it('fallo del bot posterior al commit no deshace efectos ni autoriza replay automático',async()=>{
  const journal=createInbox({keyBase64,transaction});let finished=0;const bot=vi.fn(async()=>{
   await pool.query('INSERT INTO bot_effects(tenant_id) VALUES(2)');throw Error('caída simulada tras efecto');
  });
  await pool.query('CREATE TABLE IF NOT EXISTS bot_effects(tenant_id integer NOT NULL)');
  const f=fixture({journal,handleBot:bot}),actual=f.options.guardStore.recordInbound;
  f.options.guardStore.recordInbound=async args=>{try{return await actual(args)}finally{finished++}};f.runtime=createRuntime(f.options);
  try{
   await open(f,2);const m=message('bot-con-efecto','efecto no transaccional');emit(f,2,m);
   await vi.waitFor(()=>expect(bot).toHaveBeenCalledOnce());await vi.waitFor(async()=>expect((await pool.query('SELECT count(*)::int n FROM bot_effects')).rows[0].n).toBe(1));
   emit(f,2,m);await vi.waitFor(()=>expect(finished).toBe(2));expect(bot).toHaveBeenCalledTimes(1);
   expect((await pool.query('SELECT count(*)::int n FROM bot_effects')).rows[0].n).toBe(1);
  }finally{await f.runtime.stop(2)}
 });
 it('una guardia denegada revierte sus escrituras parciales y no captura ni llama al bot',async()=>{
  const journal=createInbox({keyBase64,transaction}),bot=vi.fn(),f=fixture({journal,handleBot:bot});let done;
  const finished=new Promise(resolve=>{done=resolve});
  f.options.guardStore.recordInbound=async args=>{
   const r=await args.transaction(async db=>{
    await db.query('INSERT INTO baileys_guard_inbound_ids(tenant_id,message_hmac) VALUES($1,$2)',[args.tenantId,Buffer.alloc(32,99)]);
    return {accepted:false,reason:'stale_message'};
   });done();return r;
  };
  f.runtime=createRuntime(f.options);
  try{
   const before=(await pool.query('SELECT count(*)::int n FROM baileys_tenant_inbound_journal WHERE tenant_id=2')).rows[0].n;
   await open(f,2);emit(f,2,message('guardia-denegada'));await finished;
   expect(bot).not.toHaveBeenCalled();
   expect((await pool.query('SELECT count(*)::int n FROM baileys_guard_inbound_ids WHERE tenant_id=2 AND message_hmac=$1',[Buffer.alloc(32,99)])).rows[0].n).toBe(0);
   expect((await pool.query('SELECT count(*)::int n FROM baileys_tenant_inbound_journal WHERE tenant_id=2')).rows[0].n).toBe(before);
  }finally{await f.runtime.stop(2)}
 });
 it('si no existe el diario revierte la guardia y no llama al bot',async()=>{
  const journal=createInbox({keyBase64,transaction}),bot=vi.fn();let done;const error=new Promise(resolve=>{done=resolve});const f=fixture({journal,handleBot:bot,onGuardError:done});
  try{
   await open(f,2);const before=(await pool.query('SELECT count(*)::int n FROM baileys_guard_inbound_ids WHERE tenant_id=2')).rows[0].n;
   await pool.query('ALTER TABLE baileys_tenant_inbound_journal RENAME TO inbound_journal_temporal');
   try{emit(f,2,message('tabla-ausente','mensaje distinto de prueba'));expect((await error).code).toBe('42P01');expect(bot).not.toHaveBeenCalled();
    expect((await pool.query('SELECT count(*)::int n FROM baileys_guard_inbound_ids WHERE tenant_id=2')).rows[0].n).toBe(before);
   }finally{await pool.query('ALTER TABLE inbound_journal_temporal RENAME TO baileys_tenant_inbound_journal')}
  }finally{await f.runtime.stop(2)}
 });
 it('el fencing rechaza una generación reemplazada pero por sí solo no detecta un lease liberado',async()=>{
  const journal=createInbox({keyBase64,transaction}),a=await lease(1);const fence=a.fence;
  await a.release();
  // Limitación deliberadamente demostrada: no debe usarse fence como prueba de lease vivo.
  await expect(journal.list({fence})).resolves.toBeInstanceOf(Array);
  const b=await lease(1);try{await expect(journal.list({fence})).rejects.toThrow(/obsoleto/)}finally{await b.release()}
 });
 it('conserva el snapshot de ubicación y metadatos de imagen, y limita su tamaño',async()=>{
  const journal=createInbox({keyBase64,transaction});const a=await lease(1);
  try{
   const now=Math.floor(Date.now()/1000),input=[
    {key:{remoteJid:jid,id:'ubicacion'},messageTimestamp:now,message:{locationMessage:{degreesLatitude:-31.7,degreesLongitude:-60.4}}},
    {key:{remoteJid:jid,id:'imagen'},messageTimestamp:now,message:{imageMessage:{mimetype:'image/jpeg',caption:'foto',jpegThumbnail:Buffer.from([1,2,3])}}},
   ];
   for(const m of input){
    const sealed=journal.seal({tenantId:1,jid,messageId:m.key.id,messageTimestamp:now*1000,message:m});
    await transaction(db=>journal.captureSealed({db,tenantId:1,sealed}));
    const saved=await journal.inspect({fence:a.fence,id:sealed.id.toString('hex')});
    expect(saved.message.key.id).toBe(m.key.id);
    if(m.key.id==='ubicacion')expect(saved.message.message.locationMessage.degreesLatitude).toBeCloseTo(-31.7);
    else{expect(saved.message.message.imageMessage.caption).toBe('foto');expect(Buffer.from(saved.message.message.imageMessage.jpegThumbnail)).toEqual(Buffer.from([1,2,3]))}
   }
   const oversized={key:{remoteJid:jid,id:'grande'},messageTimestamp:now,message:{imageMessage:{jpegThumbnail:Buffer.alloc(1048577)}}};
   expect(()=>journal.seal({tenantId:1,jid,messageId:'grande',messageTimestamp:now*1000,message:oversized})).toThrow(/grande/);
   expect(()=>journal.seal({tenantId:1,jid,messageId:'otro',messageTimestamp:now*1000,message:input[0]})).toThrow(/verificable/);
  }finally{await a.release()}
 });
 it('rechaza runtime sin fencing y falla cerrado ante clave incorrecta o alteración',async()=>{
  const journal=createInbox({keyBase64,transaction});const f=fixture({journal});
  expect(()=>createRuntime({...f.options,fencePolicyTransactions:false})).toThrow(/fencing/);
  expect(()=>createRuntime({...f.options,responseOutbox:null})).toThrow(/fencing/);
  const a=await lease(1);try{
   const rows=await journal.list({fence:a.fence});expect(rows.length).toBeGreaterThan(0);
   const wrong=createInbox({keyBase64:Buffer.alloc(32,18).toString('base64'),transaction});
   await expect(wrong.inspect({fence:a.fence,id:rows[0].id})).rejects.toThrow(/ilegible/);
   await pool.query("UPDATE baileys_tenant_inbound_journal SET auth_tag=decode(repeat('00',16),'hex') WHERE tenant_id=1 AND event_hmac=decode($1,'hex')",[rows[0].id]);
   await expect(journal.inspect({fence:a.fence,id:rows[0].id})).rejects.toThrow(/ilegible/);
  }finally{await a.release()}
 });
});
