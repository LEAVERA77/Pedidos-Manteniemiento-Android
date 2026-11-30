/** HTTP y PostgreSQL real solo en base local aleatoria descartable. */
import {afterAll,beforeAll,describe,expect,it,vi} from 'vitest';
import {randomBytes,randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import express from 'express';import request from 'supertest';import pg from 'pg';
const dsn=process.env.CAMPO_OFFLINE_TEST_DATABASE_URL||'';
if(dsn){const u=new URL(dsn);if(!['postgres:','postgresql:'].includes(u.protocol)||u.hostname!=='127.0.0.1'||u.port!=='55442'||u.pathname!=='/campo_offline_test'||u.search||u.hash)throw Error('Solo PostgreSQL local descartable');}
describe.skipIf(!dsn)('asignación transaccional experimental',()=>{
 const name='gn_assignsafe_'+randomBytes(12).toString('hex');let control,db,apiDb,app,sign,created=false;const versions={};const saved={};
 beforeAll(async()=>{
  for(const k of ['DB_CONNECTION','JWT_SECRET','ASIGNACION_PEDIDO_SEGURA_ENABLED','ENFORCE_TENANT_HOST'])saved[k]=process.env[k];
  control=new pg.Client({connectionString:dsn});await control.connect();await control.query(`CREATE DATABASE "${name}" TEMPLATE template0`);created=true;
  const u=new URL(dsn);u.pathname='/'+name;process.env.DB_CONNECTION=u.toString();process.env.JWT_SECRET='secreto-ficticio-asignacion-local-mayor-de-32';delete process.env.ASIGNACION_PEDIDO_SEGURA_ENABLED;delete process.env.ENFORCE_TENANT_HOST;
  db=new pg.Client({connectionString:u.toString()});await db.connect();
  await db.query(`CREATE TABLE clientes(id integer primary key,activo boolean NOT NULL,active_business_type varchar,nombre varchar NOT NULL,tipo varchar NOT NULL);
   CREATE TABLE usuarios(id integer primary key,tenant_id integer NOT NULL,rol text NOT NULL,activo boolean,business_type varchar);
   CREATE TABLE pedidos(id integer primary key,tenant_id integer NOT NULL,business_type varchar,tecnico_asignado_id integer,estado text NOT NULL,fecha_asignacion timestamptz,asignado_por_id integer,usuario_id integer,numero_pedido text NOT NULL DEFAULT 'ficticio',descripcion text NOT NULL,usuario_inicio_id integer,fecha_inicio timestamptz);
   CREATE TABLE notificaciones_movil(id serial primary key,usuario_id integer NOT NULL CHECK(usuario_id<>9),pedido_id integer,titulo text NOT NULL,cuerpo text NOT NULL,leida boolean NOT NULL);
   INSERT INTO clientes VALUES(1,true,'electricidad','Empresa A','electricidad'),(2,true,'agua','Empresa B','agua'),(3,false,'electricidad','Empresa C','electricidad');
   INSERT INTO usuarios(id,tenant_id,rol,activo) VALUES(1,1,'admin',true),(2,1,'tecnico',true),(3,1,'supervisor',true),(4,2,'tecnico',true),(5,1,'admin',false),(6,3,'admin',true),(9,1,'tecnico',true);
   INSERT INTO pedidos(id,tenant_id,business_type,tecnico_asignado_id,estado,fecha_asignacion,descripcion) VALUES(10,1,'electricidad',NULL,'Pendiente',NULL,'Prueba ficticia'),(11,1,'electricidad',2,'Asignado','2025-01-01T12:00:00.123456Z','Prueba ficticia'),
    (12,2,'agua',4,'Asignado','2025-01-01T12:00:00Z','Prueba ficticia'),(13,1,'agua',NULL,'Pendiente',NULL,'Prueba ficticia'),(14,1,'electricidad',NULL,'Pendiente',NULL,'Prueba ficticia'),
    (15,1,'electricidad',NULL,'Pendiente',NULL,'Prueba ficticia'),(16,1,'electricidad',NULL,'Pendiente',NULL,'Prueba ficticia'),(17,1,'electricidad',NULL,'Pendiente',NULL,'Prueba ficticia'),(18,1,'electricidad',NULL,'Pendiente',NULL,'Prueba ficticia'),(19,1,'electricidad',NULL,'Pendiente',NULL,'Prueba ficticia'),(20,1,'electricidad',NULL,'Pendiente',NULL,'Prueba ficticia'),
    (21,1,'electricidad',2,'EnProgreso','2025-01-01T12:00:00Z','Prueba ficticia'),
    (22,1,'electricidad',2,'En ejecución','2025-01-01T12:00:00Z','Prueba ficticia');
   UPDATE pedidos SET usuario_inicio_id=2,fecha_inicio='2025-01-02T12:00:00.123456Z' WHERE id IN (21,22);`);
  const ddl=readFileSync(new URL('../db/migrations/pedido_asignacion_operaciones_seguras.sql',import.meta.url),'utf8');await db.query(ddl);await db.query(ddl);
  await db.query(readFileSync(new URL('../db/migrations/pedido_version_control_segura.sql',import.meta.url),'utf8'));
  for(const row of (await db.query('SELECT id,version_control_segura::text AS version FROM pedidos')).rows)versions[row.id]=row.version;
  apiDb=await import('../db/neon.js');sign=(await import('../middleware/auth.js')).signToken;
  app=express();app.use(express.json());app.use('/api/pedidos-asignacion-segura',(await import('../routes/pedidosAsignacionSegura.js')).default);
 });
 afterAll(async()=>{
  if(apiDb?.pool){const n=apiDb.pool.totalCount;let count=0;const done=n?new Promise(r=>apiDb.pool.on('remove',()=>{if(++count>=n)r()})):Promise.resolve();await apiDb.pool.end();await done}
  await db?.end();if(created)await control.query(`DROP DATABASE "${name}"`);await control?.end();
  for(const [k,v] of Object.entries(saved)){if(v===undefined)delete process.env[k];else process.env[k]=v}
 });
 const body=(changes={})=>({operacion_id:randomUUID(),business_type:'electricidad',tecnico_id:2,esperado_tecnico_id:null,esperado_estado:'Pendiente',esperado_version:'auto',...changes});
 const send=(pid,b,uid=1,tid=1)=>request(app).post(`/api/pedidos-asignacion-segura/${pid}`).set('Authorization','Bearer '+sign({userId:uid,tenant_id:tid})).send(b.esperado_version==='auto'?{...b,esperado_version:versions[pid]||randomUUID()}:b);
 const getVersion=(pid,uid=1,tid=1)=>request(app).get(`/api/pedidos-asignacion-segura/${pid}/version`).set('Authorization','Bearer '+sign({userId:uid,tenant_id:tid}));
 it('cerrada por defecto y no requiere sesión si está apagada',async()=>{await request(app).post('/api/pedidos-asignacion-segura/10').send({}).expect(503)});
 it('asignación concurrente de misma operación se confirma una vez y reintento es idempotente',async()=>{
  process.env.ASIGNACION_PEDIDO_SEGURA_ENABLED='true';const b=body();const [a,c]=await Promise.all([send(10,b),send(10,b)]);
  expect([a.status,c.status]).toEqual([200,200]);expect([a.body.repetida,c.body.repetida].sort()).toEqual([false,true]);
  expect(a.body).toMatchObject({ok:true,pedido_id:10,operacion_id:b.operacion_id,notificaciones:1});
  expect((await db.query('SELECT tecnico_asignado_id,estado,usuario_inicio_id,fecha_inicio FROM pedidos WHERE id=10')).rows[0]).toEqual({tecnico_asignado_id:2,estado:'Asignado',usuario_inicio_id:null,fecha_inicio:null});
  expect((await db.query('SELECT usuario_id,pedido_id FROM notificaciones_movil WHERE pedido_id=10')).rows).toEqual([{usuario_id:2,pedido_id:10}]);
  expect((await send(10,b).expect(200)).body.repetida).toBe(true);
  await send(10,{...b,tecnico_id:3}).expect(409);await send(11,b).expect(409);
 });
 it('re-asignación y desasignación notifican en misma transacción sin WhatsApp',async()=>{
  const a=body({tecnico_id:3,esperado_tecnico_id:2,esperado_estado:'Asignado'});
  expect((await send(11,a).expect(200)).body.notificaciones).toBe(2);
  const row=await db.query(`SELECT tecnico_asignado_id,estado,version_control_segura::text AS version FROM pedidos WHERE id=11`);
  expect(row.rows[0]).toMatchObject({tecnico_asignado_id:3,estado:'Asignado'});expect(row.rows[0].version).not.toBe(versions[11]);
  const d=body({tecnico_id:null,esperado_tecnico_id:3,esperado_estado:'Asignado',esperado_version:row.rows[0].version});
  expect((await send(11,d).expect(200)).body.notificaciones).toBe(1);
  expect((await db.query('SELECT tecnico_asignado_id,estado,fecha_asignacion FROM pedidos WHERE id=11')).rows[0]).toEqual({tecnico_asignado_id:null,estado:'Pendiente',fecha_asignacion:null});
  expect((await db.query('SELECT usuario_id FROM notificaciones_movil WHERE pedido_id=11 ORDER BY id')).rows.map(x=>x.usuario_id)).toEqual([2,3,3]);
 });
 it('errores de notificación revierten pedido y clave; reintento puede confirmar una vez',async()=>{
  const b=body({tecnico_id:9});await send(14,b).expect(503);
  expect((await db.query('SELECT tecnico_asignado_id,estado FROM pedidos WHERE id=14')).rows[0]).toEqual({tecnico_asignado_id:null,estado:'Pendiente'});
  expect((await db.query('SELECT count(*)::int n FROM pedido_asignacion_operaciones_seguras WHERE operacion_id=$1',[b.operacion_id])).rows[0].n).toBe(0);
  await db.query('ALTER TABLE notificaciones_movil DROP CONSTRAINT notificaciones_movil_usuario_id_check');
  try{await send(14,b).expect(200);expect((await send(14,b).expect(200)).body.repetida).toBe(true)}finally{await db.query('DELETE FROM notificaciones_movil WHERE usuario_id=9; ALTER TABLE notificaciones_movil ADD CHECK(usuario_id<>9)')}
 });
 it('dos operaciones distintas con versión inicial compiten: solo una modifica',async()=>{
  const [a,b]=await Promise.all([send(15,body({tecnico_id:2})),send(15,body({tecnico_id:3}))]);expect([a.status,b.status].sort()).toEqual([200,409]);
  expect((await db.query('SELECT count(*)::int n FROM notificaciones_movil WHERE pedido_id=15')).rows[0].n).toBe(1);
 });
 it('rechaza sesión, rol, tenant, rubro y técnicos ajenos o inactivos',async()=>{
  await request(app).post('/api/pedidos-asignacion-segura/16').send(body()).expect(401);
  await send(16,body(),2,1).expect(403);await send(16,body(),3,1).expect(403);await send(16,body(),5,1).expect(403);await send(16,body(),6,3).expect(403);await send(16,body(),1,2).expect(403);
  await send(12,body()).expect(404);await send(13,body()).expect(404);await send(16,body({business_type:'agua'})).expect(409);
  await send(16,body({tecnico_id:4})).expect(409);
  await db.query('UPDATE usuarios SET activo=false WHERE id=2');try{await send(16,body()).expect(409)}finally{await db.query('UPDATE usuarios SET activo=true WHERE id=2')}
  expect((await db.query('SELECT tecnico_asignado_id FROM pedidos WHERE id=16')).rows[0].tecnico_asignado_id).toBeNull();
 });
 it('rechaza versión antigua, valores ambiguos y campos extra',async()=>{
  await send(16,body({esperado_estado:'Asignado'})).expect(409);
  await send(16,body({esperado_version:randomUUID()})).expect(409);
  await send(16,body({esperado_version:'fecha-invalida'})).expect(400);
  await send(16,body({tecnico_id:'2'})).expect(400);await send(16,body({sql:'UPDATE pedidos'})).expect(400);
  await send('01',body()).expect(400);await send(16,body({operacion_id:randomUUID().toUpperCase()})).expect(400);
 });
 it('lectura puntual valida identidad, aislamiento y versión',async()=>{
  const result=await getVersion(17).expect(200);
  expect(result.body).toMatchObject({ok:true,pedido_id:17,business_type:'electricidad',estado:'Pendiente',tecnico_id:null,version:versions[17]});
  await getVersion(12).expect(404);await getVersion(13).expect(404);await getVersion(17,2).expect(403);
  await request(app).get('/api/pedidos-asignacion-segura/17/version').expect(401);
 });
 it('la versión cambia con escritura legacy, ABA, inserción y reinserción',async()=>{
  const before=versions[17];await db.query("UPDATE pedidos SET estado='Asignado',tecnico_asignado_id=2 WHERE id=17");
  await db.query("UPDATE pedidos SET estado='Pendiente',tecnico_asignado_id=NULL WHERE id=17");
  const after=(await getVersion(17).expect(200)).body.version;expect(after).not.toBe(before);
  await send(17,body({esperado_version:before})).expect(409);
  await send(17,body({esperado_version:after})).expect(200);
  const v=(await db.query('SELECT version_control_segura::text AS v FROM pedidos WHERE id=18')).rows[0].v;
  await db.query("DELETE FROM pedidos WHERE id=18; INSERT INTO pedidos(id,tenant_id,business_type,tecnico_asignado_id,estado,fecha_asignacion,version_control_segura,descripcion) VALUES(18,1,'electricidad',NULL,'Pendiente',NULL,'00000000-0000-4000-8000-000000000000','Prueba ficticia')");
  const v2=(await getVersion(18).expect(200)).body.version;expect(v2).not.toBe(v);expect(v2).not.toBe('00000000-0000-4000-8000-000000000000');
  await send(18,body({esperado_version:v})).expect(409);
 });
 it('trigger real que modifica estado revierte asignación, efectos y diario',async()=>{
  await db.query(`CREATE FUNCTION public.auto_iniciar_pedido() RETURNS trigger LANGUAGE plpgsql AS $$
   BEGIN IF NEW.tecnico_asignado_id IS NOT NULL AND OLD.tecnico_asignado_id IS NULL THEN
    NEW.estado = 'EnProgreso'; NEW.usuario_inicio_id = NEW.tecnico_asignado_id; NEW.fecha_inicio = NOW();
   END IF; RETURN NEW; END; $$;
   CREATE TRIGGER trigger_auto_iniciar_pedido BEFORE UPDATE ON public.pedidos FOR EACH ROW EXECUTE FUNCTION public.auto_iniciar_pedido()`);
  const b=body();
  try {
   const result=await send(19,b).expect(409);expect(result.body.error).toMatch(/estado diferente/);
   const current=(await db.query('SELECT estado,tecnico_asignado_id,usuario_inicio_id,fecha_inicio,version_control_segura::text AS version FROM pedidos WHERE id=19')).rows[0];
   expect(current).toEqual({estado:'Pendiente',tecnico_asignado_id:null,usuario_inicio_id:null,fecha_inicio:null,version:versions[19]});
   expect((await db.query('SELECT count(*)::int AS n FROM notificaciones_movil WHERE pedido_id=19')).rows[0].n).toBe(0);
   expect((await db.query('SELECT count(*)::int AS n FROM pedido_asignacion_operaciones_seguras WHERE operacion_id=$1',[b.operacion_id])).rows[0].n).toBe(0);
   const re=body({tecnico_id:3,esperado_tecnico_id:2,esperado_estado:'EnProgreso'});
   expect((await send(21,re).expect(200)).body.notificaciones).toBe(2);
   expect((await send(21,re).expect(200)).body.repetida).toBe(true);
   const prior=(await db.query(`SELECT estado,tecnico_asignado_id,usuario_inicio_id,to_char(fecha_inicio AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS inicio FROM pedidos WHERE id=21`)).rows[0];
   expect(prior).toEqual({estado:'EnProgreso',tecnico_asignado_id:3,usuario_inicio_id:2,inicio:'2025-01-02T12:00:00.123456Z'});
  } finally { await db.query('DROP TRIGGER trigger_auto_iniciar_pedido ON public.pedidos; DROP FUNCTION public.auto_iniciar_pedido()'); }
 });
 it('en ejecución bloquea desasignar y permite reasignar preservando fecha y actor del inicio',async()=>{
  const d=body({tecnico_id:null,esperado_tecnico_id:2,esperado_estado:'En ejecución'});
  await send(22,d).expect(409);
  expect((await db.query('SELECT count(*)::int AS n FROM pedido_asignacion_operaciones_seguras WHERE operacion_id=$1',[d.operacion_id])).rows[0].n).toBe(0);
  const a=body({tecnico_id:3,esperado_tecnico_id:2,esperado_estado:'En ejecución'});
  expect((await send(22,a).expect(200)).body.notificaciones).toBe(2);
  const current=(await db.query(`SELECT estado,tecnico_asignado_id,usuario_inicio_id,to_char(fecha_inicio AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS inicio FROM pedidos WHERE id=22`)).rows[0];
  expect(current).toEqual({estado:'En ejecución',tecnico_asignado_id:3,usuario_inicio_id:2,inicio:'2025-01-02T12:00:00.123456Z'});
 });
 it('rechaza también un trigger que marca inicio sin cambiar el estado',async()=>{
  await db.query(`CREATE FUNCTION public.ensayo_inicio_oculto() RETURNS trigger LANGUAGE plpgsql AS $$
   BEGIN NEW.usuario_inicio_id=NEW.tecnico_asignado_id; NEW.fecha_inicio=NOW(); RETURN NEW; END; $$;
   CREATE TRIGGER ensayo_inicio_oculto BEFORE UPDATE ON public.pedidos FOR EACH ROW EXECUTE FUNCTION public.ensayo_inicio_oculto()`);
  const b=body();
  try {
   await send(20,b).expect(409);
   expect((await db.query('SELECT tecnico_asignado_id,estado,usuario_inicio_id,fecha_inicio FROM pedidos WHERE id=20')).rows[0]).toEqual({tecnico_asignado_id:null,estado:'Pendiente',usuario_inicio_id:null,fecha_inicio:null});
   expect((await db.query('SELECT count(*)::int AS n FROM pedido_asignacion_operaciones_seguras WHERE operacion_id=$1',[b.operacion_id])).rows[0].n).toBe(0);
   expect((await db.query('SELECT count(*)::int AS n FROM notificaciones_movil WHERE pedido_id=20')).rows[0].n).toBe(0);
  } finally { await db.query('DROP TRIGGER ensayo_inicio_oculto ON public.pedidos; DROP FUNCTION public.ensayo_inicio_oculto()'); }
 });
 it('sin trigger de versión habilitado falla cerrado',async()=>{
  await db.query('ALTER TABLE pedidos DISABLE TRIGGER pedidos_version_control_segura_trg');
  try{await send(16,body()).expect(503);await getVersion(16).expect(503)}finally{await db.query('ALTER TABLE pedidos ENABLE ALWAYS TRIGGER pedidos_version_control_segura_trg')}
 });
 it('bloquea cambios del actor durante la transacción autorizada',async()=>{
  const u=new URL(dsn);u.pathname='/'+name;const blocker=new pg.Client({connectionString:u.toString()}),changer=new pg.Client({connectionString:u.toString()});
  let pending,changing;await blocker.connect();await changer.connect();
  try{
   await blocker.query('BEGIN');await blocker.query('SELECT id FROM pedidos WHERE id=16 FOR UPDATE');
   pending=send(16,body()).then(x=>x);
   await vi.waitFor(async()=>{const r=await db.query(`SELECT 1 FROM pg_stat_activity WHERE datname=current_database()
    AND query LIKE '%FROM public.pedidos WHERE id=$1%' AND cardinality(pg_blocking_pids(pid))>0`);expect(r.rows.length).toBeGreaterThan(0)}, {timeout:4000});
   changing=changer.query("UPDATE usuarios SET activo=false WHERE id=1");
   await vi.waitFor(async()=>{const r=await db.query("SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND query LIKE 'UPDATE usuarios SET activo=false WHERE id=1%' AND cardinality(pg_blocking_pids(pid))>0");expect(r.rows.length).toBeGreaterThan(0)}, {timeout:4000});
   await blocker.query('COMMIT');expect((await pending).status).toBe(200);await changing;
   await send(16,body()).expect(403);
  }finally{
   try{await blocker.query('ROLLBACK')}catch(_){};await Promise.allSettled([pending,changing].filter(Boolean));
   await changer.query('UPDATE usuarios SET activo=true WHERE id=1');await changer.end();await blocker.end();
  }
 });
 it('esquema ausente falla cerrado y no guarda operación',async()=>{
  const b=body();await db.query('ALTER TABLE pedidos RENAME COLUMN business_type TO missing_bt');
  try{await send(16,b).expect(503);expect((await db.query('SELECT count(*)::int n FROM pedido_asignacion_operaciones_seguras WHERE operacion_id=$1',[b.operacion_id])).rows[0].n).toBe(0)}
  finally{await db.query('ALTER TABLE pedidos RENAME COLUMN missing_bt TO business_type')}
 });
});
