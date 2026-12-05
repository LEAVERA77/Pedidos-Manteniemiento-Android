/** Prototipo de UN flujo de lectura de estado. No montado ni habilitado.
 * Requiere un contexto interno ya autenticado y un emisor ligado al inbound;
 * este módulo NO demuestra identidad del socket, RLS ni permisos de DB.
 * Solo igualdad de dígitos completos: no aproxima ni usa los últimos 10.
 */
export function createIsolatedStatusResponder({query}={}){
 if(typeof query!=='function')throw Error('ESTADO_DB_REQUERIDA');
 return async function respond({tenantId,senderDigits,sendReply}={}){
  if(!Number.isSafeInteger(tenantId)||tenantId<1||tenantId>2147483647||
     typeof senderDigits!=='string'||!/^\d{8,22}$/.test(senderDigits)||typeof sendReply!=='function')
   throw Error('ESTADO_CONTEXTO_INVALIDO');
  let rows;
  try{
   const result=await query(`SELECT numero_pedido,tipo_trabajo,estado,fecha_creacion
     FROM public.pedidos WHERE tenant_id=$1
       AND estado NOT IN ('Cerrado','Desestimado','Derivado externo')
       AND regexp_replace(COALESCE(telefono_contacto,''),'[^0-9]','','g')=$2
     ORDER BY fecha_creacion DESC LIMIT 3`,[tenantId,senderDigits]);
   if(!Array.isArray(result?.rows)||result.rows.length>3)throw Error('resultado inválido');
   rows=result.rows;
  }catch{throw Error('ESTADO_CONSULTA_FALLIDA')}
  let text;
  if(rows.length===0)text='No encontramos reclamos abiertos asociados a tu número.';
  else{
   text='📋 *Tus reclamos abiertos:*\n\n';
   for(const row of rows){
    if(!row||typeof row!=='object')throw Error('ESTADO_RESULTADO_INVALIDO');
    const clean=v=>String(v??'').replace(/[\r\n]/g,' ').slice(0,120);
    text+=`• *${clean(row.numero_pedido)||'#'}* — ${clean(row.tipo_trabajo)||'Sin tipo'}\n  Estado: *${clean(row.estado)}*\n\n`;
   }
  }
  let result;
  try{result=await sendReply({tenantId,toDigits:senderDigits,bodyText:text})}catch{throw Error('ESTADO_RESPUESTA_FALLIDA')}
  if(result?.ok!==true)throw Error('ESTADO_RESPUESTA_FALLIDA');
  return {ok:true};
 };
}
