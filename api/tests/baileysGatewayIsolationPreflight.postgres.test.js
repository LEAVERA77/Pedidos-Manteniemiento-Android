/** Prueba local con roles y BD aleatorios, no conecta a Neon ni producción. */
import {afterAll,beforeAll,describe,expect,it} from 'vitest';
import {randomBytes} from 'node:crypto';
import pg from 'pg';
import {inspectBaileysGatewayIsolation as inspect} from '../services/baileysGatewayIsolationPreflight.js';
const dsn=process.env.CAMPO_OFFLINE_TEST_DATABASE_URL||'';
if(dsn){const u=new URL(dsn);if(!['postgres:','postgresql:'].includes(u.protocol)||u.hostname!=='127.0.0.1'||u.port!=='55442'||u.pathname!=='/campo_offline_test'||u.search||u.hash)throw Error('Solo PostgreSQL local descartable');}
const names=['baileys_tenant_auth','baileys_tenant_fence','baileys_tenant_fence_identity','baileys_tenant_safety','baileys_tenant_optout','baileys_tenant_safety_audit','baileys_trusted_contacts','baileys_trusted_contacts_audit','baileys_tenant_delivery_ledger','baileys_tenant_response_outbox','baileys_tenant_inbound_journal','baileys_guard_contacts','baileys_guard_inbound_ids','baileys_guard_limits','baileys_guard_attempts','baileys_warmup_state','baileys_admin_audit','baileys_session_admin_audit'];
describe.skipIf(!dsn)('preflight parcial del rol gateway en PG local',()=>{
 const suffix=randomBytes(10).toString('hex'),dbName='gn_gateway_test_'+suffix,role='gn_gateway_'+suffix,via='gn_gateway_grant_'+suffix;
 let control,owner,gateway,createdDb=false,createdRole=false,createdVia=false;
 beforeAll(async()=>{
  control=new pg.Client({connectionString:dsn});await control.connect();
  await control.query(`CREATE ROLE "${role}" LOGIN NOINHERIT`);createdRole=true;
  await control.query(`CREATE ROLE "${via}" NOLOGIN NOINHERIT`);createdVia=true;
  await control.query(`CREATE DATABASE "${dbName}" TEMPLATE template0`);createdDb=true;
  const u=new URL(dsn);u.pathname='/'+dbName;owner=new pg.Client({connectionString:u.toString()});await owner.connect();
  for(const name of names)await owner.query(`CREATE TABLE public."${name}" (v TEXT)`);
  await owner.query(`REVOKE CREATE ON SCHEMA public FROM PUBLIC; REVOKE CREATE ON DATABASE "${dbName}" FROM PUBLIC`);
  u.username=role;u.password='';gateway=new pg.Client({connectionString:u.toString()});await gateway.connect();
 });
 afterAll(async()=>{await gateway?.end();await owner?.end();if(createdDb)await control.query(`DROP DATABASE "${dbName}"`);if(createdRole)await control.query(`DROP ROLE "${role}"`);if(createdVia)await control.query(`DROP ROLE "${via}"`);await control?.end()});
 const test=()=>inspect({query:(...args)=>gateway.query(...args)});
 it('con separación de permisos supera solo esta revisión parcial',async()=>{
  expect(await test()).toEqual({passed:true,issues:[],missingTables:0});
 });
 it('un rol separado no puede leer, modificar ni borrar el estado protegido',async()=>{
  await owner.query("INSERT INTO public.baileys_tenant_auth(v) VALUES('dato-ficticio')");
  for(const sql of ['SELECT * FROM public.baileys_tenant_auth','DELETE FROM public.baileys_tenant_auth','TRUNCATE public.baileys_tenant_auth'])
   await expect(gateway.query(sql)).rejects.toMatchObject({code:'42501'});
  expect((await owner.query('SELECT count(*)::int AS n FROM public.baileys_tenant_auth')).rows[0].n).toBe(1);
 });
 it('separar Baileys no protege otros datos si el gateway conserva SQL libre',async()=>{
  await owner.query('CREATE TABLE public.gn_sample_app(tenant_id int, value text)');
  try{
   await owner.query("INSERT INTO public.gn_sample_app VALUES(1,'uno'),(2,'dos')");
   await owner.query(`GRANT SELECT,DELETE ON public.gn_sample_app TO "${role}"`);
   expect((await test()).passed).toBe(true); // esta revisión solo cubre tablas Baileys
   await gateway.query('BEGIN');
   try{expect((await gateway.query('DELETE FROM public.gn_sample_app WHERE tenant_id=2')).rowCount).toBe(1)}
   finally{await gateway.query('ROLLBACK')}
   expect((await owner.query('SELECT count(*)::int n FROM public.gn_sample_app')).rows[0].n).toBe(2);
  }finally{await owner.query('DROP TABLE public.gn_sample_app')}
 });
 it('detecta acceso directo y por columna, incluso con NOINHERIT y SET ROLE disponible',async()=>{
  try{
   await owner.query(`GRANT SELECT(v) ON public.baileys_tenant_auth TO "${via}"`);await owner.query(`GRANT "${via}" TO "${role}"`);
   expect((await test()).issues).toContain('table_access');
  }finally{await owner.query(`REVOKE "${via}" FROM "${role}"`);await owner.query(`REVOKE SELECT(v) ON public.baileys_tenant_auth FROM "${via}"`)}
  expect((await test()).passed).toBe(true);
 });
 it('detecta acceso otorgado a PUBLIC y modificación de schema',async()=>{
  try{await owner.query('GRANT UPDATE ON public.baileys_tenant_response_outbox TO PUBLIC');expect((await test()).issues).toContain('table_access')}
  finally{await owner.query('REVOKE UPDATE ON public.baileys_tenant_response_outbox FROM PUBLIC')}
  try{await owner.query(`GRANT CREATE ON SCHEMA public TO "${role}"`);expect((await test()).issues).toContain('can_create')}
  finally{await owner.query(`REVOKE CREATE ON SCHEMA public FROM "${role}"`)}
 });
 it('detecta funciones SECURITY DEFINER ejecutables y tablas faltantes',async()=>{
  try{await owner.query('CREATE FUNCTION public.gn_probe() RETURNS integer LANGUAGE sql SECURITY DEFINER AS $$ SELECT 1 $$');expect((await test()).issues).toContain('callable_definer')}
  finally{await owner.query('DROP FUNCTION public.gn_probe()')}
  try{await owner.query('ALTER TABLE public.baileys_tenant_auth RENAME TO temporal_baileys_tenant_auth');expect((await test()).issues).toContain('protected_tables_missing')}
  finally{await owner.query('ALTER TABLE public.temporal_baileys_tenant_auth RENAME TO baileys_tenant_auth')}
 });
 it('deniega al owner y rechaza diagnóstico incompleto',async()=>{
  const ownerResult=await inspect({query:(...a)=>owner.query(...a)});expect(ownerResult.passed).toBe(false);expect(ownerResult.issues).toContain('dangerous_role');expect(ownerResult.issues).toContain('table_access');
  await expect(inspect({query:async()=>({rows:[{}]})})).rejects.toThrow(/incompleto/);
 });
});
