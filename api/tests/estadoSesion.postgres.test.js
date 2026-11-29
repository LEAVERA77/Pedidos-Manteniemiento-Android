/** Crea y borra una base aleatoria SOLO en PostgreSQL descartable local. */
import {afterAll,beforeAll,describe,expect,it} from 'vitest';
import {randomBytes} from 'node:crypto';
import express from 'express';
import request from 'supertest';
import pg from 'pg';
import jwt from 'jsonwebtoken';
import {existsSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
const dsn=process.env.CAMPO_OFFLINE_TEST_DATABASE_URL||'';
if(dsn){const u=new URL(dsn);if(!['postgres:','postgresql:'].includes(u.protocol)||u.hostname!=='127.0.0.1'||u.port!=='55442'||u.pathname!=='/campo_offline_test'||u.search||u.hash)throw Error('Solo PostgreSQL local descartable')}
describe.skipIf(!dsn)('sonda de sesión con HTTP, JWT y PostgreSQL locales reales',()=>{
 const name='gn_sonda_test_'+randomBytes(12).toString('hex');let control,db,apiDb,app,server,secret,probe,created=false;const saved={};
 beforeAll(async()=>{
  for(const k of ['DB_CONNECTION','JWT_SECRET','ENFORCE_TENANT_HOST','API_SESION_ESTADO_ENABLED','NEON_QUERY_CACHE_ENABLE_IN_TESTS'])saved[k]=process.env[k];
  control=new pg.Client({connectionString:dsn});await control.connect();await control.query(`CREATE DATABASE "${name}" TEMPLATE template0`);created=true;
  const u=new URL(dsn);u.pathname='/'+name;process.env.DB_CONNECTION=u.toString();
  process.env.JWT_SECRET=secret='secreto-ficticio-local-sonda-mayor-32-caracteres';process.env.API_SESION_ESTADO_ENABLED='true';
  process.env.NEON_QUERY_CACHE_ENABLE_IN_TESTS='1';delete process.env.ENFORCE_TENANT_HOST;
  db=new pg.Client({connectionString:u.toString()});await db.connect();
  await db.query(`CREATE TABLE clientes(id integer primary key,activo boolean);
   CREATE TABLE usuarios(id integer primary key,tenant_id integer,activo boolean,rol text);
   INSERT INTO clientes VALUES (1,true),(2,true);
   INSERT INTO usuarios VALUES (7,1,true,'tecnico'),(8,2,true,'tecnico');`);
  apiDb=await import('../db/neon.js');app=express();app.use('/api/sesion',(await import('../routes/estadoSesion.js')).default);
  server=await new Promise(r=>{const s=app.listen(0,'127.0.0.1',()=>r(s))});
  const file=existsSync(resolve('../modules/sonda-sesion-api.js'))?resolve('../modules/sonda-sesion-api.js'):resolve('../app/src/main/assets/modules/sonda-sesion-api.js');
  probe=(await import(pathToFileURL(file).href)).sondearSesionApi;
 });
 afterAll(async()=>{
  if(server)await new Promise((r,j)=>server.close(e=>e?j(e):r()));
  if(apiDb?.pool){const n=apiDb.pool.totalCount;let done=0;const closed=n?new Promise(r=>apiDb.pool.on('remove',()=>{if(++done>=n)r()})):Promise.resolve();await apiDb.pool.end();await closed}
  await db?.end();if(created)await control.query(`DROP DATABASE "${name}"`);await control?.end();
  for(const [k,v] of Object.entries(saved)){if(v===undefined)delete process.env[k];else process.env[k]=v}
 });
 const sign=(p,options)=>jwt.sign(p,secret,options);
 const get=t=>request(app).get('/api/sesion/estado').set('Authorization','Bearer '+t);
 it('requiere token válido con identidad y entidad, no consulta ni cambia selector global',async()=>{
  const t=sign({userId:7,tenant_id:1});const ok=await get(t).expect(200);expect(ok.body).toEqual({ok:true});expect(ok.headers['cache-control']).toContain('no-store');
  await get(sign({userId:7,tenant_id:2})).expect(401);await get(sign({userId:7})).expect(401);await get(sign({userId:7,tenant_id:1},{expiresIn:-1})).expect(401);
  await request(app).get('/api/sesion/estado?tenant_id=2').set('Authorization','Bearer '+t).expect(400);
  expect((await db.query("SELECT to_regclass('public.configuracion') as name")).rows[0].name).toBeNull();
 });
 it('revalida inmediatamente cambios reales de cuenta, tenant y cliente aun con caché habilitada',async()=>{
  const t=sign({userId:7,tenant_id:1});await get(t).expect(200);
  await db.query('UPDATE usuarios SET activo=false WHERE id=7');await get(t).expect(401);
  await db.query('UPDATE usuarios SET activo=true,tenant_id=2 WHERE id=7');await get(t).expect(401);
  await get(sign({userId:7,tenant_id:2})).expect(200);
  await db.query('UPDATE clientes SET activo=false WHERE id=2');await get(sign({userId:7,tenant_id:2})).expect(401);
  await db.query('UPDATE clientes SET activo=true WHERE id=2');await db.query('UPDATE usuarios SET tenant_id=1 WHERE id=7');
 });
 it('cliente real distingue fallo de servicio, éxito y revocación sin SQL de cliente',async()=>{
  const token=sign({userId:7,tenant_id:1}),base='http://127.0.0.1:'+server.address().port;
  const args={apiUrl:p=>base+p,token,tokenActual:()=>token,timeoutMs:2000};
  expect(await probe(args)).toBe('ok');
  process.env.API_SESION_ESTADO_ENABLED='false';expect(await probe(args)).toBe('no_disponible');process.env.API_SESION_ESTADO_ENABLED='true';
  await db.query('UPDATE usuarios SET activo=false WHERE id=7');expect(await probe(args)).toBe('sesion_rechazada');
  await db.query('UPDATE usuarios SET activo=true WHERE id=7');
 });
 it('falla cerrado si falta esquema requerido',async()=>{
  await db.query('ALTER TABLE clientes RENAME COLUMN activo TO activo_ausente');
  try {await get(sign({userId:7,tenant_id:1})).expect(503)} finally {await db.query('ALTER TABLE clientes RENAME COLUMN activo_ausente TO activo')}
 });
});
