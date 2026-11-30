import { afterAll,beforeAll,beforeEach,describe,expect,it,vi } from 'vitest';
import express from 'express';
import jwt from 'jsonwebtoken';
import {resolveJwtSecret} from '../utils/jwtSecret.js';
import request from 'supertest';
const auth=vi.hoisted(()=>({uid:7,tenant:1,role:'tecnico',business:'electricidad',enabled:true}));
vi.mock('../middleware/auth.js',()=>({authMiddleware:(req,_res,next)=>{req.user={id:auth.uid,rol:auth.role};req.tenantId=auth.tenant;next()},authWithTenantHost:(req,_res,next)=>{req.user={id:auth.uid,rol:auth.role};req.tenantId=auth.tenant;req.activeBusinessType=auth.business;req.businessTypeFilterEnabled=auth.enabled;next()},adminOnly:(_req,_res,next)=>next()}));
import pg from 'pg';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { aplicarDiarioCampo,validarDiarioCampo } from '../services/trabajoCampoOffline.js';
const dsn=process.env.CAMPO_OFFLINE_TEST_DATABASE_URL||'';
if(dsn){const u=new URL(dsn);if(!['postgres:','postgresql:'].includes(u.protocol)||u.hostname!=='127.0.0.1'||u.port!=='55442'||u.pathname!=='/campo_offline_test'||u.search||u.hash)throw Error('Solo 127.0.0.1:55442/campo_offline_test sin parámetros');}
const ctx={usuarioId:7,tenantId:1,businessType:'electricidad'};
const payload=()=>{const t=Date.now()-10000,fecha=new Date(t).toISOString();return {
 tipo:'TRABAJO_CAMPO',congelado:true,usuario_id:7,tenant_id:1,pedido_id:10,business_type:'electricidad',operacion_id:randomUUID(),
 base:{estado:'Asignado',avance:0,tecnico_asignado_id:7,fecha_asignacion:'2026-01-01T00:00:00.000Z',fecha_avance:null,lat:-31.3,lng:-60.1,campos_cierre:{trabajo_realizado:null,tecnico_cierre:null,foto_cierre:null,firma_cliente:null,checklist_seguridad:null,telefono_contacto:''}},
 eventos:[{tipo:'inicio',fecha,gps:{lat:-31.3,lng:-60.1,accuracy:12,timestamp:t-1000,fuente:'gps'},fotos:['data:image/jpeg;base64,YWJj']},
 {tipo:'avance',fecha,avance:40},{tipo:'material',fecha,descripcion:'Cable',cantidad:2,unidad:'m'},
 {tipo:'cierre',fecha,campos:{trabajo_realizado:'Reparado',tecnico_cierre:'Equipo',foto_cierre:null,firma_cliente:null,checklist_seguridad:'{}',telefono_contacto:null}}]};};
