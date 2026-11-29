import { afterAll,beforeAll,beforeEach,describe,expect,it } from 'vitest';
import { readFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import pg from 'pg';
const dsn=process.env.CAMPO_OFFLINE_TEST_DATABASE_URL || '';
if(dsn){const u=new URL(dsn);if(!['postgres:','postgresql:'].includes(u.protocol)||u.hostname!=='127.0.0.1'||u.port!=='55442'||u.pathname!=='/campo_offline_test'||u.search||u.hash)throw Error('Solo 127.0.0.1:55442/campo_offline_test sin parámetros');}
// Simulación explícita; únicamente pruebas locales sin sockets ni credenciales reales.
const pretendHeld=async()=>{};
describe.skipIf(!dsn)('sesión Baileys cifrada por tenant en PostgreSQL descartable',()=>{
 let pool,db,apiDb,useAuth,owned=false;
 const key=Buffer.alloc(32,9).toString('base64'),other=Buffer.alloc(32,4).toString('base64');
 beforeAll(async()=>{
  pool=new pg.Pool({connectionString:dsn});db=await pool.connect();
  if((await db.query("SELECT count(*)::int n FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public'")).rows[0].n!==0)throw Error('La base descartable no está vacía');
  await db.query('CREATE TABLE clientes (id integer PRIMARY KEY)');
  await db.query(readFileSync(new URL('../db/migrations/baileys_tenant_auth.sql',import.meta.url),'utf8'));
  await db.query(readFileSync(new URL('../db/migrations/baileys_tenant_auth.sql',import.meta.url),'utf8'));
  owned=true;process.env.DB_CONNECTION=dsn;apiDb=await import('../db/neon.js');
  ({usePostgresTenantAuthState:useAuth}=await import('../services/baileysTenantAuthPostgres.js'));
 });
 beforeEach(async()=>{await db.query('TRUNCATE baileys_tenant_auth,clientes; INSERT INTO clientes VALUES (1),(2)')});
 afterAll(async()=>{if(apiDb?.pool)await apiDb.pool.end();if(owned)await db.query('DROP TABLE baileys_tenant_auth,clientes');db?.release();await pool?.end()});
 it('restaura credenciales y claves por tenant sin guardar texto plano',async()=>{
  const a=await useAuth(1,{keyBase64:key,assertOwnership:pretendHeld}),b=await useAuth(2,{keyBase64:key,assertOwnership:pretendHeld});
  a.state.creds.me={id:'secreto-tenant-uno'};b.state.creds.me={id:'secreto-tenant-dos'};
  await Promise.all([a.saveCreds(),b.saveCreds()]);
  await a.state.keys.set({session:{foo:{key:Buffer.from([1,2,3]),secret:'privado'}},'app-state-sync-key':{bar:{keyData:Buffer.from([4])}}});
  const restored=await useAuth(1,{keyBase64:key,assertOwnership:pretendHeld}),second=await useAuth(2,{keyBase64:key,assertOwnership:pretendHeld});
  expect(restored.state.creds.me.id).toBe('secreto-tenant-uno');expect(second.state.creds.me.id).toBe('secreto-tenant-dos');
  expect((await restored.state.keys.get('session',['foo','missing'])).foo).toEqual({key:Buffer.from([1,2,3]),secret:'privado'});
  expect((await second.state.keys.get('session',['foo'])).foo).toBeNull();
  const rows=await db.query("SELECT encode(ciphertext,'hex') ct FROM baileys_tenant_auth");
  expect(JSON.stringify(rows.rows)).not.toContain(Buffer.from('privado').toString('hex'));
 });
 it('lote de claves omite cambios idénticos y el borrado afecta solo tenant',async()=>{
  const a=await useAuth(1,{keyBase64:key,assertOwnership:pretendHeld}),b=await useAuth(2,{keyBase64:key,assertOwnership:pretendHeld});
  await a.state.keys.set({session:{a:{n:1},b:{n:2}}});await b.state.keys.set({session:{a:{n:9}}});
  const row=await db.query("SELECT encode(nonce,'hex') nonce,updated_at FROM baileys_tenant_auth WHERE tenant_id=1 AND category='session' AND key_id='a'");
  await a.state.keys.set({session:{a:{n:1},b:null,c:{n:3}}});
  const again=await db.query("SELECT encode(nonce,'hex') nonce,updated_at FROM baileys_tenant_auth WHERE tenant_id=1 AND category='session' AND key_id='a'");
  expect(again.rows).toEqual(row.rows);expect(await a.state.keys.get('session',['a','b','c'])).toEqual({a:{n:1},b:null,c:{n:3}});
  expect(await b.state.keys.get('session',['a'])).toEqual({a:{n:9}});
 });
 it('si falla el borrado de un lote se revierte también el alta del mismo lote',async()=>{
  const a=await useAuth(1,{keyBase64:key,assertOwnership:pretendHeld});await a.state.keys.set({session:{previa:{n:1}}});
  await db.query(`CREATE FUNCTION test_baileys_delete_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'fallo simulado'; END $$;
    CREATE TRIGGER test_baileys_no_delete BEFORE DELETE ON baileys_tenant_auth FOR EACH ROW EXECUTE FUNCTION test_baileys_delete_fail()`);
  try {
   await expect(a.state.keys.set({session:{previa:null,nueva:{n:2}}})).rejects.toThrow();
   const rows=(await db.query("SELECT key_id FROM baileys_tenant_auth WHERE tenant_id=1 ORDER BY key_id")).rows;
   expect(rows).toEqual([{key_id:'previa'}]);
  } finally {await db.query('DROP TRIGGER test_baileys_no_delete ON baileys_tenant_auth; DROP FUNCTION test_baileys_delete_fail()')}
 });
 it('clave equivocada o datos corruptos fallan cerrado sin borrar ni regenerar',async()=>{
  const a=await useAuth(1,{keyBase64:key,assertOwnership:pretendHeld});await a.saveCreds();
  await expect(useAuth(1,{keyBase64:other,assertOwnership:pretendHeld})).rejects.toThrow(/ilegible/);
  await db.query("UPDATE baileys_tenant_auth SET auth_tag=decode(repeat('00',16),'hex') WHERE tenant_id=1");
  await expect(useAuth(1,{keyBase64:key,assertOwnership:pretendHeld})).rejects.toThrow(/ilegible/);
  expect((await db.query('SELECT count(*)::int n FROM baileys_tenant_auth')).rows[0].n).toBe(1);
 });
 it('no crea credenciales nuevas si quedan llaves de una sesión incompleta',async()=>{
  const a=await useAuth(1,{keyBase64:key,assertOwnership:pretendHeld});await a.state.keys.set({session:{a:{n:1}}});
  await expect(useAuth(1,{keyBase64:key,assertOwnership:pretendHeld})).rejects.toThrow(/incompleto/);
  expect((await db.query('SELECT count(*)::int n FROM baileys_tenant_auth')).rows[0].n).toBe(1);
 });
 it('pérdida durante una transacción revierte la escritura en progreso',async()=>{
  let held=true;
  const check=async()=>{if(!held)throw Error('lease perdido')};
  const transaction=fn=>apiDb.withTransaction(async db=>fn({query:async(...args)=>{const result=await db.query(...args);if(String(args[0]).includes('INSERT INTO baileys_tenant_auth'))held=false;return result}}));
  const a=await useAuth(1,{keyBase64:key,transaction,assertOwnership:check});
  await expect(a.state.keys.set({session:{x:{n:1}}})).rejects.toThrow('lease perdido');
  expect((await db.query('SELECT count(*)::int n FROM baileys_tenant_auth')).rows[0].n).toBe(0);
  await expect(a.state.keys.get('session',['x'])).rejects.toThrow('lease perdido');
 });
 it('verifica el lease al ejecutar operaciones encoladas sin perder el snapshot de credenciales',async()=>{
  let block=false,release,held=true;const barrier=new Promise(r=>{release=r});
  const check=async()=>{if(block){block=false;await barrier}if(!held)throw Error('lease perdido')};
  const a=await useAuth(1,{keyBase64:key,assertOwnership:check});block=true;
  a.state.creds.me={id:'primero'};const first=a.saveCreds();a.state.creds.me={id:'segundo'};const second=a.saveCreds();
  await new Promise(r=>setImmediate(r));held=false;release();
  await expect(first).rejects.toThrow('lease perdido');await expect(second).rejects.toThrow('lease perdido');
  expect((await db.query('SELECT count(*)::int n FROM baileys_tenant_auth')).rows[0].n).toBe(0);
 });
 it('instantáneas de credenciales encoladas se guardan en el orden original',async()=>{
  let block=false,release;const barrier=new Promise(r=>{release=r});
  const check=async()=>{if(block){block=false;await barrier}};
  const a=await useAuth(1,{keyBase64:key,assertOwnership:check});block=true;
  a.state.creds.me={id:'primero'};const first=a.saveCreds();a.state.creds.me={id:'segundo'};const second=a.saveCreds();
  release();await Promise.all([first,second]);
  const restored=await useAuth(1,{keyBase64:key,assertOwnership:pretendHeld});expect(restored.state.creds.me.id).toBe('segundo');
 });
 it('caída real del coordinador impide escrituras nuevas del adaptador anterior',async()=>{
  const {acquireBaileysTenantLease}=await import('../services/baileysTenantLease.js');
  let notify;const lost=new Promise(r=>{notify=r});
  const applicationName='gn_lease_test_'+randomBytes(12).toString('hex');
  class TestClient extends pg.Client {constructor(options){super({...options,application_name:applicationName})}}
  const lease=await acquireBaileysTenantLease(1,{connectionString:dsn,onLost:notify,Client:TestClient});let replacement;
  try{
   const a=await useAuth(1,{keyBase64:key,assertOwnership:()=>lease.assertHeld()});await a.saveCreds();
   const before=(await db.query('SELECT count(*)::int n FROM baileys_tenant_auth WHERE tenant_id=1')).rows[0].n;
   const pid=(await db.query("SELECT pid FROM pg_stat_activity WHERE application_name=$1 AND datname=current_database() AND usename=current_user",[applicationName])).rows;
   expect(pid).toHaveLength(1);await db.query('SELECT pg_terminate_backend($1)',[pid[0].pid]);
   let timer;try{await Promise.race([lost,new Promise((_,rej)=>{timer=setTimeout(()=>rej(Error('no se detectó caída')),3000)})])}finally{clearTimeout(timer)}
   replacement=await acquireBaileysTenantLease(1,{connectionString:dsn});expect(replacement).toBeTruthy();
   await expect(a.state.keys.set({session:{old:{n:1}}})).rejects.toThrow();
   expect((await db.query('SELECT count(*)::int n FROM baileys_tenant_auth WHERE tenant_id=1')).rows[0].n).toBe(before);
   const b=await useAuth(1,{keyBase64:key,assertOwnership:()=>replacement.assertHeld()});
   await b.state.keys.set({session:{new:{n:2}}});expect((await b.state.keys.get('session',['new'])).new).toEqual({n:2});
  }finally{await replacement?.release();await lease.release()}
 });
 it('requiere comprobación explícita de coordinación antes de leer credenciales',async()=>{await expect(useAuth(1,{keyBase64:key})).rejects.toThrow(/coordinación/)});
 it('no acepta tenant sin identificar ni clave insegura',async()=>{
  await expect(useAuth(0,{keyBase64:key,assertOwnership:pretendHeld})).rejects.toThrow(/Tenant/);
  await expect(useAuth(1,{keyBase64:'abc'})).rejects.toThrow(/base64/);
 });
 it('no continúa usando el estado si falló una transacción',async()=>{
  const a=await useAuth(1,{keyBase64:key,assertOwnership:pretendHeld,transaction:async()=>{throw Error('fallo de base')}});
  await expect(a.state.keys.set({session:{a:{n:1}}})).rejects.toThrow('fallo de base');
  await expect(a.state.keys.get('session',['a'])).rejects.toThrow('fallo de base');
  expect((await db.query('SELECT count(*)::int n FROM baileys_tenant_auth')).rows[0].n).toBe(0);
 });
});
