/** Prototipo de integración, no habilitar en producción sin resolver clientes antiguos,
 * concurrencia entre pestañas y recuperación de diarios legacy. No garantiza durabilidad. */
import { COLA_CAMPO_KEY, leerColaCampo, guardarDiarioCampo, congelarDiarioCampo, confirmarDiarioCampo } from './offline-trabajo-campo-cola.js';
import { nuevoDiarioCampo, agregarEventoCampo } from './offline-trabajo-campo-core.js';
import { proyectarDiarioCampo } from './offline-trabajo-campo-runtime.js';
import { validarCapturaGeocerca100 } from './offline-geocerca-100.js';

export const COLA_CAMPO_V2_KEY='pmg_trabajo_campo_queue_gps100_v2';
// La clave separada impide que versiones anteriores envíen estos diarios a la ruta antigua.
function storageV2(storage) {
  return { getItem:k=>storage.getItem(k===COLA_CAMPO_KEY?COLA_CAMPO_V2_KEY:k),
    setItem:(k,v)=>storage.setItem(k===COLA_CAMPO_KEY?COLA_CAMPO_V2_KEY:k,v) };
}
const contextoValido=c=>Number.isSafeInteger(c?.usuario_id)&&c.usuario_id>0&&Number.isSafeInteger(c?.tenant_id)&&c.tenant_id>0&&['electricidad','agua','municipio'].includes(c.business_type);
const mismoPedido=(d,c,p)=>d.tenant_id===c.tenant_id&&Number(d.pedido_id)===Number(p);
const coincide=(d,c,p)=>d.usuario_id===c.usuario_id&&d.tenant_id===c.tenant_id&&d.business_type===c.business_type&&Number(d.pedido_id)===Number(p);
function idSeguro() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  if (!globalThis.crypto?.getRandomValues) throw new Error('No hay generador seguro de identificadores.');
  const b=globalThis.crypto.getRandomValues(new Uint8Array(16)); b[6]=(b[6]&15)|64;b[8]=(b[8]&63)|128;
  const h=[...b].map(v=>v.toString(16).padStart(2,'0')).join('');
  return `${h.slice(0,8)}-${h.slice(8,12)}-${h.slice(12,16)}-${h.slice(16,20)}-${h.slice(20)}`;
}
export function leerColaCampoV2(storage=globalThis.localStorage) { return leerColaCampo(storageV2(storage)); }
export function diarioParaPedidoV2(contexto,pedidoId,storage=globalThis.localStorage) {
  return leerColaCampoV2(storage).find(d=>coincide(d,contexto,pedidoId)) || null;
}
export function agregarTrabajoCampoV2(contexto,pedido,evento,{storage=globalThis.localStorage,nuevoId=idSeguro,ahora=Date.now()}={}) {
  if (!contextoValido(contexto)) throw new Error('Falta identificar usuario, organización o rubro.');
  // No reinterpretar ni alterar operaciones de la versión anterior, congeladas o no.
  if (leerColaCampo(storage).some(d=>mismoPedido(d,contexto,pedido?.id)))
    throw new Error('Hay trabajo anterior pendiente para este pedido; se conserva para revisión.');
  const existentes=leerColaCampoV2(storage);
  if (existentes.some(d=>mismoPedido(d,contexto,pedido?.id)&&!coincide(d,contexto,pedido?.id)))
    throw new Error('Hay trabajo pendiente de otro usuario para este pedido; se conserva para revisión.');
  let d=diarioParaPedidoV2(contexto,pedido?.id,storage);
  if (!d) d={...nuevoDiarioCampo({pedido,usuarioId:contexto.usuario_id,tenantId:contexto.tenant_id,businessType:contexto.business_type,operacionId:nuevoId()}),geo_version:2};
  if (d.geo_version!==2) throw new Error('La versión del trabajo local no es válida; se conserva para revisión.');
  const t=typeof evento?.fecha==='string'?Date.parse(evento.fecha):NaN;
  const last=d.eventos.length?Date.parse(d.eventos[d.eventos.length-1].fecha):0;
  if (!Number.isFinite(t)||!Number.isFinite(last)||t<last||t>ahora+5000||ahora-t>60000)
    throw new Error('La fecha del dispositivo cambió o no es reciente. Revisá el reloj antes de guardar.');
  if (evento.tipo==='inicio'||evento.tipo==='cierre') {
    const coord=x=>x==null||String(x).trim()===''?NaN:Number(x);
    // Usar siempre la copia original, no una proyección que pudiera alterarse.
    const result=validarCapturaGeocerca100({latitudPedido:coord(d.base.lat),longitudPedido:coord(d.base.lng),gps:evento.gps,horaEventoMs:t});
    if (!result.ok) throw new Error(result.razon==='fuera_de_radio' ? 'Estás fuera del radio de 100 m del pedido.' : 'No hay GPS reciente y válido o faltan coordenadas del pedido.');
  }
  d=agregarEventoCampo(d,evento);
  guardarDiarioCampo(d,storageV2(storage));
  return proyectarDiarioCampo(d);
}
export function mezclarTrabajosCampoV2(pedidos,contexto,storage=globalThis.localStorage) {
  const lista=Array.isArray(pedidos)?[...pedidos]:[];
  for (const d of leerColaCampoV2(storage)) {
    if (!coincide(d,contexto,d.pedido_id)) continue;
    const i=lista.findIndex(p=>String(p.id)===String(d.pedido_id));
    const p=proyectarDiarioCampo(d);
    if (i<0) lista.unshift(p); else lista[i]=p;
  }
  return lista;
}
export async function sincronizarTrabajosCampoV2(contexto,{apiUrl,token,fetchFn=fetch,storage=globalThis.localStorage}={}) {
  if (!contextoValido(contexto)||!token) throw new Error('Iniciá sesión online con el usuario, organización y rubro originales.');
  const s=storageV2(storage), pendientes=leerColaCampoV2(storage).filter(d=>coincide(d,contexto,d.pedido_id));
  let confirmados=0; const errores=[];
  for (const original of pendientes) {
    try {
      if (original.geo_version!==2) throw new Error('Versión de diario desconocida; se conserva para revisión.');
      if (leerColaCampo(storage).some(d=>mismoPedido(d,contexto,original.pedido_id)))
        throw new Error('Existe trabajo anterior para este pedido; se conserva para revisión.');
      const fijo=congelarDiarioCampo(original.operacion_id,contexto,s);
      const body={tipo:fijo.tipo,congelado:true,usuario_id:fijo.usuario_id,tenant_id:fijo.tenant_id,pedido_id:fijo.pedido_id,
        business_type:fijo.business_type,operacion_id:fijo.operacion_id,base:fijo.base,eventos:fijo.eventos,geo_version:2};
      const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),30000);
      let r;
      try { r=await fetchFn(apiUrl(`/api/pedidos/${fijo.pedido_id}/trabajo-offline-gps100-v2`),{method:'POST',headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/json'},body:JSON.stringify(body),signal:controller.signal}); }
      finally {clearTimeout(timer);}
      const data=await r.json().catch(()=>({}));
      if (!r.ok||data.ok!==true||data.geo_version!==2||data.pedido_id!==fijo.pedido_id||data.operacion_id!==fijo.operacion_id)
        throw new Error(data.error||'El servidor no confirmó la versión GPS 2; el trabajo se conserva.');
      confirmarDiarioCampo(fijo,s);confirmados++;
    } catch(e) {errores.push({pedido_id:original.pedido_id,error:String(e?.message||'No se pudo sincronizar.')});}
  }
  return {confirmados,errores};
}
