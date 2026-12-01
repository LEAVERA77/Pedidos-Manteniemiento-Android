import {describe,it,expect,vi} from 'vitest';
import {createBaileysGuard} from '../services/baileysGuard.js';
function fixture(){
 let clock=100000;const events=[];const sock={readMessages:vi.fn(async()=>events.push(['read',clock])),sendPresenceUpdate:vi.fn(async state=>events.push([state,clock])),sendMessage:vi.fn(async()=>{events.push(['send',clock]);return {id:'ok'}})};
 const deps={checkAndReserve:vi.fn(async()=>({allowed:true})),checkBeforeSend:vi.fn(async()=>({allowed:true})),isReplyWindowOpen:vi.fn(async()=>true),assertLease:vi.fn(async()=>{}),sleep:vi.fn(async ms=>{clock+=ms}),now:()=>clock,random:()=>0};
 const guard=createBaileysGuard(deps),job=(tenantId=1)=>({tenantId,jid:'5493436980000@s.whatsapp.net',text:'Hola',getSocket:()=>sock,messageKey:{id:'a'}});
 return {guard,job,sock,deps,events};
}
describe('cola Baileys aislada, aún sin integración',()=>{
 it('serializa mensajes por tenant, lectura antes de respuesta y pausa mínima entre intentos',async()=>{
  const {guard,job,events}=fixture();expect((await Promise.all([guard.enqueue(job()),guard.enqueue(job())])).every(x=>x.ok)).toBe(true);
  const sends=events.filter(x=>x[0]==='send');expect(sends).toHaveLength(2);expect(sends[1][1]-sends[0][1]).toBeGreaterThanOrEqual(2500);
  expect(events.map(x=>x[0])).toEqual(['read','composing','send','paused','read','composing','send','paused']);
 });
 it('rechaza destinatarios que no son conversaciones privadas y no envía fuera de ventana',async()=>{
  const {guard,job,sock,deps}=fixture();expect((await guard.enqueue({...job(),jid:'1234567890@g.us'})).error).toBe('invalid_params');
  deps.isReplyWindowOpen.mockResolvedValue(false);expect((await guard.enqueue(job())).error).toBe('outside_reply_window_or_muted');expect(sock.sendMessage).not.toHaveBeenCalled();
 });
 it('revalida permiso después de escribir y no envía si la cuota falla',async()=>{
  const {guard,job,sock,deps}=fixture();deps.isReplyWindowOpen.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
  expect((await guard.enqueue(job())).ok).toBe(false);expect(sock.sendMessage).not.toHaveBeenCalled();
  deps.isReplyWindowOpen.mockResolvedValue(true);deps.checkAndReserve.mockRejectedValue(Error('DB caída'));
  expect((await guard.enqueue(job())).error).toBe('guard_unavailable');expect(sock.sendMessage).not.toHaveBeenCalled();
 });
 it('espera espaciado durable solo antes de reservar, revalida lease y no reintenta el envío',async()=>{
  const {guard,job,sock,deps}=fixture();
  deps.checkAndReserve.mockResolvedValueOnce({allowed:false,error:'spacing_wait',retry_after_ms:5000}).mockResolvedValueOnce({allowed:true});
  expect((await guard.enqueue(job())).ok).toBe(true);
  expect(deps.sleep).toHaveBeenCalledWith(5000);expect(deps.checkAndReserve).toHaveBeenCalledTimes(2);
  expect(deps.assertLease.mock.calls.length).toBeGreaterThanOrEqual(4);expect(sock.sendMessage).toHaveBeenCalledTimes(1);
 });
 it('falla cerrado con tiempos de espaciado sospechosos y sin enviar',async()=>{
  const {guard,job,sock,deps}=fixture();deps.checkAndReserve.mockResolvedValue({allowed:false,error:'spacing_wait',retry_after_ms:6001});
  expect((await guard.enqueue(job())).error).toBe('spacing_unavailable');expect(sock.sendMessage).not.toHaveBeenCalled();
 });
 it('no envía si seguridad, ventana o lease cambian después de reservar',async()=>{
  const {guard,job,sock,deps}=fixture();deps.checkBeforeSend.mockResolvedValueOnce({allowed:false,error:'contact_opted_out'});
  expect((await guard.enqueue(job())).error).toBe('contact_opted_out');expect(sock.sendMessage).not.toHaveBeenCalled();
  deps.checkBeforeSend.mockResolvedValue({allowed:true});deps.isReplyWindowOpen.mockReset().mockResolvedValueOnce(true).mockResolvedValueOnce(true).mockResolvedValueOnce(false);
  expect((await guard.enqueue(job())).error).toBe('outside_reply_window_or_muted');expect(sock.sendMessage).not.toHaveBeenCalled();
 });
 it('un fallo durante sendMessage produce resultado incierto, no reintenta',async()=>{
  const {guard,job,sock}=fixture();sock.sendMessage.mockRejectedValue(Error('red'));
  expect(await guard.enqueue(job())).toMatchObject({ok:false,deliveryUnknown:true});expect(sock.sendMessage).toHaveBeenCalledTimes(1);
 });
 it('no acepta continuación con socket reemplazado durante espera',async()=>{
  const {guard,job,sock}=fixture();let calls=0;const task={...job(),getSocket:()=>++calls===1?sock:null};
  expect((await guard.enqueue(task)).error).toBe('socket_changed');expect(sock.sendMessage).not.toHaveBeenCalled();
 });
});


