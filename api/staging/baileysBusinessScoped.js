/** Adaptador experimental para negocio: una DB inyectada, sin fallback global.
 * Requiere columnas existentes y valores válidos; no presume aislamiento RLS.
 * No montado en producción. No gestiona permisos ni verifica procedencia de DB.
 */
export function createScopedBusinessResolver({query}={}){
 if(typeof query!=='function')throw Error('BAILEYS_NEGOCIO_DB_REQUERIDA');
 return async tenantId=>{
  if(!Number.isSafeInteger(tenantId)||tenantId<1||tenantId>2147483647)throw Error('BAILEYS_NEGOCIO_TENANT_INVALIDO');
  try{
   const columns=await query(`SELECT
    EXISTS(SELECT 1 FROM pg_catalog.pg_attribute WHERE attrelid=to_regclass('public.clientes') AND attname='active_business_type' AND attnum>0 AND NOT attisdropped) AS cliente_ok,
    EXISTS(SELECT 1 FROM pg_catalog.pg_attribute WHERE attrelid=to_regclass('public.pedidos') AND attname='business_type' AND attnum>0 AND NOT attisdropped) AS pedido_ok`);
   if(columns?.rows?.length!==1||columns.rows[0].cliente_ok!==true||columns.rows[0].pedido_ok!==true)throw Error('columnas');
   const data=await query('SELECT id,active_business_type FROM public.clientes WHERE id=$1 AND COALESCE(activo,TRUE)=TRUE LIMIT 1',[tenantId]);
   if(data?.rows?.length!==1||Number(data.rows[0].id)!==tenantId)throw Error('tenant');
   const value=String(data.rows[0].active_business_type??'').trim().toLowerCase();
   if(!['electricidad','agua','municipio'].includes(value))throw Error('negocio');
   return {activeBusinessType:value,businessTypeFilterEnabled:true};
  }catch{throw Error('BAILEYS_NEGOCIO_NO_VERIFICADO')}
 };
}
