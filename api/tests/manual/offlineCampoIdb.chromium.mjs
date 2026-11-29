/** Ejecutar solo en local con PLAYWRIGHT_MODULE y directorio de recursos como argumento. */
import assert from 'node:assert/strict';
import http from 'node:http';
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
if(!process.env.PLAYWRIGHT_MODULE||!process.argv[2])throw Error('Indicar PLAYWRIGHT_MODULE y raíz de recursos');
const {chromium}=await import(pathToFileURL(path.resolve(process.env.PLAYWRIGHT_MODULE)).href);
const file=path.resolve(process.argv[2],'modules/offline-trabajo-campo-idb.js');
const server=http.createServer(async(req,res)=>{if(req.url==='/probe'){res.setHeader('content-type','text/html');return res.end('<!doctype html><title>Campo IDB</title>')}
 if(req.url==='/module.js'){res.setHeader('content-type','text/javascript');return res.end(await readFile(file))}res.writeHead(404).end()});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const browser=await chromium.launch({headless:true,args:['--no-sandbox']});
try{
 const session=await browser.newContext(),a=await session.newPage(),b=await session.newPage();const url=`http://127.0.0.1:${server.address().port}/probe`;
 for(const page of [a,b]){await page.goto(url);await page.evaluate(async()=>{window.mod=await import('/module.js');window.q=await mod.abrirColaCampoIdb()});}
 const c={usuario_id:1,tenant_id:1,business_type:'electricidad'},c2={usuario_id:2,tenant_id:1,business_type:'electricidad'},c3={usuario_id:1,tenant_id:2,business_type:'agua'};
 const uuid=n=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
 const diary=(ctx,n)=>({tipo:'TRABAJO_CAMPO',...ctx,pedido_id:55,operacion_id:uuid(n),congelado:false,base:{estado:'Asignado'},copia_pedido:{id:55},eventos:[]});
 const save=(page,ctx,d)=>page.evaluate(async({ctx,d})=>{try{await q.save(ctx,d);return true}catch(_){return false}},{ctx,d});
 const creations=await Promise.all([save(a,c,diary(c,1)),save(b,c,diary(c,2))]);assert.equal(creations.filter(Boolean).length,1);
 let current=(await a.evaluate(c=>q.list(c),c))[0];assert.ok(current);assert.equal(await b.evaluate(c=>q.list(c),c2).then(x=>x.length),0);
 assert.equal(await save(b,c2,diary(c2,3)),true);assert.equal(await save(a,c3,diary(c3,4)),true);
 assert.equal(await a.evaluate(({c,oid})=>q.get(c,oid),{c,oid:uuid(3)}),null);
 const original=current;const variants=['a','b'].map(x=>({...original,eventos:[{tipo:'avance',valor:x}]}));
 const updates=await Promise.all([save(a,c,variants[0]),save(b,c,variants[1])]);assert.equal(updates.filter(Boolean).length,1);
 current=await a.evaluate(({c,oid})=>q.get(c,oid),{c,oid:original.operacion_id});assert.equal(current.eventos[0].valor,updates[0]?'a':'b');
 assert.equal(await save(a,c,{...current,base:{estado:'Cerrado'}}),false);
 const next={...current,eventos:[...current.eventos,{tipo:'material',valor:'agregado'}]};
 const [added,frozen]=await Promise.all([save(b,c,next),a.evaluate(({c,oid})=>q.freeze(c,oid),{c,oid:current.operacion_id})]);
 assert.equal(frozen.congelado,true);assert.equal(frozen.eventos.length,added?2:1);
 assert.equal(await save(b,c,{...frozen,congelado:false}),false);
 let denied=await b.evaluate(async({c,frozen})=>{try{await q.confirm(c,frozen,{ok:true,pedido_id:999,operacion_id:frozen.operacion_id});return false}catch(_){return true}},{c,frozen});assert.equal(denied,true);
 denied=await b.evaluate(async({c2,frozen})=>{try{await q.confirm(c2,frozen,{ok:true,pedido_id:frozen.pedido_id,operacion_id:frozen.operacion_id});return false}catch(_){return true}},{c2,frozen});assert.equal(denied,true);
 assert.ok(await b.evaluate(({c,oid})=>q.get(c,oid),{c,oid:frozen.operacion_id}));
 await a.evaluate(({c,frozen})=>q.confirm(c,frozen,{ok:true,pedido_id:frozen.pedido_id,operacion_id:frozen.operacion_id}),{c,frozen});
 assert.equal(await b.evaluate(({c,oid})=>q.get(c,oid),{c,oid:frozen.operacion_id}),null);
 assert.equal((await b.evaluate(c=>q.list(c),c2)).length,1);assert.equal((await a.evaluate(c=>q.list(c),c3)).length,1);
 await a.evaluate(async()=>{q.close();window.q=await mod.abrirColaCampoIdb()});assert.equal((await a.evaluate(c=>q.list(c),c2)).length,1);
 // Corrupción simulada directamente: no se convierte en lista vacía ni se reescribe.
 const corrupted=await a.evaluate(async({c3,oid})=>{
  const db=await new Promise((r,j)=>{const x=indexedDB.open('gn-campo-experimental-v1',1);x.onsuccess=()=>r(x.result);x.onerror=()=>j(x.error)});
  await new Promise((r,j)=>{const t=db.transaction('diarios','readwrite'),s=t.objectStore('diarios'),g=s.get(oid);g.onsuccess=()=>s.put({...g.result,json:'{corrupto'});t.oncomplete=r;t.onabort=()=>j(t.error)});
  let rejected=false;try{await q.list(c3)}catch(_){rejected=true}
  const raw=await new Promise((r,j)=>{const t=db.transaction('diarios'),g=t.objectStore('diarios').get(oid);g.onsuccess=()=>r(g.result.json);g.onerror=()=>j(g.error)});db.close();return {rejected,raw};
 },{c3,oid:uuid(4)});assert.equal(corrupted.rejected,true);assert.equal(corrupted.raw,'{corrupto');
 await session.close();console.log('CHROMIUM_LOCAL: DOS_PESTANAS TRANSACCIONES CONTEXTOS CONGELADO CONFIRMACION CORRUPCION OK');
}finally{await browser.close();await new Promise(r=>server.close(r))}
