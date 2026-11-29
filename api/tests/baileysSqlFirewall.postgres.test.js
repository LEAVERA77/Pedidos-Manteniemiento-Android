/** Ensayo local de parada del gateway; no demuestra que SQL libre sea seguro. */
import {randomBytes} from 'node:crypto';
import {afterAll,beforeAll,describe,expect,it} from 'vitest';
import express from 'express';
import request from 'supertest';
import pg from 'pg';
const dsn=process.env.CAMPO_OFFLINE_TEST_DATABASE_URL||'';
if(dsn){const u=new URL(dsn);if(!['postgres:','postgresql:'].includes(u.protocol)||u.hostname!=='127.0.0.1'||u.port!=='55442'||u.pathname!=='/campo_offline_test'||u.search||u.hash)throw Error('Solo PostgreSQL local descartable');}
describe.skipIf(!dsn)('cortafuegos SQL con PostgreSQL local',()=>{
 let pool,client,apiDb,router,signToken;const saved={};
 beforeAll(async()=>{
  for(const key of ['DB_CONNECTION','JWT_SECRET','BAILEYS_MULTITENANT_ENABLED','SQL_GATEWAY_DISABLED'])saved[key]=process.env[key];
  process.env.DB_CONNECTION=dsn;process.env.JWT_SECRET='clave-local-ficticia-minimo-treinta-y-dos-caracteres';
  process.env.BAILEYS_MULTITENANT_ENABLED='true';process.env.SQL_GATEWAY_DISABLED='false';
  apiDb=await import('../db/neon.js');({default:router}=await import('../routes/sql.js'));({signToken}=await import('../middleware/auth.js'));
  pool=new pg.Pool({connectionString:dsn});client=await pool.connect();
 });
 afterAll(async()=>{
  client?.release();await pool?.end();await apiDb?.pool.end();
  for(const [k,v] of Object.entries(saved)){if(v===undefined)delete process.env[k];else process.env[k]=v;}
 });
 it('bloquea query y location antes de autenticación, sin borrar datos de otro tenant',async()=>{
  const schema='bt_sql_'+randomBytes(12).toString('hex');let error;
  try{
   await client.query('BEGIN');await client.query(`CREATE SCHEMA "${schema}"`);
   await client.query(`CREATE TABLE "${schema}".ubicaciones_usuarios(tenant_id integer PRIMARY KEY)`);
   await client.query(`INSERT INTO "${schema}".ubicaciones_usuarios VALUES(1),(2)`);
   const app=express();app.use(express.json());app.use('/api/sql',router);
   const token=signToken({userId:1,tenant_id:1,rol:'admin'});
   const q=`DELETE FROM "${schema}".ubicaciones_usuarios WHERE tenant_id=2`;
   for(const path of ['query','location']){
    await request(app).post(`/api/sql/${path}`).set('Authorization',`Bearer ${token}`).send({query:q}).expect(503);
   }
   expect((await client.query(`SELECT tenant_id FROM "${schema}".ubicaciones_usuarios ORDER BY tenant_id`)).rows).toEqual([{tenant_id:1},{tenant_id:2}]);
  }catch(e){error=e}finally{await client.query('ROLLBACK')}
  expect((await client.query('SELECT EXISTS(SELECT 1 FROM pg_namespace WHERE nspname=$1) AS exists',[schema])).rows[0].exists).toBe(false);
  if(error)throw error;
 });
});