describe('outbox en cola experimental',()=>{
 function setup(){
  const p={jid:'5493436980000@s.whatsapp.net',eventId:'id',responseIndex:0,text:'respuesta',inboundAt:1700000000000};
  const calls=[];const sock={readMessages:vi.fn(async()=>{}),sendPresenceUpdate:vi.fn(async()=>{}),sendMessage:vi.fn(async()=>{calls.push('network');return {id:'ok'}})};
  const deps={checkAndReserve:vi.fn(async()=>({allowed:true})),checkBeforeSend:vi.fn(async()=>({allowed:true})),isReplyWindowOpen:vi.fn(async()=>true),assertLease:vi.fn(async()=>{}),sleep:async()=>{},random:()=>0,
   prepareReply:vi.fn(async()=>{calls.push('prepare');return {created:true,state:'prepared',id:'id'}}),
   beginReply:vi.fn(async()=>{calls.push('begin');return {started:true,payload:p,attemptToken:'token'}}),
   markReplyReturned:vi.fn(async()=>{calls.push('mark')})};
  const job={tenantId:1,jid:p.jid,text:p.text,inboundAt:p.inboundAt,responseIndex:0,messageKey:{id:p.eventId},getSocket:()=>sock};
  return {guard:createBaileysGuard(deps),job,sock,deps,calls};
 }
 it('prepara e inicia antes de la red y registra el retorno después',async()=>{
  const f=setup();expect((await f.guard.enqueue(f.job)).ok).toBe(true);
  expect(f.calls).toEqual(['prepare','begin','network','mark']);expect(f.deps.markReplyReturned).toHaveBeenCalledWith({tenantId:1,id:'id',attemptToken:'token'});
 });
 it('si ya existía una preparación no intenta reenvío automático',async()=>{
  const f=setup();f.deps.prepareReply.mockResolvedValue({created:false,state:'prepared',id:'id'});
  expect((await f.guard.enqueue(f.job)).error).toBe('duplicate_or_unresolved_delivery');expect(f.sock.sendMessage).not.toHaveBeenCalled();expect(f.deps.beginReply).not.toHaveBeenCalled();
 });
 it('si STOP aparece tras iniciar, no envía y no marca retorno',async()=>{
  const f=setup();f.deps.checkBeforeSend.mockResolvedValueOnce({allowed:true}).mockResolvedValueOnce({allowed:false,error:'contact_opted_out'});
  expect((await f.guard.enqueue(f.job)).error).toBe('contact_opted_out');expect(f.calls).toEqual(['prepare','begin']);expect(f.sock.sendMessage).not.toHaveBeenCalled();
 });
 it('payload distinto, errores de BD o confirmación fallida no hacen un segundo envío',async()=>{
  let f=setup();f.deps.beginReply.mockResolvedValue({started:true,payload:{jid:f.job.jid,text:'OTRO'},attemptToken:'token'});
  expect((await f.guard.enqueue(f.job)).error).toBe('guard_unavailable');expect(f.sock.sendMessage).not.toHaveBeenCalled();
  f=setup();f.deps.prepareReply.mockRejectedValue(Error('db'));
  expect((await f.guard.enqueue(f.job)).error).toBe('guard_unavailable');expect(f.sock.sendMessage).not.toHaveBeenCalled();
  f=setup();f.deps.markReplyReturned.mockRejectedValue(Error('db'));
  expect(await f.guard.enqueue(f.job)).toMatchObject({ok:false,error:'delivery_unknown',deliveryUnknown:true});expect(f.sock.sendMessage).toHaveBeenCalledTimes(1);
 });
 it('no prepara ni envía trabajo inválido o más allá de la capacidad',async()=>{
  let release;const gate=new Promise(r=>{release=r}),f=setup();
  f.deps.beginReply.mockImplementation(async()=>{await gate;return {started:false}});
  const bounded=createBaileysGuard({...f.deps,maxQueue:1});
  expect((await bounded.enqueue({...f.job,responseIndex:8})).error).toBe('invalid_params');
  expect(f.deps.prepareReply).not.toHaveBeenCalled();
  const first=bounded.enqueue(f.job);await vi.waitFor(()=>expect(f.deps.beginReply).toHaveBeenCalledOnce());
  expect((await bounded.enqueue({...f.job,messageKey:{id:'otro'}})).error).toBe('queue_full');
  expect(f.deps.prepareReply).toHaveBeenCalledOnce();release();await first;
 });
 it('congela mensaje y texto mientras espera preparación',async()=>{
  let release;const gate=new Promise(r=>{release=r}),f=setup();
  f.deps.prepareReply.mockImplementation(async()=>{await gate;return {created:true,state:'prepared',id:'id'}});
  const pending=f.guard.enqueue(f.job);f.job.text='alterado';f.job.messageKey.id='otro';release();
  expect((await pending).ok).toBe(true);expect(f.sock.sendMessage).toHaveBeenCalledWith('5493436980000@s.whatsapp.net',{text:'respuesta'});
  expect(f.deps.prepareReply.mock.calls[0][0].messageKey.id).toBe('id');
 });
 it('exige las tres funciones y excluye combinar outbox con el libro anterior',()=>{
  const base={checkAndReserve:async()=>{},checkBeforeSend:async()=>{},isReplyWindowOpen:async()=>{},assertLease:async()=>{}};
  expect(()=>createBaileysGuard({...base,prepareReply:async()=>{}})).toThrow(/verificadores/);
  expect(()=>createBaileysGuard({...base,prepareReply:async()=>{},beginReply:async()=>{},markReplyReturned:async()=>{},claimDelivery:async()=>{},markTransportReturned:async()=>{}})).toThrow(/verificadores/);
 });
});
