/** Adaptador de interfaz EXPERIMENTAL. El modo v2 debe permanecer apagado en producción.
 * No coordina clientes antiguos, no cifra y no garantiza protección contra evicción. */
import { leerColaCampo as leerLegacy } from './offline-trabajo-campo-cola.js';
import { diarioParaPedido as diarioLegacy, agregarTrabajoCampo as agregarLegacy, mezclarTrabajosCampo as mezclarLegacy,
 sincronizarTrabajosCampo as sincronizarLegacy, proyectarDiarioCampo } from './offline-trabajo-campo-runtime.js';
import { leerColaCampoV2, diarioParaPedidoV2, mezclarTrabajosCampoV2 } from './offline-trabajo-campo-v2.js';
import { abrirColaCampoIdbV2 } from './offline-trabajo-campo-idb-v2.js';
import { agregarTrabajoCampoIdbV2, sincronizarTrabajosCampoIdbV2 } from './offline-trabajo-campo-runtime-idb-v2.js';
export const MARCA_IDB_CAMPO_V2='pmg_campo_idb_v2_activado';
const mismo=(d,c,p)=>d.usuario_id===c.usuario_id&&d.tenant_id===c.tenant_id&&d.business_type===c.business_type&&Number(d.pedido_id)===Number(p);
export function crearAdaptadorCampo({experimental=false,storage=globalThis.localStorage,abrir=abrirColaCampoIdbV2}={}) {
 let promise;
 function marcada(){
  if(!storage||typeof storage.getItem!=='function')throw Error('No se puede comprobar el trabajo local');
  const v=storage.getItem(MARCA_IDB_CAMPO_V2);
  if(v!==null&&v!=='1')throw Error('La marca de trabajo local es inválida; se conserva para revisión');
  return v==='1';
 }
 function marcar(){
  if(marcada())return;
  try{storage.setItem(MARCA_IDB_CAMPO_V2,'1')}catch(_){throw Error('No se pudo preparar el almacenamiento local')}
  if(!marcada())throw Error('No se pudo confirmar el almacenamiento local');
 }
 function repo(){
  if(!promise)promise=Promise.resolve().then(()=>abrir()).catch(e=>{promise=null;throw e});
  return promise;
 }
 // En modo legacy sin marca se puede comprobar si hay pendientes sin exigir rubro.
 // Si hay entradas, la operación posterior sí debe validar el contexto original.
 function anteriores(){return [...leerLegacy(storage),...leerColaCampoV2(storage)];}
 async function lista(c){
  const previas=anteriores();
  return experimental||marcada() ? [...previas,...await (await repo()).list(c)] : previas;
 }
 async function diario(c,p){
  const encontrados=(await lista(c)).filter(d=>mismo(d,c,p));
  if(encontrados.length>1)throw Error('Hay varios trabajos pendientes para este pedido; se conservan para revisión');
  return encontrados[0]||null;
 }
 async function agregar(c,p,e){
  if(experimental){
   // La marca se confirma ANTES de usar IDB; si se apaga esta versión no se reanuda legacy automáticamente.
   marcar();return proyectarDiarioCampo(await agregarTrabajoCampoIdbV2(await repo(),c,p,e,{storage}));
  }
  if(marcada())throw Error('Hay trabajo IndexedDB experimental; se conserva y requiere revisión');
  if(leerColaCampoV2(storage).some(d=>d.tenant_id===c.tenant_id&&Number(d.pedido_id)===Number(p?.id)))
   throw Error('Hay trabajo GPS v2 pendiente; se conserva para revisión');
  return agregarLegacy(c,p,e,{storage});
 }
 async function mezclar(pedidos,c){
  let result=mezclarTrabajosCampoV2(mezclarLegacy(pedidos,c,storage),c,storage);
  if(!experimental&&!marcada())return result;
  const records=await (await repo()).list(c);
  const anteriores=[...leerLegacy(storage),...leerColaCampoV2(storage)];
  for(const d of records){
   if(anteriores.some(x=>x.tenant_id===d.tenant_id&&Number(x.pedido_id)===d.pedido_id))
    throw Error('Hay trabajos de versiones distintas para un pedido; se conservan para revisión');
   const p=proyectarDiarioCampo(d),i=result.findIndex(x=>String(x.id)===String(d.pedido_id));
   if(i<0)result.unshift(p);else result[i]=p;
  }
  return result;
 }
 async function sincronizar(c,options){
  if(experimental){
   const result=await sincronizarTrabajosCampoIdbV2(await repo(),c,{...options,storage});
   for(const d of [...leerLegacy(storage),...leerColaCampoV2(storage)])
    if(mismo(d,c,d.pedido_id))result.errores.push({pedido_id:d.pedido_id,error:'Trabajo anterior conservado para revisión; no se envió automáticamente.'});
   return result;
  }
  if(marcada()||leerColaCampoV2(storage).length)
   return {confirmados:0,errores:[{pedido_id:'GPS v2',error:'Hay trabajo experimental pendiente o una marca de recuperación; ambas colas se conservan para revisión.'}]};
  return sincronizarLegacy(c,{...options,storage});
 }
 return {lista,anteriores,diario,agregar,mezclar,sincronizar,bloqueada:()=>!experimental&&marcada()};
}
