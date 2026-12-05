import {describe,it,expect,vi} from 'vitest';
import {responderEstadoAutomaticoWa as responder} from '../services/whatsappBotEstadoAutomatico.js';
describe('flujo real extraído de consulta de estado',()=>{
 it('requiere adaptadores explícitos y no usa conexión o transporte global',async()=>{await expect(responder('5493431234567',1,null,{})).rejects.toThrow('Adaptadores de estado incompletos')});
 it('pasa el tenant y responde solo por el puerto inyectado',async()=>{
  const query=vi.fn(async(_sql,[tid])=>({rows:[{numero_pedido:`T${tid}`,tipo_trabajo:'Agua',estado:'Abierto',fecha_creacion:null}]}));const reply=vi.fn(async()=>({ok:true}));
  await Promise.all([responder('5493431111111',1,null,{query,reply}),responder('5493432222222',2,null,{query,reply})]);
  expect(query.mock.calls[0][1][0]).toBe(1);expect(query.mock.calls[1][1][0]).toBe(2);
  expect(reply.mock.calls[0][0]).toBe('5493431111111');expect(reply.mock.calls[0][1]).toContain('T1');expect(reply.mock.calls[0][2]).toBe(1);
  expect(reply.mock.calls[1][0]).toBe('5493432222222');expect(reply.mock.calls[1][1]).toContain('T2');expect(reply.mock.calls[1][2]).toBe(2);
 });
 it('ante error de base no intenta responder ni cae a otro adaptador',async()=>{const query=vi.fn().mockRejectedValue(Error('fallo')),reply=vi.fn(),warn=vi.fn();expect(await responder('5493431111111',1,null,{query,reply,warn})).toBe(false);expect(reply).not.toHaveBeenCalled()});
 it('respuesta vacía y teléfono inválido preservan comportamiento',async()=>{const query=vi.fn(async()=>({rows:[]})),reply=vi.fn();expect(await responder('123',1,null,{query,reply})).toBe(false);expect(query).not.toHaveBeenCalled();expect(await responder('5493431111111',1,null,{query,reply})).toBe(true);expect(reply.mock.calls[0][1]).toContain('No encontramos reclamos abiertos')});
});
