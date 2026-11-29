import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {describe,it,expect,vi} from 'vitest';
const code=readFileSync(new URL('../../app/src/main/assets/sw.js',import.meta.url),'utf8');
function fixture(failing=null,existing=false,failureMode="http"){
 const handlers={},store=new Map();
 const cache=()=>{const m=new Map();return {match:async key=>m.get(String(key)),put:async(key,v)=>{if(failureMode==='quota'&&String(key).endsWith(failing))throw Error('quota');m.set(String(key),v)},m}};
 store.set('pmg-shell-v300',cache());store.set('pmg-api-v1',cache());store.set('otra-app-datos',cache());
 if(existing)store.set('pmg-shell-v301',cache());
 const caches={keys:async()=>[...store.keys()],open:async k=>{if(!store.has(k))store.set(k,cache());return store.get(k)},delete:async k=>store.delete(k)};
 const skipWaiting=vi.fn(async()=>{}),claim=vi.fn(async()=>{});
 const self={location:{origin:'https://local.invalid',pathname:'/sw.js'},addEventListener:(name,handler)=>handlers[name]=handler,skipWaiting,clients:{claim}};
 const fetch=vi.fn(async url=>{const bad=String(url).endsWith(failing||'###');if(bad&&failureMode==='network')throw Error('offline');return {ok:!(bad&&failureMode==='http'),redirected:bad&&failureMode==='redirect',type:'basic',headers:{get:()=>bad&&failureMode==='mime'?'text/html':/\.css$/.test(url)?'text/css':/\.html$/.test(url)?'text/html':'text/javascript'}}});
 vm.runInNewContext(code,{self,caches,fetch,URL,Request,Response,console,setTimeout,clearTimeout});
 const event=type=>{let promise;handlers[type]({waitUntil:p=>{promise=p}});return promise};
 return {event,store,fetch,skipWaiting,claim};
}
describe('instalación segura del shell offline',()=>{
 it('ante un fallo rechaza instalación, conserva shell anterior y no pide activación',async()=>{
  const f=fixture('/modules/directorio-usuarios-api.js');await expect(f.event('install')).rejects.toThrow('Precarga de shell incompleta');
  expect(f.skipWaiting).not.toHaveBeenCalled();expect(f.store.has('pmg-shell-v300')).toBe(true);expect(f.store.has('pmg-shell-v301')).toBe(false);expect(f.store.has('otra-app-datos')).toBe(true);
 });
 it.each(['network','quota','redirect','mime'])('cancela instalación al fallar %s',async mode=>{
  const f=fixture('/modules/directorio-usuarios-api.js',false,mode);await expect(f.event('install')).rejects.toThrow('Precarga de shell incompleta');
  expect(f.skipWaiting).not.toHaveBeenCalled();expect(f.store.has('pmg-shell-v300')).toBe(true);
 });
 it('una caché preexistente no se elimina si falla la precarga',async()=>{
  const f=fixture('/modules/directorio-usuarios-api.js',true);await expect(f.event('install')).rejects.toThrow();expect(f.store.has('pmg-shell-v301')).toBe(true);
 });
 it('ante precarga completa se activa y solo limpia versiones propias del shell',async()=>{
  const f=fixture();await f.event('install');expect(f.skipWaiting).toHaveBeenCalledOnce();expect(f.fetch).toHaveBeenCalledTimes(297);
  await f.event('activate');expect(f.claim).toHaveBeenCalledOnce();expect(f.store.has('pmg-shell-v300')).toBe(false);expect(f.store.has('pmg-shell-v301')).toBe(true);expect(f.store.has('pmg-api-v1')).toBe(true);expect(f.store.has('otra-app-datos')).toBe(true);
 });
});
