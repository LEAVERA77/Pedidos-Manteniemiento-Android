import {describe,it,expect,vi} from 'vitest';
import {createIsolatedLabService as create} from '../staging/baileysIsolatedService.js';
function fixture(){
 const pools={runtimeDb:{query:vi.fn(),transaction:vi.fn()},close:vi.fn(async()=>{}),assertGatewayAuthDenied:vi.fn(async()=>true)};
 const runtime={start:vi.fn(async id=>({id})),stop:vi.fn(async()=>{}),status:vi.fn(()=>({status:'simulado'}))};
 const dependencies={managerDependencies:{acquireLease:vi.fn(),makeSocket:vi.fn(),makeQr:vi.fn()},extractText:vi.fn(),isStop:vi.fn(),buildPayload:vi.fn(),handleBot:vi.fn()};
 return {pools,runtime,opts:{openPools:vi.fn(async()=>pools),createRuntime:vi.fn(()=>runtime),makeLabDependencies:vi.fn(async()=>dependencies),keys:{guard:'ficticia',auth:'ficticia'}}};
}
describe('composición aislada de laboratorio',()=>{
 it('inyecta db, adaptadores y claves, detiene tenants y cierra pools',async()=>{const f=fixture(),service=await create(f.opts);expect(f.opts.createRuntime.mock.calls[0][0].db).toBe(f.pools.runtimeDb);await Promise.all([service.start(1),service.start(2)]);expect(service.status(1)).toEqual({status:'simulado'});await service.close();expect(f.runtime.stop).toHaveBeenCalledTimes(2);expect(f.pools.close).toHaveBeenCalledOnce();await expect(service.start(1)).rejects.toThrow('LAB_CERRADO')});
 it('cierra el pool cuando no se verifica gateway o falla inicialización',async()=>{for(const change of [f=>f.pools.assertGatewayAuthDenied.mockResolvedValue(false),f=>f.opts.makeLabDependencies.mockRejectedValue(Error('no')),f=>f.opts.createRuntime.mockImplementation(()=>{throw Error('no')})]){const f=fixture();change(f);await expect(create(f.opts)).rejects.toThrow('LAB_INICIALIZACION_FALLIDA');expect(f.pools.close).toHaveBeenCalledOnce()}});
 it('espera al arranque en curso antes de detener, y close es idempotente',async()=>{const f=fixture();let resolve;f.runtime.start.mockImplementation(()=>new Promise(r=>{resolve=r}));const s=await create(f.opts);const start=s.start(1);await Promise.resolve();const c=s.close();const c2=s.close();expect(c).toBe(c2);expect(f.runtime.stop).not.toHaveBeenCalled();await expect(s.start(2)).rejects.toThrow('LAB_CERRADO');resolve();await start;await c;expect(f.runtime.stop).toHaveBeenCalledWith(1);expect(f.pools.close).toHaveBeenCalledOnce()});
 it('no oculta errores de stop ni deja de cerrar pools',async()=>{const f=fixture();f.runtime.stop.mockRejectedValue(Error('fallo'));const s=await create(f.opts);await s.start(1);await expect(s.close()).rejects.toThrow('LAB_CIERRE_INCOMPLETO');expect(f.pools.close).toHaveBeenCalledOnce()});
 it('intenta detener incluso tras un arranque rechazado',async()=>{const f=fixture();f.runtime.start.mockRejectedValue(Error('fallo'));const s=await create(f.opts);await expect(s.start(1)).rejects.toThrow();await s.close();expect(f.runtime.stop).toHaveBeenCalledWith(1)});
});
