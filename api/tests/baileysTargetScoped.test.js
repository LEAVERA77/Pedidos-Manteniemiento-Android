import {describe,it,expect,vi} from 'vitest';
vi.mock('../db/neon.js',()=>({query:()=>{throw Error('global prohibido')},rawQuery:()=>{throw Error('global prohibido')},withTransaction:()=>{throw Error('global prohibido')}}));
import {createScopedBaileysTargetResolver as create} from '../staging/baileysTargetScoped.js';
describe('resolución tenant con adaptadores explícitos',()=>{
 it('requiere ambos adaptadores sin fallback',()=>{expect(()=>create({queryTenant:vi.fn()})).toThrow('BAILEYS_TARGET_ADAPTADORES_REQUERIDOS');expect(()=>create({resolveBusiness:vi.fn()})).toThrow('BAILEYS_TARGET_ADAPTADORES_REQUERIDOS')});
 it('resuelve dos entidades con datos inyectados, sin pool global',async()=>{
  const queryTenant=vi.fn(async(_sql,[id])=>({rows:[{id,nombre:'entidad '+id,tipo:'cooperativa_agua',activo:true}]}));
  const resolveBusiness=vi.fn(async()=>({activeBusinessType:'agua'}));const run=create({queryTenant,resolveBusiness});
  const [a,b]=await Promise.all([run(1),run(2)]);expect(a.tenantId).toBe(1);expect(b.tenantId).toBe(2);expect(queryTenant.mock.calls.map(x=>x[1][0])).toEqual([1,2]);expect(resolveBusiness).toHaveBeenCalledTimes(2);
 });
 it('rechaza tenant distinto o inactivo',async()=>{for(const row of [{id:2,tipo:'cooperativa_agua',activo:true},{id:1,tipo:'cooperativa_agua',activo:false}]){const run=create({queryTenant:async()=>({rows:[row]}),resolveBusiness:vi.fn()});await expect(run(1)).rejects.toThrow()}});
});
