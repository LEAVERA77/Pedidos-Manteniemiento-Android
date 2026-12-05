import {describe,it,expect,vi} from 'vitest';
import {createIsolatedStatusResponder as create} from '../staging/baileysEstadoAislado.js';
describe('estado aislado de laboratorio',()=>{
 it('rechaza falta de adaptadores y contexto antes de consultar',async()=>{
  expect(()=>create()).toThrow('ESTADO_DB_REQUERIDA');const query=vi.fn();const run=create({query});
  for(const input of [{tenantId:0,senderDigits:'5493431111111',sendReply:vi.fn()},{tenantId:1,senderDigits:'549343 1111111',sendReply:vi.fn()},{tenantId:1,senderDigits:'5493431111111'}])await expect(run(input)).rejects.toThrow('ESTADO_CONTEXTO_INVALIDO');
  expect(query).not.toHaveBeenCalled();
 });
 it('consulta por tenant y dígitos completos, sin coincidencia por sufijo',async()=>{
  const query=vi.fn(async(_sql,[tenant])=>({rows:[{numero_pedido:`T${tenant}`,tipo_trabajo:'Agua',estado:'Abierto'}]}));const run=create({query});const a=vi.fn(async()=>({ok:true})),b=vi.fn(async()=>({ok:true}));
  await Promise.all([run({tenantId:1,senderDigits:'5493431111111',sendReply:a}),run({tenantId:2,senderDigits:'5493432222222',sendReply:b})]);
  expect(query.mock.calls[0][0]).toContain('=$2');expect(query.mock.calls[0][0]).not.toMatch(/\bLIKE\b/i);
  expect(query.mock.calls[0][1]).toEqual([1,'5493431111111']);expect(query.mock.calls[1][1]).toEqual([2,'5493432222222']);
  expect(a.mock.calls[0][0]).toMatchObject({tenantId:1,toDigits:'5493431111111'});expect(a.mock.calls[0][0].bodyText).toContain('T1');
  expect(b.mock.calls[0][0]).toMatchObject({tenantId:2,toDigits:'5493432222222'});expect(b.mock.calls[0][0].bodyText).toContain('T2');
 });
 it('descarta un número distinto con los mismos últimos diez en la simulación',async()=>{
  const data=[{tenant_id:1,telefono_contacto:'5493431111111',numero_pedido:'propio',estado:'Abierto'},
   {tenant_id:1,telefono_contacto:'12343431111111',numero_pedido:'colision',estado:'Abierto'},
   {tenant_id:2,telefono_contacto:'5493431111111',numero_pedido:'otro tenant',estado:'Abierto'}];
  const query=vi.fn(async(_sql,[tid,phone])=>({rows:data.filter(x=>x.tenant_id===tid&&x.telefono_contacto===phone)}));
  const sendReply=vi.fn(async()=>({ok:true}));await create({query})({tenantId:1,senderDigits:'5493431111111',sendReply});
  const text=sendReply.mock.calls[0][0].bodyText;expect(text).toContain('propio');expect(text).not.toContain('colision');expect(text).not.toContain('otro tenant');
 });
 it('falla cerrado ante error o respuesta ambigua sin fallback',async()=>{
  const sendReply=vi.fn(async()=>({ok:true})),query=vi.fn().mockRejectedValue(Error('detalle privado'));const run=create({query});
  await expect(run({tenantId:1,senderDigits:'5493431111111',sendReply})).rejects.toThrow('ESTADO_CONSULTA_FALLIDA');expect(sendReply).not.toHaveBeenCalled();
  query.mockResolvedValue({rows:[]});sendReply.mockResolvedValue({ok:false});await expect(run({tenantId:1,senderDigits:'5493431111111',sendReply})).rejects.toThrow('ESTADO_RESPUESTA_FALLIDA');
 });
});
