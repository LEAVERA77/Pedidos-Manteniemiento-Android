/** Repositorio experimental de SOLO LECTURA para consulta de estado.
 * No montado en bot real, gateway ni API. Aislamiento por filtro SQL explícito;
 * no sustituye RLS, identidad verificada ni una política de permisos PostgreSQL.
 */
const SQL=`SELECT numero_pedido,tipo_trabajo,estado,fecha_creacion
 FROM public.pedidos
 WHERE tenant_id=$1 AND estado NOT IN ('Cerrado','Desestimado','Derivado externo')
 AND regexp_replace(COALESCE(telefono_contacto,''),'[^0-9]','','g')=$2
 ORDER BY fecha_creacion DESC LIMIT 3`;
export function createScopedPedidosReader({tenantId,query}={}){
 if(!Number.isSafeInteger(tenantId)||tenantId<1||tenantId>2147483647||typeof query!=='function')throw Error('PEDIDOS_CONTEXTO_INVALIDO');
 return Object.freeze({
  async listOpenForExactPhone(phone){
   if(typeof phone!=='string'||!/^\d{8,22}$/.test(phone))throw Error('PEDIDOS_TELEFONO_INVALIDO');
   let rows;
   try{const result=await query(SQL,[tenantId,phone]);rows=result?.rows;
    if(!Array.isArray(rows)||rows.length>3)throw Error('resultado inválido');
   }catch{throw Error('PEDIDOS_CONSULTA_FALLIDA')}
   return rows.map(row=>Object.freeze({numero_pedido:row.numero_pedido,tipo_trabajo:row.tipo_trabajo,estado:row.estado,fecha_creacion:row.fecha_creacion}));
  },
 });
}
