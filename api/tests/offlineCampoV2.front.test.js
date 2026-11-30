import {describe,it,expect} from 'vitest';
import {agregarTrabajoCampoV2,leerColaCampoV2,sincronizarTrabajosCampoV2,COLA_CAMPO_V2_KEY} from '../../app/src/main/assets/modules/offline-trabajo-campo-v2.js';
import {COLA_CAMPO_KEY,leerColaCampo} from '../../app/src/main/assets/modules/offline-trabajo-campo-cola.js';
const storage=()=>{const m=new Map();return {getItem:k=>m.has(k)?m.get(k):null,setItem:(k,v)=>m.set(k,v)}};
const ctx={usuario_id:7,tenant_id:1,business_type:'electricidad'},id='987fbc97-4bed-4078-8f07-9141ba07c9f3';
const now=Date.now(),fecha=new Date(now).toISOString();
const p={id:10,tai:7,es:'Asignado',av:0,la:-31.3,ln:-60.1,np:'P-10',fasi:'2026-01-01T00:00:00.000Z',fa:null,fotos:[]};
const gps={lat:-31.3,lng:-60.1,accuracy:100,timestamp:now-1000,fuente:'gps'};
const campos={trabajo_realizado:'Reparado',tecnico_cierre:'Técnico',foto_cierre:null,firma_cliente:null,checklist_seguridad:'{}'};
const save=(s,p,e)=>agregarTrabajoCampoV2(ctx,p,e,{storage:s,nuevoId:()=>id,ahora:now});
const iniciar=s=>save(s,p,{tipo:'inicio',fecha,gps});
const close=(s,p,g=gps)=>save(s,p,{tipo:'cierre',fecha,campos,gps:g});
describe('cliente GPS v2 experimental con almacenamiento separado',()=>{
 it('inicio y cierre validan GPS por separado, sin cambiar cola ante fallo',()=>{
  const s=storage(),started=iniciar(s);const antes=s.getItem(COLA_CAMPO_V2_KEY);
  expect(()=>close(s,started,null)).toThrow();expect(s.getItem(COLA_CAMPO_V2_KEY)).toBe(antes);
  expect(()=>close(s,started,{...gps,lat:gps.lat+.002})).toThrow(/100 m/);expect(s.getItem(COLA_CAMPO_V2_KEY)).toBe(antes);
  expect(()=>close(s,started,{...gps,accuracy:101})).toThrow();
  const done=close(s,started,{...gps,lat:gps.lat+.0008});expect(done.es).toBe('Cerrado');
  expect(leerColaCampo(s)).toEqual([]);expect(leerColaCampoV2(s)[0].eventos).toHaveLength(2);
 });
 it('no necesita configuración legacy y rechaza GPS inicial inválido',()=>{
  const s=storage();expect(()=>save(s,p,{tipo:'inicio',fecha,gps:{...gps,accuracy:101}})).toThrow();expect(leerColaCampoV2(s)).toEqual([]);
  expect(iniciar(s).es).toBe('En ejecución');
 });
 it('no convierte ni elimina diarios legacy, incluso congelados o de otro usuario',()=>{
  for(const congelado of [false,true]){const s=storage();const old=[{tipo:'TRABAJO_CAMPO',tenant_id:1,usuario_id:8,business_type:'electricidad',pedido_id:10,operacion_id:id,congelado,eventos:[]}];s.setItem(COLA_CAMPO_KEY,JSON.stringify(old));const before=s.getItem(COLA_CAMPO_KEY);
   expect(()=>iniciar(s)).toThrow(/anterior/);expect(s.getItem(COLA_CAMPO_KEY)).toBe(before);expect(leerColaCampoV2(s)).toEqual([]);
  }
 });
 it('sin endpoint nuevo o sin acuse explícito v2 conserva el diario congelado sin fallback',async()=>{
  const s=storage();iniciar(s);let urls=[];
  const o={storage:s,token:'x',apiUrl:x=>x,fetchFn:async u=>{urls.push(u);return new Response('{}',{status:404})}};
  expect((await sincronizarTrabajosCampoV2(ctx,o)).errores).toHaveLength(1);
  const before=s.getItem(COLA_CAMPO_V2_KEY);expect(leerColaCampoV2(s)[0].congelado).toBe(true);
  o.fetchFn=async u=>{urls.push(u);return new Response(JSON.stringify({ok:true,pedido_id:10,operacion_id:id}),{status:200})};
  expect((await sincronizarTrabajosCampoV2(ctx,o)).errores).toHaveLength(1);expect(s.getItem(COLA_CAMPO_V2_KEY)).toBe(before);
  expect(urls.every(x=>x==='/api/pedidos/10/trabajo-offline-gps100-v2')).toBe(true);
 });
 it('un reintento conserva exactamente el cuerpo y borra solo tras acuse v2 correspondiente',async()=>{
  const s=storage();const started=iniciar(s);close(s,started);const bodies=[];
  const o={storage:s,token:'x',apiUrl:x=>x,fetchFn:async (_u,opt)=>{bodies.push(opt.body);if(bodies.length===1)throw Error('respuesta perdida');return new Response(JSON.stringify({ok:true,pedido_id:10,operacion_id:id,geo_version:2,repetida:true}),{status:200})}};
  expect((await sincronizarTrabajosCampoV2(ctx,o)).errores).toHaveLength(1);expect((await sincronizarTrabajosCampoV2(ctx,o)).confirmados).toBe(1);
  expect(bodies[0]).toBe(bodies[1]);expect(JSON.parse(bodies[0]).geo_version).toBe(2);expect(leerColaCampoV2(s)).toEqual([]);
 });
 it('bloquea cambios de usuario, errores de almacenamiento y conflictos con una cola legacy agregada después',async()=>{
  const s=storage();iniciar(s);let calls=0;
  const o={storage:s,token:'x',apiUrl:x=>x,fetchFn:async()=>{calls++;return new Response('{}')}};
  expect((await sincronizarTrabajosCampoV2({...ctx,usuario_id:8},o)).confirmados).toBe(0);expect(calls).toBe(0);
  s.setItem(COLA_CAMPO_KEY,JSON.stringify([{tenant_id:1,pedido_id:10}]));const before=s.getItem(COLA_CAMPO_V2_KEY);
  expect((await sincronizarTrabajosCampoV2(ctx,o)).errores).toHaveLength(1);expect(calls).toBe(0);expect(s.getItem(COLA_CAMPO_V2_KEY)).toBe(before);
  const full=storage();full.setItem=()=>{throw Error('quota')};expect(()=>iniciar(full)).toThrow(/espacio/);
 });
});
