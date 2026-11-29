/** Exclusivamente PostgreSQL descartable local; base aleatoria eliminada tras el ensayo. */
import {randomBytes} from 'node:crypto';
import {beforeAll,afterAll,describe,it,expect} from 'vitest';
import express from 'express';
import request from 'supertest';
import pg from 'pg';
const dsn=process.env.CAMPO_OFFLINE_TEST_DATABASE_URL||'';
if(dsn){const u=new URL(dsn);if(!['postgres:','postgresql:'].includes(u.protocol)||u.hostname!=='127.0.0.1'||u.port!=='55442'||u.pathname!=='/campo_offline_test'||u.search||u.hash)throw Error('Solo PostgreSQL local descartable');}
describe.skipIf(!dsn)('directorio con columna cliente_id y PostgreSQL aislado',()=>{
 const name='gn_dir_test_'+randomBytes(12).toString('hex');let control,db,apiDb,app,sign,created=false;const saved={};
 beforeAll(async()=>{
  for(const k of ['DB_CONNECTION','JWT_SECRET','DIRECTORIO_NOMBRES_API_ENABLED','DIRECTORIO_USUARIOS_API_ENABLED','API_SESION_ESTADO_ENABLED','AUTH_STRICT_TENANT','ENFORCE_TENANT_HOST'])saved[k]=process.env[k];
  control=new pg.Client({connectionString:dsn});await control.connect();await control.query(`CREATE DATABASE "${name}" TEMPLATE template0`);created=true;
  const url=new URL(dsn);url.pathname='/'+name;process.env.DB_CONNECTION=url.toString();process.env.JWT_SECRET='clave-ficticia-local-para-pruebas-de-mas-de-32-bytes';
  delete process.env.AUTH_STRICT_TENANT;delete process.env.ENFORCE_TENANT_HOST;
  db=new pg.Client({connectionString:url.toString()});await db.connect();
  await db.query(`CREATE TABLE clientes(id integer PRIMARY KEY, activo boolean);
   CREATE TABLE usuarios(id integer PRIMARY KEY,cliente_id integer,nombre text,email text,rol text,activo boolean);
   INSERT INTO clientes VALUES (1,true),(2,true),(3,false);
   INSERT INTO usuarios VALUES (1,1,'Admin A','a@invalid.test','admin',true),(2,1,'Tecnica A','b@invalid.test','tecnico',true),
    (3,2,'Secreto B','c@invalid.test','supervisor',true),(4,1,'Ex A','d@invalid.test','tecnico',false),
    (5,1,'No autorizado','e@invalid.test','visitante',true),(6,3,'Inactiva','f@invalid.test','admin',true),
    (7,NULL,'Sin entidad','g@invalid.test','admin',true),(8,1,NULL,'fallback@invalid.test','tecnico',false)`);
  await db.query("ALTER TABLE usuarios ADD COLUMN telefono text, ADD COLUMN telefono_whatsapp text, ADD COLUMN whatsapp_notificaciones boolean; UPDATE usuarios SET telefono='local-A', whatsapp_notificaciones=false WHERE id=2; UPDATE usuarios SET telefono='privado-B' WHERE id=3");
  apiDb=await import('../db/neon.js');const route=(await import('../routes/directorioNombres.js')).default;sign=(await import('../middleware/auth.js')).signToken;
  app=express();app.use(express.json());app.use('/api/directorio',route);app.use('/api/sesion',(await import('../routes/estadoSesion.js')).default);
 });
 afterAll(async()=>{
  // pg-pool.end() puede resolver antes del evento 'remove'/cierre del socket.
  // Esperar la desconexión propia; jamás forzar la desconexión de otros procesos.
  if(apiDb?.pool){
   const count=apiDb.pool.totalCount;let removed=0;
   const closed=count?new Promise(resolve=>apiDb.pool.on('remove',()=>{if(++removed>=count)resolve()})):Promise.resolve();
   await apiDb.pool.end();await closed;
  }
  await db?.end();if(created)await control.query(`DROP DATABASE "${name}"`);await control?.end();
  for(const [k,v] of Object.entries(saved)){if(v===undefined)delete process.env[k];else process.env[k]=v;}
 });
 const token=(id,tid)=>sign({userId:id,...(tid===undefined?{}:{tenant_id:tid})});
 const post=(jwt,body)=>request(app).post('/api/directorio/nombres').set('Authorization','Bearer '+jwt).send(body);
 it('deshabilitada antes de autenticar por defecto',async()=>{delete process.env.DIRECTORIO_NOMBRES_API_ENABLED;await request(app).post('/api/directorio/nombres').send({ids:[1]}).expect(503)});
 it('filtra entidad con admin, tecnico, supervisor y conserva inactivos historicos',async()=>{
  process.env.DIRECTORIO_NOMBRES_API_ENABLED='true';
  for(const [id,tid,expected] of [[1,1,[1,2,4]],[2,1,[1,2,4]],[3,2,[3]]]){
   const r=await post(token(id,tid),{ids:[1,2,3,4]}).expect(200);expect(r.headers['cache-control']).toBe('no-store');expect(r.body.rows.map(x=>x.id)).toEqual(expected);expect(Object.keys(r.body.rows[0]).sort()).toEqual(['id','nombre']);
  }
  expect((await post(token(1,1),{ids:[3]}).expect(200)).body.rows).toEqual([]);
  expect((await post(token(1,1),{ids:[8]}).expect(200)).body.rows).toEqual([{id:8,nombre:'fallback@invalid.test'}]);
 });
 it('rechaza JWT ausente, obsoleto o sin tenant, cuentas y roles invalidos',async()=>{
  await request(app).post('/api/directorio/nombres').send({ids:[1]}).expect(401);
  await post(token(1,2),{ids:[1]}).expect(401);await post(token(1),{ids:[1]}).expect(401);
  await post(token(4,1),{ids:[1]}).expect(401);await post(token(5,1),{ids:[1]}).expect(403);
  await post(token(6,3),{ids:[1]}).expect(403);await post(token(7,1),{ids:[1]}).expect(403);
 });
 it('rechaza entradas invalidas y limita cantidad y rango',async()=>{
  const t=token(1,1);for(const body of [{ids:[]},{ids:[0]},{ids:[1.1]},{ids:['1']},{ids:[2147483648]},{ids:[1],tenant:2},{ids:Array(51).fill(1)},{sql:'select 1'},[]])await post(t,body).expect(400);
  expect((await post(t,{ids:[2,2]}).expect(200)).body.rows.map(r=>r.id)).toEqual([2]);
 });
 it('activos está cerrado por defecto aun con nombres habilitado y variante de ruta',async()=>{
  process.env.DIRECTORIO_NOMBRES_API_ENABLED='true';delete process.env.DIRECTORIO_USUARIOS_API_ENABLED;
  for(const path of ['/activos','/activos/','/ACTIVOS'])await request(app).get('/api/directorio'+path).expect(503);
 });
 it('activos limita por entidad y rol sin mostrar inactivos',async()=>{
  process.env.DIRECTORIO_USUARIOS_API_ENABLED='true';
  const get=(id,tid)=>request(app).get('/api/directorio/activos').set('Authorization','Bearer '+token(id,tid));
  const a=await get(2,1).expect(200);expect(a.headers['cache-control']).toBe('no-store');
  expect(a.body.rows.map(r=>r.id).sort((x,y)=>x-y)).toEqual([1,2,5]);
  expect(a.body.rows.find(r=>r.id===2)).toMatchObject({telefono:'local-A',whatsapp_notificaciones:false});
  expect(JSON.stringify(a.body)).not.toContain('privado-B');
  const b=await get(3,2).expect(200);expect(b.body.rows.map(r=>r.id)).toEqual([3]);
  await get(5,1).expect(403);await get(6,3).expect(403);await get(7,1).expect(403);
  await get(1,2).expect(401);await get(1).expect(401);
  await request(app).get('/api/directorio/activos?tenant_id=2').set('Authorization','Bearer '+token(1,1)).expect(400);
  await db.query("UPDATE usuarios SET rol='visitante' WHERE id=1");await get(1,1).expect(403);
  await db.query("UPDATE usuarios SET rol='admin' WHERE id=1");
 });
 it('activos no entrega un listado truncado si supera el limite',async()=>{
  await db.query(`INSERT INTO usuarios (id, cliente_id, nombre, rol, activo) SELECT i,1,'Test','tecnico',true FROM generate_series(10000,15000) i`);
  await request(app).get('/api/directorio/activos').set('Authorization','Bearer '+token(1,1)).expect(503);
  await db.query('DELETE FROM usuarios WHERE id BETWEEN 10000 AND 15000');
 });
 it('sonda de sesión separa rechazo de disponibilidad y no acepta tenant cliente',async()=>{
  delete process.env.API_SESION_ESTADO_ENABLED;
  await request(app).get('/api/sesion/estado').expect(503);
  process.env.API_SESION_ESTADO_ENABLED='true';
  const get=(id,tid)=>request(app).get('/api/sesion/estado').set('Authorization','Bearer '+token(id,tid));
  await request(app).get('/api/sesion/estado').expect(401);
  const ok=await get(1,1).expect(200);expect(ok.body).toEqual({ok:true});expect(ok.headers['cache-control']).toBe('no-store');
  await get(2,1).expect(200);await get(3,2).expect(200);await get(4,1).expect(401);await get(6,3).expect(401);
  await get(7,1).expect(401);await get(1,2).expect(401);await get(1).expect(401);
  await request(app).get('/api/sesion/estado?tenant_id=2').set('Authorization','Bearer '+token(1,1)).expect(400);
 });
 it('ausencia de columna tenant falla cerrado',async()=>{await db.query('ALTER TABLE usuarios DROP COLUMN cliente_id');await post(token(1,1),{ids:[1,3]}).expect(503);await request(app).get('/api/directorio/activos').set('Authorization','Bearer '+token(1,1)).expect(503);await request(app).get('/api/sesion/estado').set('Authorization','Bearer '+token(1,1)).expect(503)});
});
