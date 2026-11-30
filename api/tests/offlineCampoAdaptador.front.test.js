import {describe,it,expect} from 'vitest';
import {crearAdaptadorCampo,MARCA_IDB_CAMPO_V2} from '../../app/src/main/assets/modules/offline-trabajo-campo-adaptador.js';
import {COLA_CAMPO_KEY} from '../../app/src/main/assets/modules/offline-trabajo-campo-cola.js';
import {COLA_CAMPO_V2_KEY} from '../../app/src/main/assets/modules/offline-trabajo-campo-v2.js';
const ctx={usuario_id:7,tenant_id:1,business_type:'electricidad'};
const storage=()=>{const m=new Map();return {getItem:k=>m.has(k)?m.get(k):null,setItem:(k,v)=>m.set(k,v)}};
const item=(pid=10)=>({tipo:'TRABAJO_CAMPO',usuario_id:7,tenant_id:1,business_type:'electricidad',pedido_id:pid,operacion_id:'987fbc97-4bed-4078-8f07-9141ba07c9f3',congelado:true,base:{},copia_pedido:{id:pid},eventos:[{tipo:'avance',fecha:'2026-01-01T00:00:00Z',avance:10}]});
describe('adaptador de UI para campo experimental',()=>{
 it('modo antiguo sin marca no abre IndexedDB',async()=>{
  const s=storage();let opens=0;const a=crearAdaptadorCampo({storage:s,abrir:()=>{opens++;throw Error('no disponible')}});
  expect(a.anteriores()).toEqual([]);expect(await a.lista(ctx)).toEqual([]);expect(await a.mezclar([],ctx)).toEqual([]);expect(a.bloqueada()).toBe(false);expect(opens).toBe(0);
 });
 it('leer pendientes sin contexto no los modifica ni abre IndexedDB',()=>{
  for(const key of [COLA_CAMPO_KEY,COLA_CAMPO_V2_KEY]){
   const s=storage(),op=item(),raw=JSON.stringify([op]);s.setItem(key,raw);let opens=0;
   const a=crearAdaptadorCampo({storage:s,abrir:()=>{opens++;throw Error('no disponible')}});
   expect(a.anteriores()).toEqual([op]);expect(s.getItem(key)).toBe(raw);expect(opens).toBe(0);
  }
 });
 it('una cola anterior ilegible bloquea la lectura y conserva los bytes',()=>{
  const s=storage(),raw='{corrupto';s.setItem(COLA_CAMPO_KEY,raw);
  const a=crearAdaptadorCampo({storage:s});expect(()=>a.anteriores()).toThrow(/no se modificó/);expect(s.getItem(COLA_CAMPO_KEY)).toBe(raw);
 });
 it('marca existente fuerza pausa y permite listar operaciones conservadas',async()=>{
  const s=storage();s.setItem(MARCA_IDB_CAMPO_V2,'1');const op=item();const a=crearAdaptadorCampo({storage:s,abrir:async()=>({list:async()=>[op]})});
  expect(a.bloqueada()).toBe(true);expect(await a.diario(ctx,10)).toEqual(op);
  await expect(a.agregar(ctx,{id:10},{})).rejects.toThrow(/revisión/);
  let network=0;const r=await a.sincronizar(ctx,{token:'x',apiUrl:x=>x,fetchFn:async()=>{network++}});
  expect(r.confirmados).toBe(0);expect(r.errores).toHaveLength(1);expect(network).toBe(0);expect(s.getItem(MARCA_IDB_CAMPO_V2)).toBe('1');
 });
 it('no oculta conflictos entre operaciones antiguas e IndexedDB ni las modifica',async()=>{
  const s=storage(),op=item(),legacy=JSON.stringify([op]);s.setItem(COLA_CAMPO_KEY,legacy);s.setItem(MARCA_IDB_CAMPO_V2,'1');
  const a=crearAdaptadorCampo({storage:s,abrir:async()=>({list:async()=>[op]})});
  await expect(a.diario(ctx,10)).rejects.toThrow(/varios trabajos/);
  await expect(a.mezclar([],ctx)).rejects.toThrow(/versiones distintas/);expect(s.getItem(COLA_CAMPO_KEY)).toBe(legacy);
 });
 it('no envía automáticamente un diario v2 previo con el modo apagado',async()=>{
  const s=storage(),raw=JSON.stringify([item()]);s.setItem(COLA_CAMPO_V2_KEY,raw);const a=crearAdaptadorCampo({storage:s});let network=0;
  const r=await a.sincronizar(ctx,{token:'x',apiUrl:x=>x,fetchFn:async()=>{network++}});expect(r.errores).toHaveLength(1);expect(network).toBe(0);expect(s.getItem(COLA_CAMPO_V2_KEY)).toBe(raw);
 });
 it('fallo de almacenamiento e IDB no produce fallback a legacy',async()=>{
  const s=storage();s.setItem=()=>{throw Error('sin espacio')};let opens=0;
  const a=crearAdaptadorCampo({experimental:true,storage:s,abrir:()=>{opens++;throw Error('no disponible')}});
  await expect(a.agregar(ctx,{id:10},{tipo:'inicio'})).rejects.toThrow(/almacenamiento/);expect(opens).toBe(0);
  const s2=storage();const b=crearAdaptadorCampo({experimental:true,storage:s2,abrir:()=>{throw Error('IndexedDB no disponible')}});
  await expect(b.agregar(ctx,{id:10},{tipo:'inicio'})).rejects.toThrow(/IndexedDB/);expect(s2.getItem(MARCA_IDB_CAMPO_V2)).toBe('1');expect(s2.getItem(COLA_CAMPO_KEY)).toBe(null);
 });
});
