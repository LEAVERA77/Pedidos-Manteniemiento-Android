/** Solo PostgreSQL descartable local, base aleatoria; no toca sesiones externas. */
import {afterAll,beforeAll,describe,expect,it,vi} from 'vitest';
import {readFileSync} from 'node:fs';
import {randomBytes} from 'node:crypto';
import pg from 'pg';
import {acquireBaileysOwnedTransactionLease as acquire} from '../services/baileysOwnedTransactionLease.js';
import {acquireBaileysTenantLease} from '../services/baileysTenantLease.js';
import {withBaileysTenantFence} from '../services/baileysTenantFence.js';
import {createBaileysInboundJournal} from '../services/baileysInboundJournal.js';
const dsn=process.env.CAMPO_OFFLINE_TEST_DATABASE_URL||'';
if(dsn){const u=new URL(dsn);if(!['postgres:','postgresql:'].includes(u.protocol)||u.hostname!=='127.0.0.1'||u.port!=='55442'||u.pathname!=='/campo_offline_test'||u.search||u.hash)throw Error('Solo PostgreSQL local descartable');}
describe.skipIf(!dsn)('transacción experimental en sesión del lease',()=>{
 const name='gn_owned_test_'+randomBytes(12).toString('hex');let admin,pool,url,created=false,apiDb,createGuard;const savedDb=process.env.DB_CONNECTION;
 beforeAll(async()=>{
  admin=new pg.Client({connectionString:dsn});await admin.connect();await admin.query(`CREATE DATABASE "${name}" TEMPLATE template0`);created=true;
  const u=new URL(dsn);u.pathname='/'+name;url=u.toString();pool=new pg.Pool({connectionString:url});
  await pool.query('CREATE TABLE clientes(id integer PRIMARY KEY); INSERT INTO clientes VALUES(1),(2); CREATE TABLE ensayo(tenant_id integer,value text)');
  for(const f of ['baileys_tenant_fence.sql','baileys_guard.sql','baileys_tenant_inbound_journal.sql'])await pool.query(readFileSync(new URL('../db/migrations/'+f,import.meta.url),'utf8'));
  process.env.DB_CONNECTION=url;apiDb=await import('../db/neon.js');({createBaileysGuardPostgres:createGuard}=await import('../services/baileysGuardPostgres.js'));
 });
 afterAll(async()=>{await apiDb?.pool.end();await pool?.end();if(created)await admin.query(`DROP DATABASE "${name}"`);await admin?.end();if(savedDb===undefined)delete process.env.DB_CONNECTION;else process.env.DB_CONNECTION=savedDb});
 const lease=(id,onLost=()=>{})=>acquire(id,{connectionString:url,onLost});
 const regular=id=>acquireBaileysTenantLease(id,{connectionString:url,requireFence:true});
 it('exclusión compatible con lease anterior, tenants independientes y transacción propia',async()=>{
  const a=await lease(1),b=await lease(2);try{
   expect(await regular(1)).toBeNull();await a.assertHeld();await b.assertHeld();
   const pid=await a.transaction(async db=>{await db.query("INSERT INTO ensayo VALUES(1,'confirmado')");return (await db.query('SELECT pg_backend_pid() AS pid')).rows[0].pid});
   const lock=await pool.query("SELECT count(*)::int n FROM pg_locks WHERE pid=$1 AND locktype='advisory' AND granted",[pid]);expect(lock.rows[0].n).toBe(1);
   expect((await pool.query("SELECT count(*)::int n FROM ensayo WHERE value='confirmado'")).rows[0].n).toBe(1);
  }finally{await a.release();await b.release()}
 });
 it('serializa transacciones concurrentes, revierte errores y no deja usar db fuera del callback',async()=>{
  const a=await lease(1);let unblock,started,escaped;const ready=new Promise(r=>{started=r}),gate=new Promise(r=>{unblock=r});let first,second;
  try{
   first=a.transaction(async db=>{escaped=db;await db.query("INSERT INTO ensayo VALUES(1,'primero')");started();await gate;return 1});await ready;
   let secondStarted=false;second=a.transaction(async db=>{secondStarted=true;await db.query("INSERT INTO ensayo VALUES(1,'segundo')");return 2});
   await new Promise(r=>setImmediate(r));expect(secondStarted).toBe(false);unblock();expect(await first).toBe(1);expect(await second).toBe(2);
   await expect(escaped.query('SELECT 1')).rejects.toThrow(/no disponible/);
   await expect(a.transaction(async db=>{await db.query("INSERT INTO ensayo VALUES(1,'rollback')");throw Error('error simulado')})).rejects.toThrow('error simulado');
   expect((await pool.query("SELECT count(*)::int n FROM ensayo WHERE value='rollback'")).rows[0].n).toBe(0);await a.assertHeld();
  }finally{unblock?.();await first?.catch(()=>{});await second?.catch(()=>{});await a.release()}
 });
 it('release bloquea trabajo nuevo y revierte el trabajo que aún no empezó COMMIT',async()=>{
  const a=await lease(1);let unblock,started;const gate=new Promise(r=>{unblock=r}),ready=new Promise(r=>{started=r});let work,release;
  try{
   work=a.transaction(async db=>{await db.query("INSERT INTO ensayo VALUES(1,'release')");started();await gate});await ready;
   release=a.release();const rejected=a.transaction(async()=>{throw Error('no debe ejecutarse')});unblock();
   await expect(work).rejects.toThrow(/no disponible/);await expect(rejected).rejects.toThrow(/no disponible/);await release;
   expect((await pool.query("SELECT count(*)::int n FROM ensayo WHERE value='release'")).rows[0].n).toBe(0);
   await expect(a.assertHeld()).rejects.toThrow(/no disponible/);const b=await regular(1);expect(b).toBeTruthy();await b.release();
  }finally{unblock?.();await work?.catch(()=>{});await release?.catch(()=>{});await a.release()}
 });
 it('muerte real del backend revierte escritura, invalida lease y permite dueño nuevo',async()=>{
  let lost;const lostPromise=new Promise(r=>{lost=r}),onLost=vi.fn(lost);const a=await lease(1,onLost);
  let unblock,started;const gate=new Promise(r=>{unblock=r}),ready=new Promise(r=>{started=r});let work;
  try{
   work=a.transaction(async db=>{const pid=(await db.query('SELECT pg_backend_pid() pid')).rows[0].pid;await db.query("INSERT INTO ensayo VALUES(1,'backend_muerto')");started(pid);await gate});
   const pid=await ready;const killed=await pool.query('SELECT pg_terminate_backend($1) AS killed',[pid]);expect(killed.rows[0].killed).toBe(true);
   await lostPromise;unblock();await expect(work).rejects.toThrow();expect(onLost).toHaveBeenCalledOnce();
   expect((await pool.query("SELECT count(*)::int n FROM ensayo WHERE value='backend_muerto'")).rows[0].n).toBe(0);
   await expect(a.transaction(async()=>{})).rejects.toThrow(/no disponible/);
   const b=await regular(1);try{expect(b).toBeTruthy();expect(BigInt(b.fence.generation)).toBeGreaterThan(BigInt(a.fence.generation))}finally{await b?.release()}
  }finally{unblock?.();await work?.catch(()=>{});await a.release()}
 });
 it('guardia y diario reales pueden confirmar y revertir juntos en la sesión propietaria',async()=>{
  const a=await lease(1),keyBase64=Buffer.alloc(32,27).toString('base64');
  const guard=createGuard({keyBase64}),journal=createBaileysInboundJournal({keyBase64,transaction:a.transaction});
  const jid='5493436980000@s.whatsapp.net',now=Math.floor(Date.now()/1000);
  const inbound=async(id,fail=false)=>{
   const message={key:{remoteJid:jid,id},messageTimestamp:now,message:{conversation:'ficticio '+id}};
   const sealed=journal.seal({tenantId:1,jid,messageId:id,messageTimestamp:now*1000,message});
   return guard.recordInbound({tenantId:1,jid,messageId:id,text:'ficticio '+id,messageTimestamp:now*1000,
    transaction:work=>withBaileysTenantFence({fence:a.fence,transaction:a.transaction,work:async db=>{
     const r=await work(db);if(!r.accepted)throw Error('no aceptado');await journal.captureSealed({db,tenantId:1,sealed});
     if(fail)throw Error('fallo integrado');return r;
    }})});
  };
  try{
   await expect(inbound('rollback-con-journal',true)).rejects.toThrow('fallo integrado');
   expect((await pool.query('SELECT count(*)::int n FROM baileys_guard_inbound_ids')).rows[0].n).toBe(0);
   expect((await pool.query('SELECT count(*)::int n FROM baileys_tenant_inbound_journal')).rows[0].n).toBe(0);
   expect((await inbound('confirmado-con-journal')).accepted).toBe(true);
   expect((await pool.query('SELECT count(*)::int n FROM baileys_guard_inbound_ids')).rows[0].n).toBe(1);
   const rows=await journal.list({fence:a.fence});expect(rows).toHaveLength(1);
   expect((await journal.inspect({fence:a.fence,id:rows[0].id})).message.message.conversation).toBe('ficticio confirmado-con-journal');
  }finally{await a.release()}
 });
 it('un error SQL capturado por el callback no permite aparentar un commit',async()=>{
  const a=await lease(1);try{
   await expect(a.transaction(async db=>{
    await db.query("INSERT INTO ensayo VALUES(1,'transaccion_abortada')");
    try{await db.query('SELECT * FROM tabla_inexistente_experimento')}catch(_){}
    return 'no confirmado';
   })).rejects.toThrow();
   expect((await pool.query("SELECT count(*)::int n FROM ensayo WHERE value='transaccion_abortada'")).rows[0].n).toBe(0);
   await a.assertHeld();
  }finally{await a.release()}
 });
 it('si COMMIT ya se ejecutó, release espera y no afirma que lo revierte',async()=>{
  let entered,finish;const ready=new Promise(r=>{entered=r}),gate=new Promise(r=>{finish=r});
  class SlowCommit extends pg.Client{
   async query(...args){const result=await super.query(...args);if(args[0]==='COMMIT'){entered();await gate}return result}
  }
  const a=await acquire(1,{connectionString:url,Client:SlowCommit});let work,release;
  try{
   work=a.transaction(async db=>{await db.query("INSERT INTO ensayo VALUES(1,'ya_confirmado')");return 'ok'});await ready;
   release=a.release();expect(await regular(1)).toBeNull();finish();expect(await work).toBe('ok');await release;
   expect((await pool.query("SELECT count(*)::int n FROM ensayo WHERE value='ya_confirmado'")).rows[0].n).toBe(1);
  }finally{finish?.();await work?.catch(()=>{});await release?.catch(()=>{});await a.release()}
 });
 it('rechaza y revierte si el advisory lock ya no está en la sesión',async()=>{
  let notified;const done=new Promise(r=>{notified=r}),a=await lease(1,notified);
  try{
   await expect(a.transaction(async db=>{await db.query("INSERT INTO ensayo VALUES(1,'lock_liberado')");
    await db.query("SELECT pg_advisory_unlock(hashtext('gestornova_baileys'),1)");
   })).rejects.toThrow(/Advisory lock/);
   await done;await expect(a.assertHeld()).rejects.toThrow(/no disponible/);
   expect((await pool.query("SELECT count(*)::int n FROM ensayo WHERE value='lock_liberado'")).rows[0].n).toBe(0);
  }finally{await a.release()}
 });
 it('un error después de COMMIT puede ocultar que sí se confirmó; no reintenta',async()=>{
  class LostCommitResponse extends pg.Client{
   async query(...args){const result=await super.query(...args);if(args[0]==='COMMIT')throw Error('respuesta perdida simulada');return result}
  }
  const a=await acquire(1,{connectionString:url,Client:LostCommitResponse});const work=vi.fn(async db=>{
   await db.query("INSERT INTO ensayo VALUES(1,'commit_incierto')");
  });
  try{
   await expect(a.transaction(work)).rejects.toThrow('respuesta perdida simulada');expect(work).toHaveBeenCalledOnce();
   expect((await pool.query("SELECT count(*)::int n FROM ensayo WHERE value='commit_incierto'")).rows[0].n).toBe(1);
  }finally{await a.release()}
 });
 it('niega configuración inválida y una generación manipulada',async()=>{
  await expect(acquire(1,{connectionString:'postgresql://a:b@ep-example-pooler.neon.tech/db'})).rejects.toThrow(/directa/);
  const a=await lease(1);try{
   await pool.query('UPDATE baileys_tenant_fence SET generation=generation+1 WHERE tenant_id=1');
   await expect(a.transaction(async()=>{})).rejects.toThrow(/obsoleto/);
  }finally{await a.release()}
 });
});
