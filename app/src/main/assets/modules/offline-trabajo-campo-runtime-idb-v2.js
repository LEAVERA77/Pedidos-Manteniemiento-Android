/** Experimental NO CONECTADO a la interfaz. Conserva colas localStorage y usa CAS IndexedDB.
 * No coordina escrituras de clientes antiguos ni garantiza persistencia contra evicción. */
import { nuevoDiarioCampo, agregarEventoCampo } from './offline-trabajo-campo-core.js';
import { leerColaCampo, COLA_CAMPO_KEY } from './offline-trabajo-campo-cola.js';
import { COLA_CAMPO_V2_KEY } from './offline-trabajo-campo-v2.js';
import { validarCapturaGeocerca100 } from './offline-geocerca-100.js';
const validContext=c=>Number.isSafeInteger(c?.usuario_id)&&c.usuario_id>0&&Number.isSafeInteger(c?.tenant_id)&&c.tenant_id>0&&['electricidad','agua','municipio'].includes(c.business_type);
function uuid(){
 if(globalThis.crypto?.randomUUID)return globalThis.crypto.randomUUID();
 if(!globalThis.crypto?.getRandomValues)throw Error('No hay generador seguro de identificadores');
 const b=globalThis.crypto.getRandomValues(new Uint8Array(16));b[6]=(b[6]&15)|64;b[8]=(b[8]&63)|128;
 const h=[...b].map(x=>x.toString(16).padStart(2,'0')).join('');
 return `${h.slice(0,8)}-${h.slice(8,12)}-${h.slice(12,16)}-${h.slice(16,20)}-${h.slice(20)}`;
}
// Lectura conservadora: un almacenamiento ilegible detiene la operación; no se modifica.
function anteriores(storage){
 if(!storage||typeof storage.getItem!=='function')throw Error('No se puede comprobar la cola anterior');
 const v2={getItem:k=>storage.getItem(k===COLA_CAMPO_KEY?COLA_CAMPO_V2_KEY:k)};
 const lista=[...leerColaCampo(storage),...leerColaCampo(v2)];
 if(lista.some(d=>!d||!Number.isSafeInteger(d.tenant_id)||d.tenant_id<1||!Number.isSafeInteger(d.pedido_id)||d.pedido_id<1))
  throw Error('Una cola anterior es ilegible o incompleta; se conserva para revisión');
 return lista;
}
function hayAnterior(storage,c,pedido){return anteriores(storage).some(d=>d?.tenant_id===c.tenant_id&&Number(d?.pedido_id)===Number(pedido));}
export async function agregarTrabajoCampoIdbV2(repo,c,pedido,evento,{storage=globalThis.localStorage,nuevoId=uuid,ahora=Date.now()}={}){
 if(!validContext(c))throw Error('Falta identificar usuario, organización o rubro');
 if(hayAnterior(storage,c,pedido?.id))throw Error('Hay trabajo anterior para este pedido; se conserva para revisión');
 const existentes=await repo.list(c),previo=existentes.find(d=>d.pedido_id===Number(pedido?.id))||null;
 let d=previo||{...nuevoDiarioCampo({pedido,usuarioId:c.usuario_id,tenantId:c.tenant_id,businessType:c.business_type,operacionId:nuevoId()}),geo_version:2};
 if(d.congelado)throw Error('La operación está pendiente de sincronización; no se puede modificar');
 const t=typeof evento?.fecha==='string'?Date.parse(evento.fecha):NaN;
 const last=d.eventos.length?Date.parse(d.eventos[d.eventos.length-1].fecha):0;
 if(!Number.isFinite(t)||!Number.isFinite(last)||t<last||t>ahora+5000||ahora-t>60000)
  throw Error('La fecha del dispositivo cambió o no es reciente');
 if(evento?.tipo==='inicio'||evento?.tipo==='cierre'){
  const coord=x=>x==null||String(x).trim()===''?NaN:Number(x);
  const geo=validarCapturaGeocerca100({latitudPedido:coord(d.base.lat),longitudPedido:coord(d.base.lng),gps:evento.gps,horaEventoMs:t});
  if(!geo.ok)throw Error(geo.razon==='fuera_de_radio'?'Estás fuera del radio de 100 m del pedido':'No hay GPS reciente y válido o faltan coordenadas');
 }
 d=agregarEventoCampo(d,evento);
 // Comprobar de nuevo antes de la transacción no sincroniza con otros clientes; sigue siendo solo una salvaguarda.
 if(hayAnterior(storage,c,pedido?.id))throw Error('Hay trabajo anterior para este pedido; se conserva para revisión');
 return repo.save(c,d,previo);
}
export async function sincronizarTrabajosCampoIdbV2(repo,c,{apiUrl,token,fetchFn=fetch,storage=globalThis.localStorage}={}){
 if(!validContext(c)||!token)throw Error('Iniciá sesión online con el contexto original');
 const pendientes=await repo.list(c);let confirmados=0;const errores=[];
 for(const original of pendientes){try{
  if(hayAnterior(storage,c,original.pedido_id))throw Error('Hay trabajo anterior para este pedido; se conserva para revisión');
  const fijo=await repo.freeze(c,original);
  const body={tipo:fijo.tipo,congelado:true,usuario_id:fijo.usuario_id,tenant_id:fijo.tenant_id,pedido_id:fijo.pedido_id,
   business_type:fijo.business_type,operacion_id:fijo.operacion_id,base:fijo.base,eventos:fijo.eventos,geo_version:2};
  const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),30000);let response;
  try{response=await fetchFn(apiUrl(`/api/pedidos/${fijo.pedido_id}/trabajo-offline-gps100-v2`),{method:'POST',headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/json'},body:JSON.stringify(body),signal:controller.signal});}
  finally{clearTimeout(timer)}
  const data=await response.json().catch(()=>({}));
  if(!response.ok||data.ok!==true||data.geo_version!==2||data.pedido_id!==fijo.pedido_id||data.operacion_id!==fijo.operacion_id)
   throw Error(data.error||'El servidor no confirmó la versión GPS 2; el trabajo se conserva');
  await repo.confirm(c,fijo,data);confirmados++;
 }catch(e){errores.push({pedido_id:original.pedido_id,error:String(e?.message||'No se pudo sincronizar')});}}
 return {confirmados,errores};
}
