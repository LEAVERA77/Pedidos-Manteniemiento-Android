/** Solo PostgreSQL local descartable. No usar ni adaptar este ensayo para Neon. */
import {randomBytes} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {afterAll,beforeAll,describe,expect,it} from 'vitest';
import pg from 'pg';
const dsn=process.env.CAMPO_OFFLINE_TEST_DATABASE_URL||'';
if(dsn){const u=new URL(dsn);if(!['postgres:','postgresql:'].includes(u.protocol)||u.hostname!=='127.0.0.1'||u.port!=='55442'||u.pathname!=='/campo_offline_test'||u.search||u.hash)throw Error('Solo PostgreSQL local descartable');}

describe.skipIf(!dsn)('rol acotado y esquema transaccional de prueba local',()=>{
 let pool,client;
 beforeAll(async()=>{pool=new pg.Pool({connectionString:dsn});client=await pool.connect()});
 afterAll(async()=>{client?.release();await pool?.end()});
 async function trial(fail=false){
  const suffix=randomBytes(12).toString('hex');const role='bt_role_'+suffix,schema='bt_schema_'+suffix;
  let error;
  try{
   await client.query('BEGIN');
   // CREATE ROLE y GRANT son operaciones de clúster/base: solo en este servidor local.
   await client.query(`CREATE ROLE "${role}" NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS`);
   await client.query(`GRANT CREATE ON DATABASE campo_offline_test TO "${role}"`);
   await client.query(`SET LOCAL ROLE "${role}"`);
   const permissions=(await client.query(`SELECT r.rolsuper,r.rolcreaterole,r.rolcreatedb,r.rolbypassrls,
    has_schema_privilege(current_user,'public','CREATE') AS public_create
    FROM pg_catalog.pg_roles r WHERE r.rolname=current_user`)).rows[0];
   expect(permissions).toEqual({rolsuper:false,rolcreaterole:false,rolcreatedb:false,rolbypassrls:false,public_create:false});
   await client.query(`CREATE SCHEMA "${schema}"`);
   await client.query(`SET LOCAL search_path TO "${schema}", pg_catalog`);
   await client.query('CREATE TABLE clientes(id integer PRIMARY KEY); CREATE TABLE usuarios(id integer PRIMARY KEY)');
   for(const name of ['baileys_tenant_auth.sql','baileys_guard.sql','baileys_warmup_state.sql','baileys_tenant_safety.sql','baileys_trusted_contacts.sql','baileys_session_admin.sql'])
    await client.query(readFileSync(new URL(`../db/migrations/${name}`,import.meta.url),'utf8'));
   await client.query('INSERT INTO clientes VALUES (1),(2); INSERT INTO usuarios VALUES (1)');
   await client.query("INSERT INTO baileys_tenant_safety(tenant_id,paused,reason) VALUES(1,true,'stop_unverified')");
   expect((await client.query('SELECT tenant_id,paused FROM baileys_tenant_safety')).rows).toEqual([{tenant_id:1,paused:true}]);
   // Comprobar la negativa real sin abortar la transacción que se ensaya.
   await client.query('SAVEPOINT no_public');
   let permissionError;try{await client.query(`CREATE TABLE public."${schema}"(id integer)`)}catch(e){permissionError=e.code}
   await client.query('ROLLBACK TO SAVEPOINT no_public');
   expect(permissionError).toBe('42501');
   if(fail)throw Error('fallo deliberado');
  }catch(e){error=e}finally{await client.query('ROLLBACK')}
  const remaining=await client.query('SELECT EXISTS(SELECT 1 FROM pg_namespace WHERE nspname=$1) AS s, EXISTS(SELECT 1 FROM pg_roles WHERE rolname=$2) AS r',[schema,role]);
  expect(remaining.rows[0]).toEqual({s:false,r:false});
  if(error)throw error;
 }
 it('crea y usa esquema privado sin permisos de escritura en public',async()=>{await trial()});
 it('revierte esquema y rol cuando algo falla',async()=>{await expect(trial(true)).rejects.toThrow('fallo deliberado')});
});
