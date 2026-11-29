/** Diario experimental IndexedDB: no integrado ni migrador del almacenamiento anterior.
 * Aísla contextos por API y serializa transacciones, NO cifra ni protege contra JS del mismo origen. */
const DB_NAME='gn-campo-experimental-v1', STORE='diarios';
const BTS=['electricidad','agua','municipio'];
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const goodId=v=>Number.isSafeInteger(v)&&v>0&&v<=2147483647;
function context(c){
 if(!goodId(c?.tenant_id)||!goodId(c?.usuario_id)||!BTS.includes(c?.business_type))throw Error('Contexto de campo inválido');
 return {tenant_id:c.tenant_id,usuario_id:c.usuario_id,business_type:c.business_type};
}
function same(c,d){return c.tenant_id===d.tenant_id&&c.usuario_id===d.usuario_id&&c.business_type===d.business_type;}
function id(v){if(typeof v!=='string'||!UUID.test(v))throw Error('Identificador de operación inválido');return v.toLowerCase();}
function validate(c,d){
 if(!d||d.tipo!=='TRABAJO_CAMPO'||!same(c,d)||!goodId(d.pedido_id)||id(d.operacion_id)!==d.operacion_id||
    typeof d.congelado!=='boolean'||!Array.isArray(d.eventos)||d.eventos.length>100||!d.base||typeof d.base!=='object'||Array.isArray(d.base))
  throw Error('Diario de campo inválido');
 let json;try{json=JSON.stringify(d)}catch(_){throw Error('Diario de campo inválido')}
 if(typeof json!=='string'||json.length>25000000)throw Error('Diario demasiado grande');
 return json;
}
function unpack(record){
 if(!record||typeof record.json!=='string')throw Error('Diario local ilegible; se conserva');
 let d;try{d=JSON.parse(record.json)}catch(_){throw Error('Diario local ilegible; se conserva')}
 const c=context(record);
 if(validate(c,d)!==record.json||d.operacion_id!==record.operacion_id||d.pedido_id!==record.pedido_id)
  throw Error('Diario local inconsistente; se conserva');
 return d;
}
function envelope(d,json){return {operacion_id:d.operacion_id,tenant_id:d.tenant_id,usuario_id:d.usuario_id,business_type:d.business_type,pedido_id:d.pedido_id,json};}
export async function abrirColaCampoIdb({indexedDB=globalThis.indexedDB,dbName=DB_NAME}={}){
 if(!indexedDB||typeof indexedDB.open!=='function'||typeof dbName!=='string'||!dbName||dbName.length>100)throw Error('IndexedDB no disponible');
 const db=await new Promise((resolve,reject)=>{
  let rejected=false;const req=indexedDB.open(dbName,1);
  req.onupgradeneeded=()=>{const store=req.result.createObjectStore(STORE,{keyPath:'operacion_id'});
   store.createIndex('contexto',['tenant_id','usuario_id','business_type'],{unique:false});
   store.createIndex('pedido',['tenant_id','usuario_id','business_type','pedido_id'],{unique:true});};
  req.onblocked=()=>{rejected=true;reject(Error('La base local está bloqueada por otra pestaña'));};
  req.onerror=()=>{rejected=true;reject(Error('No se pudo abrir la base local'));};
  req.onsuccess=()=>{if(rejected){req.result.close();return;}resolve(req.result)};
 });
 db.onversionchange=()=>db.close();
 function transact(mode,work){
  return new Promise((resolve,reject)=>{
   let tx,result,issue;
   const fail=e=>{issue=e instanceof Error?e:Error('No se pudo guardar el trabajo');try{tx.abort()}catch(_){}};
   try{tx=db.transaction(STORE,mode);tx.oncomplete=()=>resolve(result);tx.onerror=()=>{};
    tx.onabort=()=>reject(issue||Error('No se pudo confirmar la transacción local'));
    work(tx.objectStore(STORE),v=>{result=v},fail);
   }catch(e){if(tx)fail(e);else reject(Error('Base local no disponible'));}
  });
 }
 function list(ctx){const c=context(ctx);return transact('readonly',(store,done,fail)=>{
  const req=store.index('contexto').getAll([c.tenant_id,c.usuario_id,c.business_type]);
  req.onsuccess=()=>{try{done(req.result.map(unpack))}catch(e){fail(e)}};
 });}
 function get(ctx,operationId){const c=context(ctx),oid=id(operationId);return transact('readonly',(store,done,fail)=>{
  const req=store.get(oid);req.onsuccess=()=>{try{const d=req.result?unpack(req.result):null;done(d&&same(c,d)?d:null)}catch(e){fail(e)}};
 });}
 function save(ctx,diario){
  const c=context(ctx),json=validate(c,diario),d=JSON.parse(json);if(d.congelado)throw Error('No se puede editar un diario congelado');
  return transact('readwrite',(store,done,fail)=>{const req=store.get(d.operacion_id);
   req.onsuccess=()=>{try{
    if(req.result){const previous=unpack(req.result);
     if(!same(c,previous)||previous.congelado||previous.pedido_id!==d.pedido_id||JSON.stringify(previous.base)!==JSON.stringify(d.base)||JSON.stringify(previous.copia_pedido)!==JSON.stringify(d.copia_pedido))throw Error('El contexto o la versión inicial cambiaron');
     if(d.eventos.length<previous.eventos.length||JSON.stringify(d.eventos.slice(0,previous.eventos.length))!==JSON.stringify(previous.eventos))throw Error('Los eventos anteriores cambiaron');
    }
    store.put(envelope(d,json));done(d);
   }catch(e){fail(e)}};
  });
 }
 function freeze(ctx,operationId){const c=context(ctx),oid=id(operationId);return transact('readwrite',(store,done,fail)=>{
  const req=store.get(oid);req.onsuccess=()=>{try{
   if(!req.result)throw Error('El diario no está disponible');const d=unpack(req.result);
   if(!same(c,d))throw Error('El diario pertenece a otro contexto');
   if(!d.eventos.length)throw Error('El diario no contiene eventos');
   if(!d.congelado){d.congelado=true;const json=validate(c,d);store.put(envelope(d,json));}
   done(d);
  }catch(e){fail(e)}};
 });}
 function confirm(ctx,diario,receipt){const c=context(ctx),json=validate(c,diario),oid=diario.operacion_id;
  if(!diario.congelado||receipt?.ok!==true||receipt.operacion_id!==oid||receipt.pedido_id!==diario.pedido_id)
   throw Error('Confirmación no verificable; se conserva el diario');
  return transact('readwrite',(store,done,fail)=>{const req=store.get(oid);req.onsuccess=()=>{try{
   if(!req.result)throw Error('El diario no está disponible');const actual=unpack(req.result);
   if(!same(c,actual)||!actual.congelado||req.result.json!==json)throw Error('El diario cambió; se conserva');
   store.delete(oid);done(true);
  }catch(e){fail(e)}};});
 }
 return {list,get,save,freeze,confirm,close:()=>db.close()};
}
