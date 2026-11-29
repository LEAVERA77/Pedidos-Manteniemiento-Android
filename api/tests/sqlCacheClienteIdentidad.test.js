import {beforeEach,afterEach,describe,it,expect,vi} from 'vitest';
import {webcrypto} from 'node:crypto';
import {existsSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
const f=existsSync(resolve('../modules/gn-sql-cache-client.js'))?resolve('../modules/gn-sql-cache-client.js'):resolve('../app/src/main/assets/modules/gn-sql-cache-client.js');
const {wrapSqlExecutorWithClientCache,invalidateClientSqlCache}=await import(pathToFileURL(f).href);
let storage;
beforeEach(()=>{
 const map=new Map();storage={get length(){return map.size},key:i=>[...map.keys()][i]??null,getItem:k=>map.get(k)??null,setItem:(k,v)=>map.set(String(k),String(v)),removeItem:k=>map.delete(k)};
 vi.stubGlobal('sessionStorage',storage);vi.stubGlobal('crypto',webcrypto);invalidateClientSqlCache();
});
afterEach(()=>{invalidateClientSqlCache();vi.unstubAllGlobals()});
describe('identidad y coherencia de caché SQL cliente',()=>{
 it('no mezcla literales que difieren solo en espacios',async()=>{
  const raw=vi.fn(async q=>({rows:[{query:q}]})),exec=wrapSqlExecutorWithClientCache(raw,()=> 'usuario-1','api-a');
  const a="SELECT id FROM pedidos WHERE cliente = 'Juan  Perez'",b="SELECT id FROM pedidos WHERE cliente = 'Juan Perez'";
  expect((await exec(a)).rows[0].query).toBe(a);expect((await exec(b)).rows[0].query).toBe(b);expect(raw).toHaveBeenCalledTimes(2);
  expect((await exec(a)).rows[0].query).toBe(a);expect(raw).toHaveBeenCalledTimes(2);
 });
 it('usa contexto completo aunque dos sesiones compartan el mismo sufijo',async()=>{
  let scope='sesion-antigua-'+ 'x'.repeat(24);const raw=vi.fn(async()=>({rows:[{scope}]})),exec=wrapSqlExecutorWithClientCache(raw,()=>scope,'api-a');
  const q='SELECT nombre FROM distribuidores WHERE tenant_id = 1';
  expect((await exec(q)).rows[0].scope).toBe(scope);scope='sesion-nueva-'+ 'x'.repeat(24);
  expect((await exec(q)).rows[0].scope).toBe(scope);expect(raw).toHaveBeenCalledTimes(2);
  expect([...Array(storage.length)].map((_,i)=>storage.key(i)).every(k=>!k.includes('sesion-'))).toBe(true);
 });
 it('sin WebCrypto usa red, sin caché ni fallback de hash débil',async()=>{
  vi.stubGlobal('crypto',{});const raw=vi.fn(async()=>({rows:[{ok:true}]})),exec=wrapSqlExecutorWithClientCache(raw,()=> 'sesion','api-a');
  await exec('SELECT id FROM pedidos');await exec('SELECT id FROM pedidos');expect(raw).toHaveBeenCalledTimes(2);
 });
 it('una invalidación en vuelo impide reutilizar la consulta anterior',async()=>{
  let resolveFirst;const raw=vi.fn().mockImplementationOnce(()=>new Promise(r=>{resolveFirst=r})).mockResolvedValue({rows:[{n:2}]});
  const exec=wrapSqlExecutorWithClientCache(raw,()=> 'sesion','api-a'),q='SELECT id FROM pedidos';
  const old=exec(q);await vi.waitFor(()=>expect(resolveFirst).toBeDefined());invalidateClientSqlCache(['pedidos']);
  const fresh=await exec(q);expect(fresh.rows[0].n).toBe(2);resolveFirst({rows:[{n:1}]});await old;
  const last=await exec(q);expect(last.rows[0].n).toBe(2);expect(raw).toHaveBeenCalledTimes(2);
 });
 it('rechaza la respuesta si cambió el contexto mientras esperaba la red',async()=>{
  let scope='sesion-1',finish;const raw=vi.fn(()=>new Promise(r=>{finish=r})),exec=wrapSqlExecutorWithClientCache(raw,()=>scope,'api-a');
  const pending=exec('SELECT id FROM pedidos');await vi.waitFor(()=>expect(finish).toBeDefined());scope='sesion-2';finish({rows:[{n:1}]});
  await expect(pending).rejects.toThrow(/contexto|sesión/i);
 });
 it('no mezcla destinos ni usa caché si no se identificó el destino',async()=>{
  const first=vi.fn(async()=>({rows:[{source:'a'}]})),second=vi.fn(async()=>({rows:[{source:'b'}]}));
  const a=wrapSqlExecutorWithClientCache(first,()=> 'igual','api-a'),b=wrapSqlExecutorWithClientCache(second,()=> 'igual','api-b');
  const q='SELECT id FROM pedidos';expect((await a(q)).rows[0].source).toBe('a');expect((await b(q)).rows[0].source).toBe('b');
  const noDest=wrapSqlExecutorWithClientCache(first,()=> 'igual');await noDest(q);await noDest(q);expect(first).toHaveBeenCalledTimes(3);
 });

 it('una promesa vieja no borra el singleflight posterior a invalidación',async()=>{
  let firstDone,secondDone;const raw=vi.fn().mockImplementationOnce(()=>new Promise(r=>{firstDone=r})).mockImplementationOnce(()=>new Promise(r=>{secondDone=r}));
  const exec=wrapSqlExecutorWithClientCache(raw,()=> 'sesion','api-a'),q='SELECT id FROM pedidos';
  const old=exec(q);await vi.waitFor(()=>expect(firstDone).toBeDefined());invalidateClientSqlCache(['pedidos']);
  const fresh=exec(q);await vi.waitFor(()=>expect(secondDone).toBeDefined());firstDone({rows:[{n:1}]});await old;
  const third=exec(q);await new Promise(r=>setTimeout(r,20));expect(raw).toHaveBeenCalledTimes(2);
  secondDone({rows:[{n:2}]});expect((await fresh).rows[0].n).toBe(2);expect((await third).rows[0].n).toBe(2);
 });
 it('descarta claves heredadas v1 al invalidar',()=>{
  storage.setItem('gn_sqlc_v1:ejemplo',JSON.stringify({rowsJson:'[]'}));invalidateClientSqlCache(['pedidos']);
  expect(storage.getItem('gn_sqlc_v1:ejemplo')).toBeNull();
 });

});
