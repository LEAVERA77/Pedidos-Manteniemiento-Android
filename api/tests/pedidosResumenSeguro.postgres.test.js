/** Prueba aislada: crea y elimina una base aleatoria en PostgreSQL local. */
import {afterAll,beforeAll,describe,expect,it} from 'vitest';
import {randomBytes,createHmac} from 'node:crypto';
import jwt from 'jsonwebtoken';
import express from 'express';import request from 'supertest';import pg from 'pg';
const dsn=process.env.CAMPO_OFFLINE_TEST_DATABASE_URL||'';
if(dsn){const u=new URL(dsn);if(!['postgres:','postgresql:'].includes(u.protocol)||u.hostname!=='127.0.0.1'||u.port!=='55442'||u.pathname!=='/campo_offline_test'||u.search||u.hash)throw Error('Solo PostgreSQL local descartable');}
describe.skipIf(!dsn)('resumen de pedidos con identidad y PostgreSQL real',()=>{
 const name='gn_pedres_test_'+randomBytes(12).toString('hex');let control,db,apiDb,app,sign,created=false;const saved={};
 beforeAll(async()=>{
  for(const k of ['DB_CONNECTION','JWT_SECRET','AUTH_STRICT_TENANT','ENFORCE_TENANT_HOST','PEDIDOS_RESUMEN_API_ENABLED','NEON_QUERY_CACHE_ENABLE_IN_TESTS'])saved[k]=process.env[k];
  control=new pg.Client({connectionString:dsn});await control.connect();await control.query(`CREATE DATABASE "${name}" TEMPLATE template0`);created=true;
  const u=new URL(dsn);u.pathname='/'+name;process.env.DB_CONNECTION=u.toString();process.env.JWT_SECRET='secreto-ficticio-pedidos-resumen-local-32-caracteres';
  delete process.env.AUTH_STRICT_TENANT;delete process.env.ENFORCE_TENANT_HOST;delete process.env.PEDIDOS_RESUMEN_API_ENABLED;process.env.NEON_QUERY_CACHE_ENABLE_IN_TESTS='1';
  db=new pg.Client({connectionString:u.toString()});await db.connect();
  await db.query(`CREATE TABLE clientes(id integer primary key,activo boolean,active_business_type text);
   CREATE TABLE usuarios(id integer primary key,tenant_id integer,activo boolean,rol text,nombre text,email text);
   CREATE TABLE pedidos(id integer primary key,tenant_id integer,business_type text,tecnico_asignado_id integer,
     numero_pedido text,fecha_creacion timestamptz,estado text,avance integer,prioridad text,tipo_trabajo text,distribuidor text,lat numeric,lng numeric,
     cliente text,firma_cliente text,foto_base64 text,secret_field text);
   INSERT INTO clientes VALUES (1,true,'electricidad'),(2,true,'agua'),(3,false,'electricidad');
   INSERT INTO usuarios VALUES (1,1,true,'admin','Admin A','a@invalid.test'),(2,1,true,'tecnico','Tec A','b@invalid.test'),
    (3,1,true,'supervisor','Supervisor A','c@invalid.test'),(4,2,true,'tecnico','Tec B','d@invalid.test'),
    (5,1,false,'tecnico','Desactivado','e@invalid.test'),(6,1,true,'visitante','Visitante','f@invalid.test'),
    (7,3,true,'admin','Cliente inactivo','g@invalid.test'),(8,NULL,true,'admin','Sin cliente','h@invalid.test');
   INSERT INTO pedidos(id,tenant_id,business_type,tecnico_asignado_id,numero_pedido,fecha_creacion,estado,avance,prioridad,tipo_trabajo,distribuidor,lat,lng,cliente,firma_cliente,foto_base64,secret_field) VALUES
    (11,1,'electricidad',2,'A11',now(),'Asignado',0,'Media','Revision','D1',-31,-60,'CLIENTE_A_PRIVADO','FIRMA_A','FOTO_A','SECRET_A'),
    (12,1,'electricidad',3,'A12',now(),'Asignado',30,'Alta','Revision','D1',-31,-60,'CLIENTE_B_PRIVADO','FIRMA_B','FOTO_B','SECRET_B'),
    (13,1,'agua',2,'A13',now(),'Asignado',0,'Media','Agua','D1',-31,-60,'OTRO_RUBRO','FIRMA','FOTO','SECRET'),
    (21,2,'agua',4,'B21',now(),'Asignado',0,'Media','Agua','D2',-32,-61,'OTRO_TENANT','FIRMA','FOTO','SECRET');`);
  apiDb=await import('../db/neon.js');sign=(await import('../middleware/auth.js')).signToken;
  app=express();app.use(express.json());app.use('/api/pedidos-resumen-seguro',(await import('../routes/pedidosResumenSeguro.js')).default);
 });
 afterAll(async()=>{
  if(apiDb?.pool){const n=apiDb.pool.totalCount;let count=0;const closed=n?new Promise(r=>apiDb.pool.on('remove',()=>{if(++count>=n)r()})):Promise.resolve();await apiDb.pool.end();await closed}
  await db?.end();if(created)await control.query(`DROP DATABASE "${name}"`);await control?.end();
  for(const [k,v] of Object.entries(saved)){if(v===undefined)delete process.env[k];else process.env[k]=v}
 });
 const token=(id,tid)=>sign({userId:id,...(tid===undefined?{}:{tenant_id:tid})});
 const get=(id,tid,suffix='')=>request(app).get('/api/pedidos-resumen-seguro/resumen'+suffix).set('Authorization','Bearer '+token(id,tid));
 it('apagado por defecto, antes de autenticación',async()=>{await request(app).get('/api/pedidos-resumen-seguro/resumen').expect(503)});
 it('aísla tenant, rubro y asignación y entrega únicamente campos mínimos',async()=>{
  process.env.PEDIDOS_RESUMEN_API_ENABLED='true';
  const admin=await get(1,1).expect(200);expect(admin.headers['cache-control']).toContain('no-store');expect(admin.body.business_type).toBe('electricidad');expect(admin.body.rows.map(x=>x.id)).toEqual([12,11]);
  const tec=await get(2,1).expect(200);expect(tec.body.rows.map(x=>x.id)).toEqual([11]);
  expect((await get(3,1).expect(200)).body.rows.map(x=>x.id)).toEqual([12]);
  expect((await get(4,2).expect(200)).body.rows.map(x=>x.id)).toEqual([21]);
  for(const text of ['CLIENTE_A_PRIVADO','FIRMA_A','FOTO_A','SECRET_A','A13','B21'])expect(JSON.stringify(admin.body)).not.toContain(text);
  expect(Object.keys(tec.body.rows[0]).sort()).toEqual(['avance','distribuidor','estado','fecha_creacion','id','lat','lng','numero_pedido','prioridad','tecnico_asignado_id','tipo_trabajo'].sort());
 });
 it('rechaza JWT obsoleto, sin tenant, inactivos, roles y entidad no habilitados',async()=>{
  await request(app).get('/api/pedidos-resumen-seguro/resumen').expect(401);await get(1,2).expect(403);await get(1,undefined).expect(401);
  await request(app).get('/api/pedidos-resumen-seguro/resumen').set('Authorization','Basic '+token(1,1)).expect(401);
  for(const claim of ['01','-1','1.0','2147483648','1 OR 1=1'])await get(claim,1).expect(401);
  await get(1,'01').expect(401);
  await get(5,1).expect(403);await get(6,1).expect(403);await get(7,3).expect(403);await get(8,1).expect(403);
  await get(2,1,'?tenant_id=2').expect(400);await get(2,1,'?sql=SELECT%201').expect(400);
 });
 it('no usa caché para autorización, ve cambios de rol y pertenencia entre peticiones',async()=>{
  await get(2,1).expect(200);await db.query("UPDATE usuarios SET rol='visitante' WHERE id=2");await get(2,1).expect(403);
  await db.query("UPDATE usuarios SET rol='tecnico',tenant_id=2 WHERE id=2");await get(2,1).expect(403);await get(2,2).expect(200);
  await db.query('UPDATE usuarios SET tenant_id=1 WHERE id=2');await db.query('UPDATE clientes SET activo=false WHERE id=1');await get(2,1).expect(403);
  await db.query('UPDATE clientes SET activo=true WHERE id=1');
 });
 it('rubro ausente o pedidos legacy sin rubro no produce un listado incompleto',async()=>{
  await db.query('UPDATE clientes SET active_business_type=NULL WHERE id=1');await get(1,1).expect(503);
  await db.query("UPDATE clientes SET active_business_type='electricidad' WHERE id=1; INSERT INTO pedidos(id,tenant_id,business_type,tecnico_asignado_id) VALUES (99,1,NULL,2)");
  await get(1,1).expect(409);await get(2,1).expect(409);await get(3,1).expect(200);
  await db.query("UPDATE pedidos SET business_type='ELECTRICIDAD' WHERE id=99");await get(1,1).expect(409);
  await db.query('DELETE FROM pedidos WHERE id=99');
 });
 it('no devuelve silenciosamente los primeros 500 pedidos',async()=>{
  await db.query("INSERT INTO pedidos(id,tenant_id,business_type,tecnico_asignado_id) SELECT i,1,'electricidad',2 FROM generate_series(1000,1498) i");
  expect((await get(2,1).expect(200)).body.rows).toHaveLength(500);
  await db.query("INSERT INTO pedidos(id,tenant_id,business_type,tecnico_asignado_id) VALUES(1499,1,'electricidad',2)");
  const r=await get(2,1).expect(503);expect(r.body.rows).toBeUndefined();await db.query('DELETE FROM pedidos WHERE id BETWEEN 1000 AND 1499');
 });
 it('soporta cliente_id sin caer al tenant por defecto; falla cerrado si falta esquema',async()=>{
  await db.query('ALTER TABLE usuarios RENAME COLUMN tenant_id TO cliente_id');
  try{
   expect((await get(2,1).expect(200)).body.rows.map(x=>x.id)).toEqual([11]);await get(8,1).expect(403);
   await db.query('ALTER TABLE pedidos RENAME COLUMN business_type TO missing_bt');
   try{await get(2,1).expect(503)}finally{await db.query('ALTER TABLE pedidos RENAME COLUMN missing_bt TO business_type')}
  }finally{await db.query('ALTER TABLE usuarios RENAME COLUMN cliente_id TO tenant_id')}
 });
 it('una reasignación cambia el alcance del siguiente snapshot',async()=>{
  expect((await get(2,1).expect(200)).body.rows.map(x=>x.id)).toEqual([11]);
  await db.query('UPDATE pedidos SET tecnico_asignado_id=3 WHERE id=11');
  try{
   expect((await get(2,1).expect(200)).body.rows).toEqual([]);
   expect((await get(3,1).expect(200)).body.rows.map(x=>x.id)).toEqual([12,11]);
  }finally{await db.query('UPDATE pedidos SET tecnico_asignado_id=2 WHERE id=11')}
 });
 it('limita el tamaño agregado incluso con campos individualmente válidos',async()=>{
  await db.query(`INSERT INTO pedidos(id,tenant_id,business_type,tecnico_asignado_id,numero_pedido,estado,prioridad,tipo_trabajo,distribuidor)
    SELECT i,1,'electricidad',2,repeat('a',1000),repeat('b',1000),repeat('c',1000),repeat('d',1000),repeat('e',1000) FROM generate_series(1000,1498) i`);
  try{const r=await get(2,1).expect(503);expect(r.body.rows).toBeUndefined()}finally{await db.query('DELETE FROM pedidos WHERE id BETWEEN 1000 AND 1498')}
 });
 it('paginación live por clave, limitada y sin exponer otros ámbitos',async()=>{
  const page=(user,tenant,body={})=>request(app).post('/api/pedidos-resumen-seguro/pagina').set('Authorization','Bearer '+token(user,tenant)).send(body);
  await db.query("INSERT INTO pedidos(id,tenant_id,business_type,tecnico_asignado_id,numero_pedido,cliente) SELECT i,1,'electricidad',2,'pag-'||i,'SECRETO' FROM generate_series(1000,1200) i");
  try{
   const first=await page(2,1).expect(200);expect(first.headers['cache-control']).toContain('no-store');expect(first.body.snapshot_consistente).toBe(false);
   expect(first.body.rows).toHaveLength(100);expect(first.body.rows[0].id).toBe(1200);expect(first.body.rows.at(-1).id).toBe(1101);
   expect(JSON.stringify(first.body)).not.toContain('SECRETO');const cursor=first.body.next_cursor;expect(typeof cursor).toBe('string');
   const second=await page(2,1,{cursor}).expect(200);expect(second.body.rows).toHaveLength(100);expect(second.body.rows[0].id).toBe(1100);
   const third=await page(2,1,{cursor:second.body.next_cursor}).expect(200);expect(third.body.rows.map(x=>x.id)).toEqual([1000,11]);expect(third.body.next_cursor).toBeNull();
   const all=[...first.body.rows,...second.body.rows,...third.body.rows].map(x=>x.id);expect(new Set(all).size).toBe(202);
   await page(1,1,{cursor}).expect(400);await page(4,2,{cursor}).expect(400);
   const parts=cursor.split('.');parts[2]=(parts[2][0]==='A'?'B':'A')+parts[2].slice(1);await page(2,1,{cursor:parts.join('.')}).expect(400);
   await page(2,1,{cursor:'x'.repeat(2049)}).expect(400);await page(2,1,{sql:'SELECT *'}).expect(400);
   await request(app).post('/api/pedidos-resumen-seguro/pagina?tenant_id=2').set('Authorization','Bearer '+token(2,1)).send({}).expect(400);
   const key=createHmac('sha256',process.env.JWT_SECRET).update('gestornova/pedidos-resumen/cursor/v1').digest();
   const expired=jwt.sign({kind:'pedidos-resumen-pagina-v1',usuario:2,tenant:1,rol:'tecnico',bt:'electricidad',before:1101,iat:1,exp:2},key,{algorithm:'HS256'});
   await page(2,1,{cursor:expired}).expect(400);
   // Un cursor firmado con clave derivada jamás autentica como JWT de sesión.
   const forgedSession=jwt.sign({userId:2,tenant_id:1},key,{algorithm:'HS256'});
   await request(app).get('/api/pedidos-resumen-seguro/resumen').set('Authorization','Bearer '+forgedSession).expect(401);
   await db.query("UPDATE usuarios SET rol='supervisor' WHERE id=2");await page(2,1,{cursor}).expect(403);
   await db.query("UPDATE usuarios SET rol='tecnico' WHERE id=2; UPDATE clientes SET active_business_type='agua' WHERE id=1");await page(2,1,{cursor}).expect(403);
   await db.query("UPDATE clientes SET active_business_type='electricidad' WHERE id=1");
   await db.query("UPDATE pedidos SET tecnico_asignado_id=3 WHERE id=1000");
   const live=await page(2,1,{cursor:second.body.next_cursor}).expect(200);
   expect(live.body.snapshot_consistente).toBe(false);expect(live.body.rows.map(x=>x.id)).toEqual([11]);
  }finally{
   await db.query("UPDATE usuarios SET rol='tecnico' WHERE id=2; UPDATE clientes SET active_business_type='electricidad' WHERE id=1; DELETE FROM pedidos WHERE id BETWEEN 1000 AND 1200");
  }
 });
 it('cada página verifica restricciones y esquema aunque posea cursor válido',async()=>{
  const page=(user,tenant,body={})=>request(app).post('/api/pedidos-resumen-seguro/pagina').set('Authorization','Bearer '+token(user,tenant)).send(body);
  await db.query("INSERT INTO pedidos(id,tenant_id,business_type,tecnico_asignado_id) SELECT i,1,'electricidad',2 FROM generate_series(1000,1100) i");
  try{
   const cursor=(await page(2,1).expect(200)).body.next_cursor;
   await db.query('UPDATE usuarios SET activo=false WHERE id=2');await page(2,1,{cursor}).expect(403);
   await db.query('UPDATE usuarios SET activo=true WHERE id=2; UPDATE clientes SET activo=false WHERE id=1');await page(2,1,{cursor}).expect(403);
   await db.query("UPDATE clientes SET activo=true WHERE id=1; INSERT INTO pedidos(id,tenant_id,business_type,tecnico_asignado_id) VALUES (99,1,NULL,2)");await page(2,1,{cursor}).expect(409);
   await db.query('DELETE FROM pedidos WHERE id=99; ALTER TABLE pedidos RENAME COLUMN business_type TO missing_bt');
   try{const result=await page(2,1,{cursor}).expect(503);expect(result.body.rows).toBeUndefined()}finally{await db.query('ALTER TABLE pedidos RENAME COLUMN missing_bt TO business_type')}
  }finally{await db.query('UPDATE usuarios SET activo=true WHERE id=2; UPDATE clientes SET activo=true WHERE id=1; DELETE FROM pedidos WHERE id BETWEEN 1000 AND 1100')}
 });
 it('respuesta demasiado grande falla cerrada sin incluir datos',async()=>{
  await db.query("UPDATE pedidos SET numero_pedido=repeat('x',2100000) WHERE id=11");
  try{const r=await get(2,1).expect(503);expect(r.body.rows).toBeUndefined()}finally{await db.query("UPDATE pedidos SET numero_pedido='A11' WHERE id=11")}
 });
});
