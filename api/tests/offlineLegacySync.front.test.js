import {beforeEach,afterEach,describe,it,expect,vi} from 'vitest';
import {existsSync,readFileSync} from 'node:fs';import {resolve} from 'node:path';import {pathToFileURL} from 'node:url';import vm from 'node:vm';
const root=existsSync(resolve('../app.js'))?resolve('..'):resolve('../app/src/main/assets');
const source=readFileSync(resolve(root,'app.js'),'utf8'),start=source.indexOf('let sincronizacionOfflineEnCurso = false;'),end=source.indexOf("\nwindow.addEventListener('online'",start);
if(start<0||end<0)throw Error('No se encontró sincronización offline');
const code=source.slice(start,end),mod=await import(pathToFileURL(resolve(root,'offline.js')).href);
let map,storage;
beforeEach(()=>{map=new Map();storage={getItem:k=>map.get(k)??null,setItem:(k,v)=>map.set(k,String(v))};vi.stubGlobal('localStorage',storage);vi.stubGlobal('document',{getElementById:()=>null})});
afterEach(()=>vi.unstubAllGlobals());
function boot(){
 const sql=vi.fn(async()=>({rows:[{id:1}]})),toast=vi.fn(),syncCampo=vi.fn(async()=>{});
 const c=vm.createContext({offlineQueueVerificada:mod.offlineQueueVerificada,offlineSave:mod.offlineSave,validarLoteOffline:mod.validarLoteOffline,conciliarColaOffline:mod.conciliarColaOffline,
  esAndroidWebViewMapa:()=>false,esTecnicoOSupervisor:()=>false,esAdmin:()=>false,leerColaCampo:()=>[],NEON_OK:true,_sql:()=>{},modoOffline:false,
  syncTrabajoCampo:syncCampo,prepareOfflineQueueInWorker:async q=>JSON.parse(JSON.stringify(q)),yieldAnimationFrame:async()=>{},sqlSimple:sql,
  toast,actualizarBadgeOffline:()=>{},cargarPedidos:async()=>{},console:{error:vi.fn()},app:{u:{id:1}},tenantIdActual:()=>1,rubroMantenimientoInterno:()=> 'agua'});
 vm.runInContext(code,c);return {c,sql,toast,syncCampo};
}
describe('sincronización cola heredada: conservación ante fallos locales',()=>{
 it('una cola corrupta no se reemplaza ni envía operaciones',async()=>{
  map.set(mod.OQ_KEY,'{corrupto');const h=boot();await h.c.sincronizarOffline();expect(map.get(mod.OQ_KEY)).toBe('{corrupto');expect(h.sql).not.toHaveBeenCalled();expect(h.toast).toHaveBeenCalledWith(expect.stringMatching(/revisá/i),'error');
 });
 it('lotes sin ID o con ID duplicado se conservan sin enviar',async()=>{
  for(const q of [[{tipo:'INSERT',query:'sql'}],[{_offlineId:'x',tipo:'INSERT'},{_offlineId:'x',tipo:'INSERT'}]]){
   map.set(mod.OQ_KEY,JSON.stringify(q));const h=boot();await h.c.sincronizarOffline();expect(JSON.parse(map.get(mod.OQ_KEY))).toEqual(q);expect(h.sql).not.toHaveBeenCalled();
  }
 });
 it('si falla confirmar la cola después del envío no reporta éxito y bloquea reintento en esta instancia',async()=>{
  const q=[{_offlineId:'a',tipo:'INSERT',query:'sql'}];map.set(mod.OQ_KEY,JSON.stringify(q));storage.setItem=()=>{throw Error('cuota')};
  const h=boot();await h.c.sincronizarOffline();expect(h.sql).toHaveBeenCalledTimes(1);expect(JSON.parse(map.get(mod.OQ_KEY))).toEqual(q);
  expect(h.toast).toHaveBeenCalledWith(expect.stringMatching(/podrían haberse enviado/i),'error');await h.c.sincronizarOffline();expect(h.sql).toHaveBeenCalledTimes(1);
 });
 it('si durante el envío se agrega otra operación no la elimina',async()=>{
  const q=[{_offlineId:'a',tipo:'INSERT',query:'sql'}];map.set(mod.OQ_KEY,JSON.stringify(q));const h=boot();
  h.sql.mockImplementation(async()=>{mod.enqueueOffline({tipo:'INSERT',query:'nueva'});return {rows:[]}});await h.c.sincronizarOffline();
  const left=JSON.parse(map.get(mod.OQ_KEY));expect(left).toHaveLength(1);expect(left[0].query).toBe('nueva');
 });
 it('conserva un elemento modificado durante el envío',async()=>{
  const q=[{_offlineId:'a',tipo:'UPDATE',query:'vieja'}];map.set(mod.OQ_KEY,JSON.stringify(q));const h=boot();
  h.sql.mockImplementation(async()=>{map.set(mod.OQ_KEY,JSON.stringify([{...q[0],query:'nueva'}]));return {rows:[]}});await h.c.sincronizarOffline();
  expect(JSON.parse(map.get(mod.OQ_KEY))).toEqual([{...q[0],query:'nueva'}]);
 });
});
