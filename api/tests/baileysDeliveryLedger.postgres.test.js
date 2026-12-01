/** Ensayo exclusivamente local: base aleatoria descartable y WhatsApp simulado. */
import {afterAll,beforeAll,describe,expect,it,vi} from 'vitest';
import {randomBytes} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {EventEmitter} from 'node:events';
import pg from 'pg';
const dsn=process.env.CAMPO_OFFLINE_TEST_DATABASE_URL||'';
if(dsn){const u=new URL(dsn);if(!['postgres:','postgresql:'].includes(u.protocol)||u.hostname!=='127.0.0.1'||u.port!=='55442'||u.pathname!=='/campo_offline_test'||u.search||u.hash)throw Error('Solo PostgreSQL local descartable');}
describe.skipIf(!dsn)('libro experimental para evitar reintentos de red',()=>{
 const name='gn_delivery_test_'+randomBytes(12).toString('hex');let control,pool,apiDb,ledger,lease,fenced,guardFactory,url,created=false;const saved=process.env.DB_CONNECTION;
 const keyBase64=Buffer.alloc(32,9).toString('base64'),jid='5493436980000@s.whatsapp.net';
 beforeAll(async()=>{
  control=new pg.Client({connectionString:dsn});await control.connect();await control.query(`CREATE DATABASE "${name}" TEMPLATE template0`);created=true;
  url=new URL(dsn);url.pathname='/'+name;process.env.DB_CONNECTION=url.toString();pool=new pg.Pool({connectionString:url.toString()});
  await pool.query('CREATE TABLE public.clientes(id integer primary key); CREATE TABLE public.usuarios(id integer primary key); INSERT INTO public.clientes VALUES(1),(2)');
  await pool.query(readFileSync(new URL('../db/migrations/baileys_tenant_fence.sql',import.meta.url),'utf8'));
  await pool.query(readFileSync(new URL('../db/migrations/baileys_warmup_state.sql',import.meta.url),'utf8'));
  await pool.query('INSERT INTO baileys_warmup_state(tenant_id,warmup_forced_ready) VALUES(1,true)');
  const ddl=readFileSync(new URL('../db/migrations/baileys_tenant_delivery_ledger.sql',import.meta.url),'utf8');await pool.query(ddl);await pool.query(ddl);
  apiDb=await import('../db/neon.js');const {createBaileysDeliveryLedger}=await import('../services/baileysDeliveryLedger.js');
  const {acquireBaileysTenantLease}=await import('../services/baileysTenantLease.js');const {withBaileysTenantFence}=await import('../services/baileysTenantFence.js');
  guardFactory=(await import('../services/baileysGuard.js')).createBaileysGuard;ledger=createBaileysDeliveryLedger({keyBase64});
  lease=(id)=>acquireBaileysTenantLease(id,{connectionString:url.toString(),requireFence:true});
  async function transaction(work){const c=await pool.connect();try{await c.query('BEGIN');const v=await work(c);await c.query('COMMIT');return v}catch(e){await c.query('ROLLBACK');throw e}finally{c.release()}}
  fenced=(fence,work)=>withBaileysTenantFence({fence,transaction,work});
 });
 afterAll(async()=>{
  async function close(p){if(!p)return;const n=p.totalCount;let i=0;const done=n?new Promise(r=>p.on('remove',()=>{if(++i>=n)r()})):Promise.resolve();await p.end();await done}
  await close(apiDb?.pool);await close(pool);if(created)await control.query(`DROP DATABASE "${name}"`);await control?.end();
  if(saved===undefined)delete process.env.DB_CONNECTION;else process.env.DB_CONNECTION=saved;
 });
 it('una reclamación concurrente gana y persiste; aislada por tenant e identidad canónica',async()=>{
  let a,b;try{a=await lease(1);b=await lease(2);
   const args={tenantId:1,jid,messageKey:{id:'msg-uno'},transaction:work=>fenced(a.fence,work)};
   const claims=await Promise.all(Array.from({length:8},()=>ledger.claim(args)));expect(claims.filter(x=>x.claimed)).toHaveLength(1);
   expect((await ledger.claim({...args,jid:'543436980000@s.whatsapp.net'})).claimed).toBe(false);
   expect((await ledger.claim({...args,tenantId:2,transaction:work=>fenced(b.fence,work)})).claimed).toBe(true);
   const row=(await pool.query('SELECT tenant_id,state,encode(event_hmac,\'hex\') digest FROM baileys_tenant_delivery_ledger ORDER BY tenant_id')).rows;
   expect(row).toHaveLength(2);expect(row[0].digest).not.toBe(row[1].digest);expect(JSON.stringify(row)).not.toContain('3436980000');expect(JSON.stringify(row)).not.toContain('msg-uno');
  }finally{await a?.release();await b?.release()}
 });
 it('cada ordinal permite un intento, conserva el primero v1 y rechaza índices inválidos',async()=>{
  let owner;try{owner=await lease(1);const tx=work=>fenced(owner.fence,work);
   const base={tenantId:1,jid,messageKey:{id:'ordinales'},transaction:tx};
   expect((await ledger.claim(base)).claimed).toBe(true);
   expect((await ledger.claim({...base,responseIndex:0})).claimed).toBe(false);
   const attempts=await Promise.all(Array.from({length:6},()=>ledger.claim({...base,responseIndex:1})));
   expect(attempts.filter(a=>a.claimed)).toHaveLength(1);
   expect((await ledger.claim({...base,responseIndex:2})).claimed).toBe(true);
   for(const responseIndex of [-1,8,1.1,'1'])await expect(ledger.claim({...base,responseIndex})).rejects.toThrow(/Índice/);
   await ledger.markTransportReturned({...base,responseIndex:1});
   expect((await ledger.claim({...base,responseIndex:1})).claimed).toBe(false);
  }finally{await owner?.release()}
 });
 it('un token obsoleto no puede reservar ni confirmar',async()=>{
  let a,b;try{a=await lease(1);const old=a.fence;await a.release();b=await lease(1);
   const args={tenantId:1,jid,messageKey:{id:'msg-obsoleto'}};
   await expect(ledger.claim({...args,transaction:work=>fenced(old,work)})).rejects.toThrow(/obsoleto/);
   const current={...args,transaction:work=>fenced(b.fence,work)};expect((await ledger.claim(current)).claimed).toBe(true);
   await expect(ledger.markTransportReturned({...args,transaction:work=>fenced(old,work)})).rejects.toThrow(/obsoleto/);
   await ledger.markTransportReturned(current);expect((await ledger.claim(current)).claimed).toBe(false);
  }finally{await a?.release();await b?.release()}
 });
 it('una excepción o reinicio no reintenta un envío incierto',async()=>{
  let owner;try{owner=await lease(1);const tx=work=>fenced(owner.fence,work);
   const sent=vi.fn(async()=>{throw Error('red incierta')});const socket={sendMessage:sent,sendPresenceUpdate:async()=>{}};
   const makeGuard=()=>guardFactory({isReplyWindowOpen:async()=>true,checkAndReserve:async()=>({allowed:true}),checkBeforeSend:async()=>({allowed:true}),assertLease:async()=>{},sleep:async()=>{},random:()=>0,
    claimDelivery:args=>ledger.claim({...args,transaction:tx}),markTransportReturned:args=>ledger.markTransportReturned({...args,transaction:tx})});
   const job={tenantId:1,jid,text:'respuesta',getSocket:()=>socket,messageKey:{id:'resultado-incierto'}};
   expect(await makeGuard().enqueue(job)).toMatchObject({ok:false,error:'delivery_unknown',deliveryUnknown:true});
   // Otro objeto guard simula el reinicio; no hace un segundo sendMessage.
   expect(await makeGuard().enqueue(job)).toMatchObject({ok:false,error:'duplicate_or_unresolved_delivery'});expect(sent).toHaveBeenCalledTimes(1);
   const states=await pool.query("SELECT state FROM baileys_tenant_delivery_ledger WHERE tenant_id=1 AND state='claimed'");expect(states.rows.length).toBeGreaterThan(0);
  }finally{await owner?.release()}
 });
 it('sin mensaje entrante o con BD no disponible no transmite',async()=>{
  let owner;try{owner=await lease(1);const tx=work=>fenced(owner.fence,work);const sent=vi.fn(async()=>({id:'simulado'}));
   const socket={sendMessage:sent,sendPresenceUpdate:async()=>{}};
   const guard=guardFactory({isReplyWindowOpen:async()=>true,checkAndReserve:async()=>({allowed:true}),checkBeforeSend:async()=>({allowed:true}),assertLease:async()=>{},sleep:async()=>{},
    claimDelivery:args=>ledger.claim({...args,transaction:tx}),markTransportReturned:args=>ledger.markTransportReturned({...args,transaction:tx})});
   expect((await guard.enqueue({tenantId:1,jid,text:'respuesta',getSocket:()=>socket})).error).toBe('guard_unavailable');expect(sent).not.toHaveBeenCalled();
   await owner.release();const next=await lease(1);try{
    expect((await guard.enqueue({tenantId:1,jid,text:'respuesta',getSocket:()=>socket,messageKey:{id:'old'}})).error).toBe('guard_unavailable');expect(sent).not.toHaveBeenCalled();
   }finally{await next?.release()}
  }finally{await owner?.release()}
 });
 it('sin tabla de libro no envía y conserva la ausencia hasta recuperación supervisada',async()=>{
  let owner;try{owner=await lease(1);const tx=work=>fenced(owner.fence,work);
   const sent=vi.fn(async()=>({id:'simulado'})),socket={sendMessage:sent,sendPresenceUpdate:async()=>{}};
   const guard=guardFactory({isReplyWindowOpen:async()=>true,checkAndReserve:async()=>({allowed:true}),checkBeforeSend:async()=>({allowed:true}),assertLease:async()=>{},sleep:async()=>{},random:()=>0,
    claimDelivery:args=>ledger.claim({...args,transaction:tx}),markTransportReturned:args=>ledger.markTransportReturned({...args,transaction:tx})});
   await pool.query('ALTER TABLE baileys_tenant_delivery_ledger RENAME TO ledger_temporalmente_inaccesible');
   try{
    const r=await guard.enqueue({tenantId:1,jid,text:'respuesta',getSocket:()=>socket,messageKey:{id:'sin-libro'}});
    expect(r).toMatchObject({ok:false,error:'guard_unavailable'});expect(sent).not.toHaveBeenCalled();
   }finally{await pool.query('ALTER TABLE ledger_temporalmente_inaccesible RENAME TO baileys_tenant_delivery_ledger')}
  }finally{await owner?.release()}
 });
 it('una baja observada después de reservar impide enviar y no reintenta',async()=>{
  let owner;try{owner=await lease(1);const tx=work=>fenced(owner.fence,work),sent=vi.fn(async()=>({}));
   const socket={sendMessage:sent,sendPresenceUpdate:async()=>{}};let checks=0;
   const makeGuard=()=>guardFactory({isReplyWindowOpen:async()=>true,checkAndReserve:async()=>({allowed:true}),checkBeforeSend:async()=>({allowed:++checks===1,error:'contact_opted_out'}),assertLease:async()=>{},sleep:async()=>{},
    claimDelivery:args=>ledger.claim({...args,transaction:tx}),markTransportReturned:args=>ledger.markTransportReturned({...args,transaction:tx})});
   const job={tenantId:1,jid,text:'respuesta',getSocket:()=>socket,messageKey:{id:'stop-observado'}};
   expect((await makeGuard().enqueue(job)).error).toBe('contact_opted_out');expect(sent).not.toHaveBeenCalled();
   checks=0;expect((await makeGuard().enqueue(job)).error).toBe('duplicate_or_unresolved_delivery');expect(sent).not.toHaveBeenCalled();
  }finally{await owner?.release()}
 });
 it('runtime conecta el libro fenced y permite respuestas ordinales sin duplicarlas',async()=>{
  const {createBaileysTenantRuntime}=await import('../services/baileysTenantRuntime.js');
  const sock={ev:new EventEmitter(),ws:{close:vi.fn()},readMessages:vi.fn(async()=>{}),sendPresenceUpdate:vi.fn(async()=>{}),sendMessage:vi.fn(async()=>({id:'ok-simulado'}))};
  const outcomes=[];
  const options={guardStore:{recordInbound:async()=>({accepted:true,respond:true}),isReplyWindowOpen:async()=>true,checkAndReserve:async()=>({allowed:true})},
   safety:{recordStop:async()=>{},pauseTenant:async()=>{},checkForSend:async()=>({allowed:true})},resolveTrusted:async()=>true,
   managerDependencies:{acquireLease:(id)=>lease(id),loadAuth:async()=>({state:{creds:{},keys:{get:async()=>({}),set:async()=>{}}},saveCreds:async()=>{},flush:async()=>{}}),makeSocket:async()=>sock,makeQr:async()=>''},
   extractText:m=>m.message.conversation,isStop:t=>t==='STOP',buildPayload:async()=>({}),sleep:async()=>{},random:()=>0,deliveryLedger:ledger,
   handleBot:async(_payload,tenantId,{sendReply,senderDigits})=>{for(let i=0;i<2;i++)outcomes.push(await sendReply({tenantId,toDigits:senderDigits,bodyText:'respuesta'}))}};
  expect(()=>createBaileysTenantRuntime(options)).toThrow(/fencing/);
  const runtime=createBaileysTenantRuntime({...options,fencePolicyTransactions:true});
  try{
   await runtime.start(1);sock.ev.emit('connection.update',{connection:'open'});await vi.waitFor(()=>expect(runtime.status(1).status).toBe('connected'));
   sock.ev.emit('messages.upsert',{type:'notify',messages:[{key:{remoteJid:jid,id:'runtime-ledger'},messageTimestamp:Math.floor(Date.now()/1000),message:{conversation:'hola'}}]});
   await vi.waitFor(()=>expect(outcomes).toHaveLength(2));expect(outcomes[0].ok).toBe(true);expect(outcomes[1].ok).toBe(true);expect(sock.sendMessage).toHaveBeenCalledTimes(2);
   expect((await pool.query("SELECT count(*)::int AS n FROM baileys_tenant_delivery_ledger WHERE tenant_id=1 AND state='transport_returned'")).rows[0].n).toBeGreaterThanOrEqual(2);
  }finally{await runtime.stop(1)}
 });
 it('si el transporte retorna pero no se confirma en BD, se informa resultado incierto',async()=>{
  const sent=vi.fn(async()=>({id:'simulado'}));const socket={sendMessage:sent,sendPresenceUpdate:async()=>{}};
  const guard=guardFactory({isReplyWindowOpen:async()=>true,checkAndReserve:async()=>({allowed:true}),checkBeforeSend:async()=>({allowed:true}),assertLease:async()=>{},sleep:async()=>{},
   claimDelivery:async()=>({claimed:true}),markTransportReturned:async()=>{throw Error('sin BD')}});
  const out=await guard.enqueue({tenantId:1,jid,text:'respuesta',getSocket:()=>socket,messageKey:{id:'m'}});
  expect(out).toMatchObject({ok:false,error:'delivery_unknown',deliveryUnknown:true});expect(sent).toHaveBeenCalledTimes(1);
 });
});
