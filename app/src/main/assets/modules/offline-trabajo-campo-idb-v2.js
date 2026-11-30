/** Experimental, no integrado: operaciones v2 en transacciones IndexedDB.
 * No cifra ni impide evicción, borrado, JS del mismo origen, clientes viejos o cambios de servidor. */
import { agregarEventoCampo } from './offline-trabajo-campo-core.js';
import { validarEventosGeocerca100 } from './offline-geocerca-100.js';
const DB_NAME='gn-campo-gps100-experimental-v2', STORE='diarios';
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const BTS=['electricidad','agua','municipio'];
const positive=n=>Number.isSafeInteger(n)&&n>0&&n<=2147483647;
const same=(a,b)=>a.tenant_id===b.tenant_id&&a.usuario_id===b.usuario_id&&a.business_type===b.business_type;
function context(c){
 if(!positive(c?.tenant_id)||!positive(c?.usuario_id)||!BTS.includes(c?.business_type))throw Error('Contexto inválido');
 return {tenant_id:c.tenant_id,usuario_id:c.usuario_id,business_type:c.business_type};
}
function serialize(c,input){
 let json,d;try{json=JSON.stringify(input);d=JSON.parse(json)}catch(_){throw Error('Diario inválido; se conserva')}
 if(typeof json!=='string'||json.length>25000000||!d||d.tipo!=='TRABAJO_CAMPO'||d.geo_version!==2||!same(c,d)||
   !positive(d.pedido_id)||typeof d.operacion_id!=='string'||!UUID.test(d.operacion_id)||typeof d.congelado!=='boolean'||
   !d.base||typeof d.base!=='object'||Array.isArray(d.base)||!d.copia_pedido||typeof d.copia_pedido!=='object'||
   !Array.isArray(d.eventos)||!d.eventos.length||d.eventos.length>100)throw Error('Diario v2 inválido; se conserva');
 if (d.base.tecnico_asignado_id!==c.usuario_id||!['Pendiente','Asignado','En ejecución'].includes(d.base.estado)||
   !Number.isInteger(d.base.avance)||d.base.avance<0||d.base.avance>100||Number(d.copia_pedido.id)!==d.pedido_id)
   throw Error('Base del diario inválida; se conserva');
 const coord=x=>x==null||String(x).trim()===''?NaN:Number(x);
 const geo=validarEventosGeocerca100({latitudPedido:coord(d.base.lat),longitudPedido:coord(d.base.lng),eventos:d.eventos});
 if(!geo.ok)throw Error('Captura GPS v2 inválida; se conserva');
 let model={...d,congelado:false,eventos:[]},last=0;
 for(const evento of d.eventos){
  const t=typeof evento?.fecha==='string'?Date.parse(evento.fecha):NaN;
  if(!Number.isFinite(t)||t<last)throw Error('Fechas del diario inválidas; se conserva');
  last=t;model=agregarEventoCampo(model,evento);
 }
 return {json,d};
}
function envelope(d,json){return {operacion_id:d.operacion_id,tenant_id:d.tenant_id,usuario_id:d.usuario_id,business_type:d.business_type,pedido_id:d.pedido_id,json};}
function unpack(record){
 if(!record||typeof record.json!=='string')throw Error('Diario ilegible; se conserva');
 let data;try{data=JSON.parse(record.json)}catch(_){throw Error('Diario ilegible; se conserva')}
 const c=context(record),parsed=serialize(c,data);
 if(parsed.json!==record.json||parsed.d.operacion_id!==record.operacion_id||parsed.d.pedido_id!==record.pedido_id)
  throw Error('Diario inconsistente; se conserva');
 return parsed.d;
}
export async function abrirColaCampoIdbV2({indexedDB=globalThis.indexedDB,dbName=DB_NAME}={}){
 if(!indexedDB||typeof indexedDB.open!=='function'||typeof dbName!=='string'||!dbName||dbName.length>100)throw Error('IndexedDB no disponible');
 const db=await new Promise((resolve,reject)=>{
  let rejected=false;const req=indexedDB.open(dbName,1);
  req.onupgradeneeded=()=>{const store=req.result.createObjectStore(STORE,{keyPath:'operacion_id'});
   store.createIndex('contexto',['tenant_id','usuario_id','business_type'],{unique:false});
   store.createIndex('pedido',['tenant_id','pedido_id'],{unique:true});};
  req.onblocked=()=>{rejected=true;reject(Error('La base local está bloqueada por otra pestaña'));};
  req.onerror=()=>{rejected=true;reject(Error('No se pudo abrir la base local'));};
  req.onsuccess=()=>{if(rejected){req.result.close();return;}resolve(req.result)};
 });
 db.onversionchange=()=>db.close();
 function tx(mode,work){return new Promise((resolve,reject)=>{
  let transaction,result,issue;
  const fail=e=>{issue=e instanceof Error?e:Error('No se pudo guardar el trabajo');try{transaction.abort()}catch(_){}};
  try{transaction=db.transaction(STORE,mode);transaction.oncomplete=()=>resolve(result);transaction.onerror=()=>{};
   transaction.onabort=()=>reject(issue||Error('No se pudo confirmar la transacción local; se conserva'));
   work(transaction.objectStore(STORE),v=>{result=v},fail);
  }catch(e){if(transaction)fail(e);else reject(Error('Base local no disponible'));}
 });}
 function list(ctx){const c=context(ctx);return tx('readonly',(store,done,fail)=>{
  const q=store.index('contexto').getAll([c.tenant_id,c.usuario_id,c.business_type]);
  q.onsuccess=()=>{try{done(q.result.map(unpack))}catch(e){fail(e)}};
 });}
 /** Compara la copia original en la misma transacción; nunca pisa una edición concurrente. */
 function save(ctx,diario,esperado=null){
  const c=context(ctx),{json,d}=serialize(c,diario);
  if(d.congelado)throw Error('No se puede guardar un diario congelado');
  const prior=esperado===null?null:serialize(c,esperado);
  return tx('readwrite',(store,done,fail)=>{const q=store.get(d.operacion_id);q.onsuccess=()=>{try{
   if(prior===null){if(q.result)throw Error('La operación ya existe; se conserva');}
   else {
    if(!q.result||q.result.json!==prior.json)throw Error('El diario cambió en otra pestaña; se conserva');
    const old=unpack(q.result);
    if(!same(c,old)||old.congelado||old.operacion_id!==d.operacion_id)throw Error('Operación congelada o de otro contexto');
    if(d.eventos.length<=old.eventos.length||JSON.stringify(d.eventos.slice(0,old.eventos.length))!==JSON.stringify(old.eventos)||
       JSON.stringify({...old,eventos:d.eventos})!==json)throw Error('No se pueden modificar datos ni eventos anteriores');
   }
   if(prior===null)store.add(envelope(d,json));else store.put(envelope(d,json));
   done(d);
  }catch(e){fail(e)}};});
 }
 function freeze(ctx,diario){const c=context(ctx),{json,d}=serialize(c,diario);
  return tx('readwrite',(store,done,fail)=>{const q=store.get(d.operacion_id);q.onsuccess=()=>{try{
   if(!q.result||q.result.json!==json)throw Error('El diario cambió en otra pestaña; se conserva');
   const old=unpack(q.result);if(!same(c,old))throw Error('Contexto incorrecto');
   if(!old.congelado){old.congelado=true;const frozen=serialize(c,old);store.put(envelope(frozen.d,frozen.json));}
   done(old);
  }catch(e){fail(e)}};});
 }
 function confirm(ctx,diario,receipt){const c=context(ctx),{json,d}=serialize(c,diario);
  if(!d.congelado||receipt?.ok!==true||receipt.geo_version!==2||receipt.operacion_id!==d.operacion_id||receipt.pedido_id!==d.pedido_id)
   throw Error('Confirmación v2 no verificable; se conserva el diario');
  return tx('readwrite',(store,done,fail)=>{const q=store.get(d.operacion_id);q.onsuccess=()=>{try{
   if(!q.result||q.result.json!==json)throw Error('El diario cambió o no está disponible; se conserva');
   const old=unpack(q.result);if(!same(c,old)||!old.congelado)throw Error('Contexto incorrecto');
   store.delete(d.operacion_id);done(true);
  }catch(e){fail(e)}};});
 }
 return {list,save,freeze,confirm,close:()=>db.close()};
}
