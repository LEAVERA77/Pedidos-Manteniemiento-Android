/** JWT y middleware reales, únicamente sobre una base aleatoria local descartable. */
import {afterAll,beforeAll,describe,expect,it} from 'vitest';
import {randomBytes,randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import express from 'express';import request from 'supertest';import pg from 'pg';
const dsn=process.env.CAMPO_OFFLINE_TEST_DATABASE_URL||'';
if(dsn){const u=new URL(dsn);if(!['postgres:','postgresql:'].includes(u.protocol)||u.hostname!=='127.0.0.1'||u.port!=='55442'||u.pathname!=='/campo_offline_test'||u.search||u.hash)throw Error('Solo PostgreSQL local descartable')}
describe.skipIf(!dsn)('trabajo de campo con autenticación HTTP real',()=>{
 const name='gn_campo_auth_'+randomBytes(12).toString('hex');let control,db,apiDb,app,sign,confirmedPayload,created=false;const saved={};
 beforeAll(async()=>{
  for(const k of ['DB_CONNECTION','JWT_SECRET','AUTH_STRICT_TENANT','ENFORCE_TENANT_HOST'])saved[k]=process.env[k];
  control=new pg.Client({connectionString:dsn});await control.connect();await control.query(`CREATE DATABASE "${name}" TEMPLATE template0`);created=true;
  const url=new URL(dsn);url.pathname='/'+name;process.env.DB_CONNECTION=url.toString();process.env.JWT_SECRET='secreto-local-ficticio-solo-para-test-mayor-de-32-bytes';delete process.env.AUTH_STRICT_TENANT;delete process.env.ENFORCE_TENANT_HOST;
  db=new pg.Client({connectionString:url.toString()});await db.connect();
  await db.query(`CREATE TABLE clientes(id integer primary key,activo boolean,tipo text,active_business_type text,nombre text);
   CREATE TABLE usuarios(id integer primary key,tenant_id integer,activo boolean,rol text,nombre text,email text);
   INSERT INTO clientes VALUES(1,true,'cooperativa_electrica','electricidad','Uno'),(2,true,'cooperativa_agua','agua','Dos');
   INSERT INTO usuarios VALUES(7,1,true,'tecnico','Tecnico','test1@invalid.test'),(8,2,true,'tecnico','Dos','test2@invalid.test');
   CREATE TABLE pedidos (id integer primary key,tenant_id int,business_type text,tipo_trabajo text,estado text,avance int,tecnico_asignado_id int,
    fecha_asignacion timestamptz,fecha_avance timestamptz,lat double precision,lng double precision,cliente text,
    usuario_inicio_id int,usuario_avance_id int,usuario_cierre_id int,foto_base64 text,trabajo_realizado text,tecnico_cierre text,
    fecha_cierre timestamptz,foto_cierre text,firma_cliente text,checklist_seguridad text,telefono_contacto text);
   CREATE TABLE tenant_geocerca_settings(tenant_id integer primary key,habilitada boolean,radio_metros integer);
   CREATE TABLE pedido_materiales(id serial primary key,pedido_id int REFERENCES pedidos(id),descripcion text,cantidad numeric,unidad text);
   INSERT INTO pedidos(id,tenant_id,business_type,estado,avance,tecnico_asignado_id,fecha_asignacion,lat,lng)
    VALUES(10,1,'electricidad','Asignado',0,7,'2026-01-01',-31.3,-60.1);
   INSERT INTO tenant_geocerca_settings VALUES(1,true,100);`);
  await db.query(readFileSync(new URL('../db/migrations/trabajo_campo_offline_operaciones.sql',import.meta.url),'utf8'));
  apiDb=await import('../db/neon.js');sign=(await import('../middleware/auth.js')).signToken;
  app=express();app.use(express.json({limit:'25mb'}));app.use('/pedidos',(await import('../routes/pedidos.js')).default);
 });
 afterAll(async()=>{
  if(apiDb?.pool){const n=apiDb.pool.totalCount;let done=0;const closed=n?new Promise(r=>apiDb.pool.on('remove',()=>{if(++done>=n)r()})):Promise.resolve();await apiDb.pool.end();await closed}
  await db?.end();if(created)await control.query(`DROP DATABASE "${name}"`);await control?.end();
  for(const [k,v] of Object.entries(saved)){if(v===undefined)delete process.env[k];else process.env[k]=v}
 });
 it('rechaza credenciales incorrectas y otra entidad y acepta el usuario real asignado',async()=>{
  const t=Date.now()-1000,p={tipo:'TRABAJO_CAMPO',congelado:true,usuario_id:7,tenant_id:1,pedido_id:10,business_type:'electricidad',operacion_id:randomUUID(),
   base:{estado:'Asignado',avance:0,tecnico_asignado_id:7,fecha_asignacion:'2026-01-01T00:00:00.000Z',fecha_avance:null,lat:-31.3,lng:-60.1,campos_cierre:{trabajo_realizado:null,tecnico_cierre:null,foto_cierre:null,firma_cliente:null,checklist_seguridad:null,telefono_contacto:''}},
   eventos:[{tipo:'inicio',fecha:new Date(t).toISOString(),gps:{lat:-31.3,lng:-60.1,accuracy:5,timestamp:t,fuente:'gps'}}]};
  confirmedPayload=p;const post=token=>{let req=request(app).post('/pedidos/10/trabajo-offline').send(p);return token?req.set('Authorization','Bearer '+token):req};
  await post().expect(401);await post('invalido').expect(401);await post(sign({userId:7})).expect(401);
  await post(sign({userId:7,tenant_id:2})).expect(401);await post(sign({userId:8,tenant_id:2})).expect(400);
  expect((await db.query('SELECT count(*)::int n FROM trabajo_campo_offline_operaciones')).rows[0].n).toBe(0);
  const token=sign({userId:7,tenant_id:1});await post(token).expect(201);await post(token).expect(200);
  expect((await db.query('SELECT count(*)::int n FROM trabajo_campo_offline_operaciones')).rows[0].n).toBe(1);
  await db.query('UPDATE usuarios SET activo=false WHERE id=7');await post(token).expect(401);
  expect((await db.query("SELECT to_regclass('public.configuracion') AS name")).rows[0].name).toBeNull();
 });
 it('admite la variante cliente_id y confirma el mismo diario sin duplicar',async()=>{
  await db.query('UPDATE usuarios SET activo=true WHERE id=7; ALTER TABLE usuarios RENAME COLUMN tenant_id TO cliente_id');
  const token=sign({userId:7,tenant_id:1});
  await request(app).post('/pedidos/10/trabajo-offline').set('Authorization','Bearer '+token).send(confirmedPayload).expect(200);
  expect((await db.query('SELECT count(*)::int n FROM trabajo_campo_offline_operaciones')).rows[0].n).toBe(1);
  expect((await db.query("SELECT to_regclass('public.configuracion') AS name")).rows[0].name).toBeNull();
 });
});
