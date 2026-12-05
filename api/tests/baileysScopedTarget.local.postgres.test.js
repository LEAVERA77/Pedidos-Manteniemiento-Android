/* Solo PostgreSQL local descartable. No ejecutar en Neon. */
import {describe,it,expect,beforeAll,afterAll} from 'vitest';
import {randomBytes} from 'node:crypto';
import pg from 'pg';
import {createScopedBusinessResolver} from '../staging/baileysBusinessScoped.js';
import {createScopedBaileysTargetResolver} from '../staging/baileysTargetScoped.js';
const dsn=process.env.BAILEYS_TARGET_LOCAL_TEST_DSN||'';
if(dsn!=='postgresql://test_local:local_only@127.0.0.1:55444/postgres'&&dsn)throw Error('Solo PostgreSQL local descartable explícito');
describe.skipIf(!dsn)('target scoped con PostgreSQL local y rol de lectura',()=>{
 const suffix=randomBytes(12).toString('hex'),db='target_test_'+suffix,role='target_reader_'+suffix;
 let admin,owner,reader,createdDb=false,createdRole=false;
 beforeAll(async()=>{
  admin=new pg.Client({connectionString:dsn});await admin.connect();
  await admin.query(`CREATE ROLE "${role}" LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS`);createdRole=true;
  await admin.query(`CREATE DATABASE "${db}" TEMPLATE template0`);createdDb=true;
  owner=new pg.Client({connectionString:dsn.replace('/postgres','/'+db)});await owner.connect();
  await owner.query("CREATE TABLE public.clientes(id int PRIMARY KEY,nombre text,tipo text,activo boolean,active_business_type text); CREATE TABLE public.pedidos(id int PRIMARY KEY,business_type text); INSERT INTO clientes VALUES(1,'Agua','cooperativa_agua',true,'agua'),(2,'Municipio','municipio',true,'municipio'),(3,'Inactiva','municipio',false,'municipio'),(4,'Desconocida','cooperativa_agua',true,'desconocido')");
  await owner.query(`REVOKE CREATE ON SCHEMA public FROM PUBLIC; GRANT USAGE ON SCHEMA public TO "${role}"; GRANT SELECT ON public.clientes TO "${role}"`);
  const url=new URL(dsn);url.username=role;url.password='';url.pathname='/'+db;reader=new pg.Client({connectionString:url.toString()});await reader.connect();
 });
 afterAll(async()=>{await reader?.end();await owner?.end();if(createdDb)await admin.query(`DROP DATABASE "${db}"`);if(createdRole)await admin.query(`DROP ROLE "${role}"`);await admin?.end()});
 it('resuelve dos entidades con consultas reales y rechaza inactiva, desconocida y escritura',async()=>{
  const query=(...a)=>reader.query(...a);const resolve=createScopedBaileysTargetResolver({queryTenant:query,resolveBusiness:createScopedBusinessResolver({query})});
  const [a,b]=await Promise.all([resolve(1),resolve(2)]);expect(a).toMatchObject({tenantId:1,businessType:'agua'});expect(b).toMatchObject({tenantId:2,businessType:'municipio'});
  await expect(resolve(3)).rejects.toThrow(/inactivo/);await expect(resolve(4)).rejects.toThrow('BAILEYS_NEGOCIO_NO_VERIFICADO');
  await expect(reader.query("UPDATE clientes SET nombre='otro' WHERE id=1")).rejects.toMatchObject({code:'42501'});
 });
});
