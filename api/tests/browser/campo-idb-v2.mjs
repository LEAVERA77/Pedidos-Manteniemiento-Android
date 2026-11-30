// Ejecución explícita con Chromium y Playwright instalado; usa solo datos ficticios.
// node campo-idb-v2.mjs <raíz de assets> [ruta al módulo Playwright]
import http from 'node:http';
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';
const root=path.resolve(process.argv[2]||'.');
const pw=process.argv[3]?await import(pathToFileURL(path.resolve(process.argv[3])).href):await import('playwright');
const server=http.createServer(async(req,res)=>{
 const u=new URL(req.url,'http://localhost');if(u.pathname==='/probe.html'){res.setHeader('content-type','text/html');return res.end('<!doctype html><title>Prueba de cola ficticia</title>');}
 const file=path.resolve(root,'.'+u.pathname);if(!file.startsWith(root+path.sep))return res.writeHead(403).end();
 try{if(file.endsWith('.js'))res.setHeader('content-type','text/javascript');res.end(await readFile(file))}catch{return res.writeHead(404).end();}
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));let browser;
try{
 browser=await pw.chromium.launch({headless:true,args:['--no-sandbox']});const context=await browser.newContext();
 const a=await context.newPage(),b=await context.newPage(),url=`http://127.0.0.1:${server.address().port}/probe.html`;
 await Promise.all([a.goto(url),b.goto(url)]);
 for(const p of [a,b])await p.evaluate(async()=>{window.idb=await import('/modules/offline-trabajo-campo-idb-v2.js');window.core=await import('/modules/offline-trabajo-campo-core.js');window.repo=await idb.abrirColaCampoIdbV2({dbName:'campo-prueba-aislada'});});
 const c={tenant_id:1,usuario_id:7,business_type:'electricidad'},c2={...c,usuario_id:8};
 const now=Date.now(),fecha=new Date(now).toISOString(),gps={lat:-31.3,lng:-60.1,accuracy:100,timestamp:now,fuente:'gps'};
 const make=async(p,ctx)=>p.evaluate(({ctx,gps,fecha})=>{
  const pedido={id:10,tai:ctx.usuario_id,es:'Asignado',av:0,la:-31.3,ln:-60.1,fasi:'2026-01-01T00:00:00.000Z',fa:null,fotos:[]};
  let d=core.nuevoDiarioCampo({pedido,usuarioId:ctx.usuario_id,tenantId:ctx.tenant_id,businessType:ctx.business_type,operacionId:crypto.randomUUID()});
  d.geo_version=2;return core.agregarEventoCampo(d,{tipo:'inicio',fecha,gps});
 },{ctx,gps,fecha});
 const da=await make(a,c),db=await make(b,c2);
 const legacy='[{"tenant_id":1,"pedido_id":10,"congelado":true,"eventos":[{"tipo":"cierre"}]}]';
 await a.evaluate(v=>{localStorage.setItem('pmg_trabajo_campo_queue_v1',v);localStorage.setItem('pmg_trabajo_campo_queue_gps100_v2',v)},legacy);
 const outcomes=await Promise.allSettled([a.evaluate(({c,d})=>repo.save(c,d),{c,d:da}),b.evaluate(({c,d})=>repo.save(c,d),{c:c2,d:db})]);
 assert.equal(outcomes.filter(x=>x.status==='fulfilled').length,1,'un solo diario por tenant/pedido entre usuarios');
 const winner=outcomes[0].status==='fulfilled'?c:c2, first=outcomes[0].status==='fulfilled'?da:db;
 assert.equal((await a.evaluate(c=>repo.list(c),winner)).length,1);
 const other=winner.usuario_id===7?c2:c;assert.deepEqual(await b.evaluate(c=>repo.list(c),other),[]);
 const next=async(p,old,desc)=>p.evaluate(({old,fecha,desc})=>core.agregarEventoCampo(old,{tipo:'material',fecha,descripcion:desc,cantidad:1,unidad:'m'}),{old,fecha,desc});
 const one=await next(a,first,'Uno'),two=await next(b,first,'Dos');
 const racers=await Promise.allSettled([a.evaluate(({c,d,old})=>repo.save(c,d,old),{c:winner,d:one,old:first}),b.evaluate(({c,d,old})=>repo.save(c,d,old),{c:winner,d:two,old:first})]);
 assert.equal(racers.filter(x=>x.status==='fulfilled').length,1,'CAS evita sobrescritura concurrente');
 let latest=(await a.evaluate(c=>repo.list(c),winner))[0];assert.equal(latest.eventos.length,2);
 latest=await next(a,latest,racers[0].status==='fulfilled'?'Dos':'Uno');
 const previous=(await b.evaluate(c=>repo.list(c),winner))[0];await a.evaluate(({c,d,old})=>repo.save(c,d,old),{c:winner,d:latest,old:previous});
 assert.equal((await b.evaluate(c=>repo.list(c),winner))[0].eventos.length,3,'reintento explícito preserva ambos cambios');
 const altered=structuredClone(latest);altered.base.lat=0;altered.eventos.push({...altered.eventos.at(-1),descripcion:'Tres'});
 await assert.rejects(b.evaluate(({c,d,old})=>repo.save(c,d,old),{c:winner,d:altered,old:latest}));
 const rollback=await a.evaluate(async({c,d})=>{
  const real=IDBObjectStore.prototype.put;let failed=false;
  IDBObjectStore.prototype.put=function(){throw Error('fallo de escritura simulado')};
  try{await repo.freeze(c,d)}catch{failed=true}finally{IDBObjectStore.prototype.put=real}
  return {failed,restored:JSON.stringify((await repo.list(c))[0])===JSON.stringify(d)};
 },{c:winner,d:latest});assert.deepEqual(rollback,{failed:true,restored:true});
 const frozen=await a.evaluate(({c,d})=>repo.freeze(c,d),{c:winner,d:latest});assert.equal(frozen.congelado,true);
 await assert.rejects(b.evaluate(({c,d,old})=>repo.save(c,d,old),{c:winner,d:latest,old:latest}));
 await assert.rejects(a.evaluate(({c,d})=>repo.confirm(c,d,{ok:true,operacion_id:d.operacion_id,pedido_id:d.pedido_id}),{c:winner,d:frozen}));
 assert.equal((await a.evaluate(c=>repo.list(c),winner)).length,1);
 await a.reload();await a.evaluate(async()=>{window.idb=await import('/modules/offline-trabajo-campo-idb-v2.js');window.repo=await idb.abrirColaCampoIdbV2({dbName:'campo-prueba-aislada'});});
 assert.deepEqual((await a.evaluate(c=>repo.list(c),winner))[0],frozen,'persiste al recargar');
 await a.evaluate(({c,d})=>repo.confirm(c,d,{ok:true,geo_version:2,operacion_id:d.operacion_id,pedido_id:d.pedido_id}),{c:winner,d:frozen});
 assert.deepEqual(await b.evaluate(c=>repo.list(c),winner),[]);
 assert.deepEqual(await a.evaluate(()=>[localStorage.getItem('pmg_trabajo_campo_queue_v1'),localStorage.getItem('pmg_trabajo_campo_queue_gps100_v2')]),[legacy,legacy]);
 // Runtime asíncrono experimental: las dos colas anteriores permanecen intactas.
 const runtime=await a.evaluate(async({c,fecha,gps})=>{
  const m=await import('/modules/offline-trabajo-campo-runtime-idb-v2.js');
  const local1='[{"tenant_id":1,"pedido_id":999}]',local2='[{"tenant_id":1,"pedido_id":998}]';
  localStorage.setItem('pmg_trabajo_campo_queue_v1',local1);localStorage.setItem('pmg_trabajo_campo_queue_gps100_v2',local2);
  const p={id:10,tai:c.usuario_id,es:'Asignado',av:0,la:-31.3,ln:-60.1,fasi:'2026-01-01T00:00:00.000Z',fa:null,fotos:[]};
  const opt={ahora:Date.parse(fecha)};
  const d=await m.agregarTrabajoCampoIdbV2(repo,c,p,{tipo:'inicio',fecha,gps},opt);
  const before=JSON.stringify(await repo.list(c));let denied=false;
  try{await m.agregarTrabajoCampoIdbV2(repo,c,p,{tipo:'cierre',fecha,gps:{...gps,lat:gps.lat+.01},campos:{trabajo_realizado:'Listo',tecnico_cierre:'Equipo'}},opt)}catch{denied=true}
  const unchanged=before===JSON.stringify(await repo.list(c));
  await m.agregarTrabajoCampoIdbV2(repo,c,p,{tipo:'cierre',fecha,gps,campos:{trabajo_realizado:'Listo',tecnico_cierre:'Equipo'}},opt);
  const calls=[];let n=0;
  const sync={apiUrl:x=>x,token:'ficticio',fetchFn:async(url,o)=>{
   calls.push([url,o.body]);const v=JSON.parse(o.body);n++;
   if(n===1)return new Response('{}',{status:404});
   if(n===2)return new Response(JSON.stringify({ok:true,pedido_id:v.pedido_id,operacion_id:v.operacion_id}),{status:200});
   if(n===3)throw Error('respuesta perdida');
   return new Response(JSON.stringify({ok:true,geo_version:2,pedido_id:v.pedido_id,operacion_id:v.operacion_id,repetida:true}),{status:200});
  }};
  const one=await m.sincronizarTrabajosCampoIdbV2(repo,c,sync),frozen=(await repo.list(c))[0];
  const two=await m.sincronizarTrabajosCampoIdbV2(repo,c,sync),three=await m.sincronizarTrabajosCampoIdbV2(repo,c,sync);
  const four=await m.sincronizarTrabajosCampoIdbV2(repo,c,sync);
  return {denied,unchanged,firstErrors:one.errores.length,frozen:frozen.congelado,moreErrors:two.errores.length+three.errores.length,confirmed:four.confirmados,
   sameBody:calls.length===4&&calls.every(x=>x[1]===calls[0][1]),onlyV2:calls.every(x=>x[0]==='/api/pedidos/10/trabajo-offline-gps100-v2'),
   left:(await repo.list(c)).length,local1:localStorage.getItem('pmg_trabajo_campo_queue_v1'),local2:localStorage.getItem('pmg_trabajo_campo_queue_gps100_v2')};
 },{c:winner,fecha,gps});
 assert.deepEqual(runtime,{denied:true,unchanged:true,firstErrors:1,frozen:true,moreErrors:2,confirmed:1,sameBody:true,onlyV2:true,left:0,local1:'[{"tenant_id":1,"pedido_id":999}]',local2:'[{"tenant_id":1,"pedido_id":998}]'});
 // Una cola anterior mal formada nunca se reescribe ni permite iniciar o enviar.
 const corruptLegacy=await a.evaluate(async({c,fecha,gps})=>{
  const m=await import('/modules/offline-trabajo-campo-runtime-idb-v2.js');
  const raw='[{"tenant_id":1}]';localStorage.setItem('pmg_trabajo_campo_queue_v1',raw);
  const p={id:10,tai:c.usuario_id,es:'Asignado',av:0,la:-31.3,ln:-60.1};let denied=false;
  try{await m.agregarTrabajoCampoIdbV2(repo,c,p,{tipo:'inicio',fecha,gps},{ahora:Date.parse(fecha)})}catch{denied=true}
  return {denied,raw:localStorage.getItem('pmg_trabajo_campo_queue_v1'),count:(await repo.list(c)).length};
 },{c:winner,fecha,gps});
 assert.deepEqual(corruptLegacy,{denied:true,raw:'[{"tenant_id":1}]',count:0});
 // Adaptador usado por la interfaz: IDB real, legacy pausada, conflictos y pausa tras apagar.
 const adapted=await a.evaluate(async({c,fecha,gps})=>{
  const mod=await import('/modules/offline-trabajo-campo-adaptador.js');
  localStorage.removeItem(mod.MARCA_IDB_CAMPO_V2);
  localStorage.setItem('pmg_trabajo_campo_queue_v1','[]');localStorage.setItem('pmg_trabajo_campo_queue_gps100_v2','[]');
  const adapter=mod.crearAdaptadorCampo({experimental:true,abrir:async()=>repo});
  const p={id:10,tai:c.usuario_id,es:'Asignado',av:0,la:-31.3,ln:-60.1,fasi:'2026-01-01T00:00:00.000Z',fa:null,fotos:[]};
  let started=await adapter.agregar(c,p,{tipo:'inicio',fecha,gps});
  const list=(await adapter.mezclar([],c));const shown=list.length===1&&list[0].es==='En ejecución';
  const record=(await repo.list(c))[0];const old=JSON.stringify([{...record,congelado:true}]);
  localStorage.setItem('pmg_trabajo_campo_queue_v1',old);
  let conflict=false;try{await adapter.mezclar([],c)}catch{conflict=true}
  let calls=0;const sync={token:'ficticio',apiUrl:x=>x,fetchFn:async()=>{calls++;return new Response('{}',{status:404})}};
  const blocked=await adapter.sincronizar(c,sync);const preserved=localStorage.getItem('pmg_trabajo_campo_queue_v1')===old;
  localStorage.setItem('pmg_trabajo_campo_queue_v1','[]');
  started=await adapter.agregar(c,started,{tipo:'cierre',fecha,gps,campos:{trabajo_realizado:'Listo',tecnico_cierre:'Equipo'}});
  let count=0;sync.fetchFn=async(_u,opt)=>{count++;if(count===1)return new Response('{}',{status:404});const v=JSON.parse(opt.body);return new Response(JSON.stringify({ok:true,geo_version:2,pedido_id:v.pedido_id,operacion_id:v.operacion_id}),{status:200})};
  const first=await adapter.sincronizar(c,sync),second=await adapter.sincronizar(c,sync);
  const off=mod.crearAdaptadorCampo({experimental:false,abrir:async()=>repo});let paused=false;
  try{await off.agregar(c,p,{tipo:'inicio',fecha,gps})}catch{paused=true}
  return {shown,conflict,blocked:blocked.errores.length,calls,preserved,first:first.errores.length,confirmed:second.confirmados,
    remaining:(await repo.list(c)).length,marker:localStorage.getItem(mod.MARCA_IDB_CAMPO_V2),paused,disabled:off.bloqueada()};
 },{c:winner,fecha,gps});
 assert.deepEqual(adapted,{shown:true,conflict:true,blocked:2,calls:0,preserved:true,first:1,confirmed:1,remaining:0,marker:'1',paused:true,disabled:true});
 // Corrupción: se informa y la transacción de lectura no borra el registro.
 await a.evaluate(()=>new Promise((resolve,reject)=>{const q=indexedDB.open('campo-prueba-aislada');q.onsuccess=()=>{const db=q.result,tx=db.transaction('diarios','readwrite');tx.objectStore('diarios').put({operacion_id:'corrupto',tenant_id:1,usuario_id:7,business_type:'electricidad',pedido_id:99,json:'{'});tx.oncomplete=()=>{db.close();resolve()};tx.onabort=()=>reject(Error('no se pudo inyectar'))}}));
 await assert.rejects(a.evaluate(c=>repo.list(c),c));
 const raw=await a.evaluate(()=>new Promise((resolve,reject)=>{const q=indexedDB.open('campo-prueba-aislada');q.onsuccess=()=>{const db=q.result,tx=db.transaction('diarios');const r=tx.objectStore('diarios').get('corrupto');r.onsuccess=()=>resolve(r.result.json);tx.oncomplete=()=>db.close();tx.onabort=()=>reject(Error('lectura fallida'))}}));
 assert.equal(raw,'{');await context.close();console.log('CHROMIUM: 2 PESTAÑAS, CAS, UNICIDAD, RECARGA, ACUSE, ADAPTADOR, LEGACY Y CORRUPCIÓN OK');
}finally{await browser?.close();await new Promise(r=>server.close(r));}
