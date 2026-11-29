/** Verificación estática parcial: no cubre imports dinámicos no literales ni recursos de CDN. */
import {describe,it,expect} from 'vitest';
import {readFileSync,existsSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {init,parse} from 'es-module-lexer';
const root=fileURLToPath(new URL('../../app/src/main/assets/',import.meta.url));
const read=p=>readFileSync(path.join(root,p),'utf8');
const sw=read('sw.js'),assets=[...sw.matchAll(/j\('([^']+)'\)/g)].map(m=>m[1]);
const cached=new Set(assets);
const local=x=>x&&!/^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(x);
const strip=x=>x.split(/[?#]/)[0].replace(/^\.\//,'');

describe('cierre estático parcial del shell offline',()=>{
 it('no duplica entradas, y todos los recursos precargados existen',()=>{
  expect(assets.length).toBe(cached.size);
  expect(assets.filter(p=>!existsSync(path.join(root,p)))).toEqual([]);
 });
 it('incluye referencias locales explícitas de ambas páginas',()=>{
  const missing=[];
  for(const file of ['index.html','index.min.html']){
   const h=read(file);
   for(const m of h.matchAll(/\b(?:src|href)=["']([^"']+)["']/gi)){
    const ref=m[1];if(!local(ref))continue;const p=strip(ref).replace(/^\//,'');if(p&&!cached.has(p))missing.push(`${file}: ${p}`);
   }
  }
  expect(missing).toEqual([]);
 });
 it('incluye dependencias JS locales estáticas e imports literales de los módulos precargados',async()=>{
  await init;const visited=new Set(),missing=new Set(),absent=new Set();
  const todo=[...cached].filter(p=>/\.m?js$/i.test(p));
  while(todo.length){
   const f=strip(todo.pop());if(visited.has(f))continue;visited.add(f);
   if(!existsSync(path.join(root,f))){absent.add(f);continue}
   if(!cached.has(f))missing.add(f);
   const [imports]=parse(read(f));
   for(const i of imports){
    if(!i.n||!i.n.startsWith('.'))continue;
    const dep=path.posix.normalize(path.posix.join(path.posix.dirname(f),strip(i.n)));
    if(dep.startsWith('../'))throw Error('Import fuera del shell');
    todo.push(dep);
   }
  }
  expect([...absent]).toEqual([]);expect([...missing]).toEqual([]);
 });
});