describe.skipIf(!dsn)('sincronización de campo en PostgreSQL descartable',()=>{
 let pool, client, apiDb, app, owned=false;
 const apply=async (p,c=ctx)=>{const v=validarDiarioCampo(p,c);const db=await pool.connect();try{await db.query('BEGIN');const out=await aplicarDiarioCampo(db,p,c,v);await db.query('COMMIT');return out}catch(e){await db.query('ROLLBACK');throw e}finally{db.release()}};
 beforeAll(async()=>{
  pool=new pg.Pool({connectionString:dsn});client=await pool.connect();
  const c=await client.query("SELECT count(*)::int n FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public'");
  if(c.rows[0].n!==0)throw Error('La base descartable no está vacía');
  await client.query(`CREATE TABLE clientes (id integer primary key, activo boolean, tipo text, active_business_type text); CREATE TABLE usuarios (id integer primary key, tenant_id integer, activo boolean, rol text);`);
  await client.query(`CREATE TABLE pedidos (id integer primary key,tenant_id int,business_type text,tipo_trabajo text,estado text,avance int,tecnico_asignado_id int,
    fecha_asignacion timestamptz,fecha_avance timestamptz,lat double precision,lng double precision,cliente text,
    usuario_inicio_id int,fecha_inicio timestamptz,usuario_avance_id int,usuario_cierre_id int,foto_base64 text,trabajo_realizado text,tecnico_cierre text,
    fecha_cierre timestamptz,foto_cierre text,firma_cliente text,checklist_seguridad text,telefono_contacto text)`);
  await client.query('CREATE TABLE tenant_geocerca_settings (tenant_id integer primary key,habilitada boolean,radio_metros integer)');
  await client.query("CREATE TABLE pedido_materiales (id serial primary key,pedido_id int REFERENCES pedidos(id),descripcion text NOT NULL CHECK (descripcion <> 'fallar'),cantidad numeric,unidad text)");
  await client.query(readFileSync(new URL('../db/migrations/trabajo_campo_offline_operaciones.sql',import.meta.url),'utf8'));
  await client.query(readFileSync(new URL('../db/migrations/pedido_inicio_offline_horas_seguras.sql',import.meta.url),'utf8'));
  await client.query(readFileSync(new URL('../db/migrations/pedido_inicio_offline_horas_seguras.sql',import.meta.url),'utf8'));
  owned=true;
  process.env.DB_CONNECTION=dsn;
  apiDb=await import('../db/neon.js');
  const router=(await import('../routes/pedidos.js')).default;
  app=express();app.use(express.json({limit:'25mb'}));app.use('/pedidos',router);
 });
 beforeEach(async()=>{Object.assign(auth,{uid:7,tenant:1,role:'tecnico',business:'electricidad',enabled:true});await client.query('TRUNCATE trabajo_campo_offline_operaciones,pedido_materiales,pedidos,tenant_geocerca_settings,usuarios,clientes RESTART IDENTITY');
  await client.query("INSERT INTO clientes VALUES(1,true,'cooperativa_electrica','electricidad'),(2,true,'cooperativa_agua','agua'); INSERT INTO usuarios VALUES(7,1,true,'tecnico')");
  await client.query("INSERT INTO pedidos(id,tenant_id,business_type,estado,avance,tecnico_asignado_id,fecha_asignacion,lat,lng) VALUES(10,1,'electricidad','Asignado',0,7,'2026-01-01',-31.3,-60.1)");
  await client.query('INSERT INTO tenant_geocerca_settings VALUES(1,true,100)');});
 afterAll(async()=>{if(apiDb?.pool)await apiDb.pool.end();if(owned)await client.query('DROP TABLE trabajo_campo_offline_operaciones,pedido_materiales,tenant_geocerca_settings,pedidos,usuarios,clientes');if(client)client.release();if(pool)await pool.end()});
 it('cliente v2 a HTTP y PostgreSQL: respuesta perdida y reintento idempotente sin borrar legacy',async()=>{
  const prior=process.env.CAMPO_GPS100_V2_ENABLED;process.env.CAMPO_GPS100_V2_ENABLED='true';
  try {
   const v2=await import('../../app/src/main/assets/modules/offline-trabajo-campo-v2.js');
   const old=await import('../../app/src/main/assets/modules/offline-trabajo-campo-cola.js');
   const map=new Map(),storage={getItem:k=>map.has(k)?map.get(k):null,setItem:(k,v)=>map.set(k,v)};
   const legacy=JSON.stringify([{tenant_id:1,usuario_id:7,business_type:'electricidad',pedido_id:999,operacion_id:randomUUID(),congelado:true,eventos:[{tipo:'cierre'}]}]);
   storage.setItem(old.COLA_CAMPO_KEY,legacy);
   const c={usuario_id:7,tenant_id:1,business_type:'electricidad'},now=Date.now(),fecha=new Date(now).toISOString();
   const p={id:10,tai:7,es:'Asignado',av:0,la:-31.3,ln:-60.1,fasi:'2026-01-01T00:00:00.000Z',fa:null,fotos:[]};
   const gps={lat:-31.3,lng:-60.1,accuracy:50,timestamp:now-1000,fuente:'gps'};
   const opts={storage,nuevoId:randomUUID,ahora:now};
   const started=v2.agregarTrabajoCampoV2(c,p,{tipo:'inicio',fecha,gps},opts);
   v2.agregarTrabajoCampoV2(c,started,{tipo:'cierre',fecha,gps:{...gps,lat:gps.lat+.0003},campos:{trabajo_realizado:'Reparado',tecnico_cierre:'Equipo',foto_cierre:null,firma_cliente:null,checklist_seguridad:'{}'}},opts);
   const token=jwt.sign({userId:7,tenant_id:1},resolveJwtSecret());let n=0;const bodies=[];
   const sync={storage,token,apiUrl:x=>x,fetchFn:async(url,op)=>{
    bodies.push(op.body);const resp=await request(app).post(url.replace('/api','')).set('Authorization','Bearer '+token).send(JSON.parse(op.body));
    if(++n===1){expect(resp.status).toBe(201);throw Error('respuesta perdida');}
    expect(resp.status).toBe(200);return new Response(JSON.stringify(resp.body),{status:resp.status});
   }};
   expect((await v2.sincronizarTrabajosCampoV2(c,sync)).errores).toHaveLength(1);
   expect(v2.leerColaCampoV2(storage)[0].congelado).toBe(true);
   expect((await v2.sincronizarTrabajosCampoV2(c,sync)).confirmados).toBe(1);
   expect(bodies[0]).toBe(bodies[1]);expect(v2.leerColaCampoV2(storage)).toEqual([]);
   expect(storage.getItem(old.COLA_CAMPO_KEY)).toBe(legacy);
   expect((await client.query('SELECT estado FROM pedidos WHERE id=10')).rows[0].estado).toBe('Cerrado');
   expect((await client.query('SELECT count(*)::int n FROM trabajo_campo_offline_operaciones')).rows[0].n).toBe(1);
  } finally {if(prior===undefined)delete process.env.CAMPO_GPS100_V2_ENABLED;else process.env.CAMPO_GPS100_V2_ENABLED=prior}
 });
 if(process.env.CAMPO_IDB_BROWSER_PLAYWRIGHT_MODULE) it('Chromium IndexedDB v2 → HTTP → PostgreSQL: respuesta perdida y reintento real',async()=>{
  const prior=process.env.CAMPO_GPS100_V2_ENABLED;process.env.CAMPO_GPS100_V2_ENABLED='true';
  let browser,server;
  try {
   const {chromium}=await import(process.env.CAMPO_IDB_BROWSER_PLAYWRIGHT_MODULE);
   app.get('/browser-probe',(_req,res)=>res.type('html').send('<!doctype html><title>Prueba ficticia</title>'));
   app.use('/modules',express.static(new URL('../../app/src/main/assets/modules',import.meta.url).pathname));
   server=await new Promise(resolve=>{const listener=app.listen(0,'127.0.0.1',()=>resolve(listener))});
   browser=await chromium.launch({headless:true,args:['--no-sandbox']});const page=await browser.newPage();
   await page.goto(`http://127.0.0.1:${server.address().port}/browser-probe`);
   const token=jwt.sign({userId:7,tenant_id:1},resolveJwtSecret());
   const out=await page.evaluate(async(token)=>{
    const browserImport=new Function('url','return import(url)');
    const idb=await browserImport('/modules/offline-trabajo-campo-idb-v2.js');
    const runtime=await browserImport('/modules/offline-trabajo-campo-runtime-idb-v2.js');
    const repo=await idb.abrirColaCampoIdbV2({dbName:'campo-idb-pg-test'});
    const c={usuario_id:7,tenant_id:1,business_type:'electricidad'},now=Date.now(),fecha=new Date(now).toISOString();
    const p={id:10,tai:7,es:'Asignado',av:0,la:-31.3,ln:-60.1,fasi:'2026-01-01T00:00:00.000Z',fa:null,fotos:[]};
    const gps={lat:-31.3,lng:-60.1,accuracy:50,timestamp:now-1000,fuente:'gps'},opts={ahora:now};
    const legacy='[{"tenant_id":1,"pedido_id":999,"congelado":true}]';localStorage.setItem('pmg_trabajo_campo_queue_v1',legacy);
    await runtime.agregarTrabajoCampoIdbV2(repo,c,p,{tipo:'inicio',fecha,gps},opts);
    await runtime.agregarTrabajoCampoIdbV2(repo,c,p,{tipo:'cierre',fecha,gps:{...gps,lat:gps.lat+.0003},campos:{trabajo_realizado:'Listo',tecnico_cierre:'Equipo',foto_cierre:null,firma_cliente:null,checklist_seguridad:'{}'}},opts);
    const calls=[];const sync={token,apiUrl:x=>x.replace('/api',''),fetchFn:async(url,opts)=>{calls.push(opts.body);const r=await fetch(url,opts);if(calls.length===1){if(r.status!==201)throw Error('La primera transacción no fue aplicada');throw Error('respuesta perdida');}return r}};
    const one=await runtime.sincronizarTrabajosCampoIdbV2(repo,c,sync),frozen=(await repo.list(c))[0];
    const two=await runtime.sincronizarTrabajosCampoIdbV2(repo,c,sync);
    const out={firstErrors:one.errores.length,frozen:frozen?.congelado,confirmed:two.confirmados,remaining:(await repo.list(c)).length,
      sameBody:calls.length===2&&calls[0]===calls[1],legacy:localStorage.getItem('pmg_trabajo_campo_queue_v1')===legacy};
    repo.close();return out;
   },token);
   expect(out).toEqual({firstErrors:1,frozen:true,confirmed:1,remaining:0,sameBody:true,legacy:true});
   expect((await client.query('SELECT estado FROM pedidos WHERE id=10')).rows[0].estado).toBe('Cerrado');
   expect((await client.query('SELECT count(*)::int n FROM trabajo_campo_offline_operaciones')).rows[0].n).toBe(1);
  } finally {if(browser)await browser.close();if(server)await new Promise(resolve=>server.close(resolve));if(prior===undefined)delete process.env.CAMPO_GPS100_V2_ENABLED;else process.env.CAMPO_GPS100_V2_ENABLED=prior}
 },30000);
 it('cierre v2 de pedido ya iniciado conserva ambas fechas y actor anteriores',async()=>{
  const prior=process.env.CAMPO_GPS100_V2_ENABLED;process.env.CAMPO_GPS100_V2_ENABLED='true';
  try {
   await client.query("UPDATE pedidos SET estado='En ejecución',usuario_inicio_id=7,fecha_inicio='2025-02-01Z',fecha_inicio_offline_dispositivo='2025-01-31Z' WHERE id=10");
   const p=payload();p.geo_version=2;p.base.estado='En ejecución';p.eventos.shift();p.eventos[2].gps={lat:-31.3,lng:-60.1,accuracy:10,timestamp:Date.parse(p.eventos[2].fecha),fuente:'gps'};
   const token=jwt.sign({userId:7,tenant_id:1},resolveJwtSecret());
   await request(app).post('/pedidos/10/trabajo-offline-gps100-v2').set('Authorization','Bearer '+token).send(p).expect(201);
   const row=(await client.query('SELECT usuario_inicio_id,fecha_inicio,fecha_inicio_offline_dispositivo FROM pedidos WHERE id=10')).rows[0];
   expect(row.usuario_inicio_id).toBe(7);expect(row.fecha_inicio.toISOString()).toBe('2025-02-01T00:00:00.000Z');expect(row.fecha_inicio_offline_dispositivo.toISOString()).toBe('2025-01-31T00:00:00.000Z');
  } finally {if(prior===undefined)delete process.env.CAMPO_GPS100_V2_ENABLED;else process.env.CAMPO_GPS100_V2_ENABLED=prior}
 });
 it('sin migración de hora v2 revierte el pedido y el diario en vez de confirmar',async()=>{
  const prior=process.env.CAMPO_GPS100_V2_ENABLED;process.env.CAMPO_GPS100_V2_ENABLED='true';
  try {
   await client.query('ALTER TABLE pedidos DROP COLUMN fecha_inicio_offline_dispositivo');
   const p=payload();p.geo_version=2;p.eventos[3].gps={...p.eventos[0].gps};
   const token=jwt.sign({userId:7,tenant_id:1},resolveJwtSecret());
   await request(app).post('/pedidos/10/trabajo-offline-gps100-v2').set('Authorization','Bearer '+token).send(p).expect(500);
   expect((await client.query('SELECT estado FROM pedidos WHERE id=10')).rows[0].estado).toBe('Asignado');
   expect((await client.query('SELECT count(*)::int n FROM trabajo_campo_offline_operaciones')).rows[0].n).toBe(0);
  } finally {
   await client.query(readFileSync(new URL('../db/migrations/pedido_inicio_offline_horas_seguras.sql',import.meta.url),'utf8'));
   if(prior===undefined)delete process.env.CAMPO_GPS100_V2_ENABLED;else process.env.CAMPO_GPS100_V2_ENABLED=prior;
  }
 });
 it('GPS v2 no sobrescribe auditoría previa aunque el estado haya vuelto a Asignado',async()=>{
  const prior=process.env.CAMPO_GPS100_V2_ENABLED;process.env.CAMPO_GPS100_V2_ENABLED='true';
  try {
   await client.query("UPDATE pedidos SET fecha_inicio='2025-02-01T00:00:00Z' WHERE id=10");
   const p=payload();p.geo_version=2;p.eventos[3].gps={...p.eventos[0].gps};
   const token=jwt.sign({userId:7,tenant_id:1},resolveJwtSecret());
   await request(app).post('/pedidos/10/trabajo-offline-gps100-v2').set('Authorization','Bearer '+token).send(p).expect(409);
   const audit=(await client.query('SELECT estado,fecha_inicio,fecha_inicio_offline_dispositivo FROM pedidos WHERE id=10')).rows[0];
   expect(audit.estado).toBe('Asignado');expect(audit.fecha_inicio.toISOString()).toBe('2025-02-01T00:00:00.000Z');expect(audit.fecha_inicio_offline_dispositivo).toBeNull();
   expect((await client.query('SELECT count(*)::int n FROM trabajo_campo_offline_operaciones')).rows[0].n).toBe(0);
  } finally {if(prior===undefined)delete process.env.CAMPO_GPS100_V2_ENABLED;else process.env.CAMPO_GPS100_V2_ENABLED=prior}
 });
 it('ruta GPS v2 apagada por defecto y sin mutación',async()=>{
  const prior=process.env.CAMPO_GPS100_V2_ENABLED;delete process.env.CAMPO_GPS100_V2_ENABLED;
  try {await request(app).post('/pedidos/10/trabajo-offline-gps100-v2').send({}).expect(503);
   expect((await client.query('SELECT count(*)::int n FROM trabajo_campo_offline_operaciones')).rows[0].n).toBe(0);
  } finally {if(prior===undefined)delete process.env.CAMPO_GPS100_V2_ENABLED;else process.env.CAMPO_GPS100_V2_ENABLED=prior}
 });
 it('GPS v2 exige ambas capturas, fija radio 100 y conserva la idempotencia',async()=>{
  const prior=process.env.CAMPO_GPS100_V2_ENABLED;process.env.CAMPO_GPS100_V2_ENABLED='true';
  try {
   const token=jwt.sign({userId:7,tenant_id:1},resolveJwtSecret()),p=payload();p.geo_version=2;
   const post=(route,b)=>request(app).post(route).set('Authorization','Bearer '+token).send(b);
   await post('/pedidos/10/trabajo-offline',p).expect(400);
   await post('/pedidos/10/trabajo-offline-gps100-v2',p).expect(409);
   expect((await client.query('SELECT count(*)::int n FROM trabajo_campo_offline_operaciones')).rows[0].n).toBe(0);
   p.eventos[3].gps={...p.eventos[0].gps};
   const lejos=structuredClone(p);lejos.eventos[3].gps.lat+=0.01;
   await post('/pedidos/10/trabajo-offline-gps100-v2',lejos).expect(409);
   const mala=structuredClone(p);mala.eventos[3].gps.accuracy=100.01;
   await post('/pedidos/10/trabajo-offline-gps100-v2',mala).expect(409);
   // La nueva regla es fija aun si el radio legacy es muy reducido o está deshabilitado.
   await client.query('UPDATE tenant_geocerca_settings SET habilitada=true,radio_metros=10 WHERE tenant_id=1');
   p.eventos[3].gps.lat+=0.00045;
   const a=await post('/pedidos/10/trabajo-offline-gps100-v2',p).expect(201);
   const firstTime=(await client.query('SELECT fecha_inicio FROM pedidos WHERE id=10')).rows[0].fecha_inicio;
   const b=await post('/pedidos/10/trabajo-offline-gps100-v2',p).expect(200);
   expect(a.body.repetida).toBe(false);expect(b.body.repetida).toBe(true);expect(a.body.geo_version).toBe(2);expect(b.body.geo_version).toBe(2);
   const audit=(await client.query('SELECT usuario_inicio_id,fecha_inicio,fecha_inicio_offline_dispositivo FROM pedidos WHERE id=10')).rows[0];
   expect(audit.usuario_inicio_id).toBe(7);expect(audit.fecha_inicio.toISOString()).toBe(firstTime.toISOString());
   expect(audit.fecha_inicio_offline_dispositivo.toISOString()).toBe(p.eventos[0].fecha);
   expect(Math.abs(Date.now()-audit.fecha_inicio.getTime())).toBeLessThan(10000);
   expect(audit.fecha_inicio.getTime()).toBeGreaterThan(audit.fecha_inicio_offline_dispositivo.getTime());
   expect((await client.query('SELECT count(*)::int n FROM trabajo_campo_offline_operaciones')).rows[0].n).toBe(1);
   expect((await client.query('SELECT estado FROM pedidos WHERE id=10')).rows[0].estado).toBe('Cerrado');
   const alterado=structuredClone(p);alterado.eventos[3].gps.lat+=0.00001;
   await post('/pedidos/10/trabajo-offline-gps100-v2',alterado).expect(409);
  } finally {if(prior===undefined)delete process.env.CAMPO_GPS100_V2_ENABLED;else process.env.CAMPO_GPS100_V2_ENABLED=prior}
 });
 it('el endpoint HTTP mantiene la operación única y valida rol y contexto (autenticación simulada)',async()=>{
  const p=payload();const token=jwt.sign({userId:7,tenant_id:1},resolveJwtSecret());const post=()=>request(app).post('/pedidos/10/trabajo-offline').set('Authorization','Bearer '+token).send(p);
  auth.role='cliente';await post().expect(403);auth.role='tecnico';
  await request(app).post('/pedidos/11/trabajo-offline').set('Authorization','Bearer '+token).send(p).expect(400);
  auth.tenant=2;await post().expect(401);auth.tenant=1;
  const [a,b]=await Promise.all([post(),post()]);expect([a.status,b.status].sort()).toEqual([200,201]);
  expect(a.body.ok).toBe(true);expect(b.body.ok).toBe(true);
  expect((await client.query('SELECT count(*)::int n FROM pedido_materiales')).rows[0].n).toBe(1);
 });
 it('JWT y autorización actuales se revalidan sin modificar el pedido ante rechazos',async()=>{
  const p=payload(),token=claims=>jwt.sign(claims,resolveJwtSecret());
  const post=t=>{let q=request(app).post('/pedidos/10/trabajo-offline').send(p);return t?q.set('Authorization','Bearer '+t):q};
  await post().expect(401);await post(token({userId:7})).expect(401);await post(token({userId:7,tenant_id:2})).expect(401);await post(token({userId:8,tenant_id:1})).expect(401);
  const good=token({userId:7,tenant_id:1});
  await client.query("UPDATE usuarios SET rol='cliente' WHERE id=7");await post(good).expect(403);
  await client.query("UPDATE usuarios SET rol='tecnico',activo=false WHERE id=7");await post(good).expect(403);
  await client.query("UPDATE usuarios SET activo=true,tenant_id=2 WHERE id=7");await post(good).expect(403);
  await client.query('UPDATE usuarios SET tenant_id=1 WHERE id=7; UPDATE clientes SET activo=false WHERE id=1');await post(good).expect(403);
  await client.query("UPDATE clientes SET activo=true,active_business_type='agua' WHERE id=1");await post(good).expect(400);
  const {verificarActorCampo}=await import('../services/campoAuthorization.js');await expect(verificarActorCampo(client,ctx)).rejects.toMatchObject({statusCode:409});
  expect((await client.query('SELECT count(*)::int n FROM trabajo_campo_offline_operaciones')).rows[0].n).toBe(0);
  expect((await client.query('SELECT estado FROM pedidos WHERE id=10')).rows[0].estado).toBe('Asignado');
 });
 it('bloquea el cambio de rol hasta finalizar la transacción autorizada',async()=>{
  const {verificarActorCampo}=await import('../services/campoAuthorization.js');const a=await pool.connect(),b=await pool.connect();let update;
  try{
   await a.query('BEGIN');await verificarActorCampo(a,ctx);
   update=b.query("UPDATE usuarios SET rol='cliente' WHERE id=7");
   const until=Date.now()+3000;let waiting=false;
   while(Date.now()<until){const r=await client.query('SELECT wait_event_type FROM pg_stat_activity WHERE pid=$1',[b.processID]);if(r.rows[0]?.wait_event_type==='Lock'){waiting=true;break}await new Promise(resolve=>setTimeout(resolve,20))}
   expect(waiting).toBe(true);await a.query('COMMIT');await update;
   await expect(verificarActorCampo(b,ctx)).rejects.toMatchObject({statusCode:403});
  }finally{await a.query('ROLLBACK').catch(()=>{});await update?.catch(()=>{});a.release();b.release()}
 });

 it('cliente y endpoint real conservan operación al perder respuesta y reintentan sin duplicados',async()=>{
  const m=await import('../../app/src/main/assets/modules/offline-trabajo-campo-runtime.js');
  const state=new Map(),storage={getItem:k=>state.has(k)?state.get(k):null,setItem:(k,v)=>state.set(k,v)};
  const c={usuario_id:7,tenant_id:1,business_type:'electricidad'};
  await m.actualizarConfigCampo(c,{storage,token:'jwt',apiUrl:p=>p,fetchFn:async()=>new Response(JSON.stringify({...c,habilitada:true,radio_metros:100}),{status:200})});
  const pedido={id:10,tai:7,es:'Asignado',av:0,la:-31.3,ln:-60.1,fasi:'2026-01-01T00:00:00.000Z',fa:null,fotos:[]};
  const fecha=new Date().toISOString();const gps={lat:-31.3,lng:-60.1,accuracy:5,timestamp:Date.now(),fuente:'gps'};
  let local=m.agregarTrabajoCampo(c,pedido,{tipo:'inicio',fecha,gps},{storage});
  local=m.agregarTrabajoCampo(c,local,{tipo:'material',fecha,descripcion:'Cable',cantidad:3,unidad:'MTR'},{storage});
  m.agregarTrabajoCampo(c,local,{tipo:'cierre',fecha,campos:{trabajo_realizado:'Terminado',tecnico_cierre:'Técnico'}},{storage});
  let llamadas=0;const mensajes=[];
  const opts={storage,token:'jwt',apiUrl:p=>p,fetchFn:async(_url,o)=>{
    mensajes.push(o.body);const token=jwt.sign({userId:7,tenant_id:1},resolveJwtSecret());const r=await request(app).post('/pedidos/10/trabajo-offline').set('Authorization','Bearer '+token).send(JSON.parse(o.body));
    llamadas++;if(llamadas===1)throw Error('Se perdió la respuesta después del commit');
    return new Response(JSON.stringify(r.body),{status:r.status});}};
  expect((await m.sincronizarTrabajosCampo(c,opts)).errores).toHaveLength(1);
  expect(JSON.parse(storage.getItem('pmg_trabajo_campo_queue_v1'))).toHaveLength(1);
  expect((await m.sincronizarTrabajosCampo(c,opts)).confirmados).toBe(1);
  expect(mensajes[0]).toBe(mensajes[1]);expect(JSON.parse(storage.getItem('pmg_trabajo_campo_queue_v1'))).toHaveLength(0);
  expect((await client.query('SELECT estado FROM pedidos WHERE id=10')).rows[0].estado).toBe('Cerrado');
  expect((await client.query('SELECT count(*)::int n FROM pedido_materiales')).rows[0].n).toBe(1);
 });
 it('sincroniza inicio, avance, materiales, foto y cierre de manera idempotente ante concurrencia',async()=>{
  const p=payload();const [a,b]=await Promise.all([apply(p),apply(p)]);expect([a.repetida,b.repetida].sort()).toEqual([false,true]);
  const row=(await client.query('SELECT estado,avance,usuario_inicio_id,usuario_cierre_id,foto_base64,trabajo_realizado FROM pedidos WHERE id=10')).rows[0];
  expect(row).toMatchObject({estado:'Cerrado',avance:100,usuario_inicio_id:7,usuario_cierre_id:7,foto_base64:'data:image/jpeg;base64,YWJj',trabajo_realizado:'Reparado'});
  expect((await client.query('SELECT count(*)::int n FROM pedido_materiales')).rows[0].n).toBe(1);
  expect((await client.query('SELECT count(*)::int n FROM trabajo_campo_offline_operaciones')).rows[0].n).toBe(1);
  const changed=structuredClone(p);changed.eventos[1].avance=50;await expect(apply(changed)).rejects.toMatchObject({statusCode:409});
 });
 it('no sobreescribe cambios o reasignación y conserva libre la reserva para revisión',async()=>{
  const p=payload();await client.query('UPDATE pedidos SET tecnico_asignado_id=8 WHERE id=10');await expect(apply(p)).rejects.toMatchObject({statusCode:409});
  expect((await client.query('SELECT count(*)::int n FROM trabajo_campo_offline_operaciones')).rows[0].n).toBe(0);
  expect((await client.query('SELECT estado FROM pedidos WHERE id=10')).rows[0].estado).toBe('Asignado');
 });
 it('detecta auditoría modificada antes de sobrescribirla',async()=>{
  const p=payload();await client.query('UPDATE pedidos SET usuario_inicio_id=99 WHERE id=10');
  await expect(apply(p)).rejects.toMatchObject({statusCode:409});
  expect((await client.query('SELECT usuario_inicio_id FROM pedidos WHERE id=10')).rows[0].usuario_inicio_id).toBe(99);
  expect((await client.query('SELECT count(*)::int n FROM trabajo_campo_offline_operaciones')).rows[0].n).toBe(0);
 });
 it('si falla material revierte tanto el estado como la reserva',async()=>{
  const p=payload();p.eventos[2].descripcion='fallar';await expect(apply(p)).rejects.toBeDefined();
  expect((await client.query('SELECT estado FROM pedidos WHERE id=10')).rows[0].estado).toBe('Asignado');
  expect((await client.query('SELECT count(*)::int n FROM trabajo_campo_offline_operaciones')).rows[0].n).toBe(0);
 });
 it('no confirma si la geocerca actual cambió o falta firma requerida',async()=>{
  const p=payload();p.eventos[0].gps.lat=-31.301;await expect(apply(p)).rejects.toMatchObject({statusCode:409});
  const q=payload();await client.query("UPDATE pedidos SET cliente='Prueba' WHERE id=10");await expect(apply(q)).rejects.toMatchObject({statusCode:409});
  expect((await client.query('SELECT count(*)::int n FROM trabajo_campo_offline_operaciones')).rows[0].n).toBe(0);
 });
 it('respeta la prohibición de materiales y la autoría de avance',async()=>{
  const p=payload();await client.query("UPDATE pedidos SET tipo_trabajo='Factibilidad' WHERE id=10");
  await expect(apply(p)).rejects.toMatchObject({statusCode:409});
  expect((await client.query('SELECT count(*)::int n FROM pedido_materiales')).rows[0].n).toBe(0);
  await client.query("UPDATE pedidos SET tipo_trabajo='Reparación',usuario_avance_id=42 WHERE id=10");
  const q=payload();q.eventos.splice(1,1);await apply(q);
  expect((await client.query('SELECT usuario_avance_id FROM pedidos WHERE id=10')).rows[0].usuario_avance_id).toBe(42);
 });
 it('rechaza datos de otra identidad, GPS viejo y orden inválido',()=>{
  const p=payload();expect(()=>validarDiarioCampo(p,{...ctx,usuarioId:8})).toThrow();p.eventos[0].gps.timestamp-=61000;expect(()=>validarDiarioCampo(p,ctx)).toThrow();
  const q=payload();q.eventos.splice(0,1);expect(()=>validarDiarioCampo(q,ctx)).toThrow();
 });
});
