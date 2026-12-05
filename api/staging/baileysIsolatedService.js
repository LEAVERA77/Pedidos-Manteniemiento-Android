/** Composición de laboratorio: no montada; usar solo con bot y sockets simulados.
 * Las funciones se inyectan; el módulo NO puede verificar si son simuladas,
 * ni verifica identidad Neon, permisos, red o seguridad de los adaptadores.
 */
export async function createIsolatedLabService({openPools,createRuntime,makeLabDependencies,keys}={}){
 if([openPools,createRuntime,makeLabDependencies].some(f=>typeof f!=='function') ||
    !keys || typeof keys.guard!=='string' || typeof keys.auth!=='string')
  throw Error('LAB_DEPENDENCIAS_INVALIDAS');
 let pools,runtime,phase='opening',closePromise;
 const pending=new Set(),started=new Set();
 try{
  pools=await openPools();
  if(!pools?.runtimeDb||typeof pools.close!=='function'||typeof pools.assertGatewayAuthDenied!=='function')throw Error('LAB_POOLS_INVALIDOS');
  if(await pools.assertGatewayAuthDenied()!==true)throw Error('LAB_GATEWAY_NO_AISLADO');
  const d=await makeLabDependencies();
  if(!d || typeof d.managerDependencies?.acquireLease!=='function' || typeof d.managerDependencies?.makeSocket!=='function' ||
     typeof d.managerDependencies?.makeQr!=='function' || ['extractText','isStop','buildPayload','handleBot'].some(k=>typeof d[k]!=='function'))throw Error('LAB_ADAPTADORES_INVALIDOS');
  runtime=createRuntime({...d,db:pools.runtimeDb,guardKeyBase64:keys.guard,authKeyBase64:keys.auth});
  if(!runtime||['start','stop','status'].some(k=>typeof runtime[k]!=='function'))throw Error('LAB_RUNTIME_INVALIDO');
  phase='ready';
 }catch(e){if(pools?.close)try{await pools.close()}catch{}throw Error('LAB_INICIALIZACION_FALLIDA',{cause:e})}
 return {
  async start(id){
   if(phase!=='ready')throw Error('LAB_CERRADO');
   if(!Number.isSafeInteger(id)||id<1||id>2147483647)throw Error('LAB_TENANT_INVALIDO');
   started.add(id);
   const p=Promise.resolve().then(()=>runtime.start(id));pending.add(p);
   try{return await p}finally{pending.delete(p)}
  },
  status(id){if(phase!=='ready')throw Error('LAB_CERRADO');return runtime.status(id)},
  close(){
   if(closePromise)return closePromise;
   phase='closing';
   closePromise=(async()=>{
    await Promise.allSettled([...pending]);
    const results=await Promise.allSettled([...started].map(id=>runtime.stop(id)));
    let failed=results.some(x=>x.status==='rejected');
    try{await pools.close()}catch{failed=true}
    phase='closed';if(failed)throw Error('LAB_CIERRE_INCOMPLETO');
   })();
   return closePromise;
  },
 };
}
