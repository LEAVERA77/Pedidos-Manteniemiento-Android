import {describe,it,expect} from 'vitest';
import {crearDirectorioUsuariosApi} from '../../app/src/main/assets/modules/directorio-usuarios-api.js';
function setup() {
 let contexto={usuario:1,tenant:1,token:'token-A'}, cache=[{id:777}], calls=0;
 let solicitar=async()=>[{id:1,rol:'TECNICO'}];
 const api=crearDirectorioUsuariosApi({contexto:()=>contexto,asegurarToken:async()=>{},solicitar:t=>{calls++;return solicitar(t)},aplicar:r=>cache=r,vaciar:()=>{cache=null},normalizarRol:r=>String(r).toLowerCase()});
 return {api,get cache(){return cache},get calls(){return calls},set contexto(c){contexto=c},set solicitar(fn){solicitar=fn}};
}
describe('caché del directorio opt-in',()=>{
 it('consulta API y normaliza roles',async()=>{const s=setup();expect(await s.api.refrescar()).toBe(true);expect(s.cache).toEqual([{id:1,rol:'tecnico'}]);expect(s.calls).toBe(1)});
 it('sin token falla sin solicitud y limpia caché',async()=>{const s=setup();s.contexto={usuario:1,tenant:1,token:''};await expect(s.api.refrescar()).rejects.toThrow();expect(s.cache).toBeNull();expect(s.calls).toBe(0)});
 it('no hace fallback SQL cuando falla API',async()=>{const s=setup();s.solicitar=async()=>{throw Error('503')};await expect(s.api.refrescar()).rejects.toThrow();expect(s.cache).toBeNull()});
 it('ante fallo posterior limpia la caché de la misma sesión',async()=>{const s=setup();await s.api.refrescar();expect(s.cache).not.toBeNull();s.solicitar=async()=>{throw Error('401')};await expect(s.api.refrescar()).rejects.toThrow();expect(s.cache).toBeNull()});
 it('fallo de petición anterior no borra resultado más nuevo',async()=>{const s=setup();let reject;s.solicitar=()=>new Promise((_r,rej)=>{reject=rej});const old=s.api.refrescar();await Promise.resolve();s.solicitar=async()=>[{id:2,rol:'ADMIN'}];await s.api.refrescar();reject(Error('503'));await expect(old).rejects.toThrow();expect(s.cache).toEqual([{id:2,rol:'admin'}])});
 it('cambio de tenant o JWT descarta respuesta en vuelo',async()=>{for(const contexto of [{usuario:1,tenant:2,token:'token-A'},{usuario:1,tenant:1,token:'token-B'}]){const s=setup();let resolve;s.solicitar=()=>new Promise(r=>{resolve=r});const p=s.api.refrescar();await Promise.resolve();s.contexto=contexto;resolve([{id:1}]);expect(await p).toBe(false);expect(s.cache).toBeNull()}});
 it('invalidar impide que vuelva una respuesta anterior incluso si se vuelve a la misma sesión',async()=>{const s=setup();let resolve;s.solicitar=()=>new Promise(r=>{resolve=r});const p=s.api.refrescar();await Promise.resolve();s.api.invalidar();resolve([{id:1}]);expect(await p).toBe(false);expect(s.cache).toBeNull()});
 it('la respuesta más reciente prevalece si llegan fuera de orden',async()=>{const s=setup();let resolve;s.solicitar=()=>new Promise(r=>{resolve=r});const old=s.api.refrescar();await Promise.resolve();s.solicitar=async()=>[{id:2,rol:'ADMIN'}];await s.api.refrescar();resolve([{id:1}]);expect(await old).toBe(false);expect(s.cache).toEqual([{id:2,rol:'admin'}])});
});
