import {normalizeBusinessTypeInput,rubroNormToBusinessType,businessTypeToRubroParaTipos} from './businessType.js';
import {normalizarRubroCliente} from './tiposReclamo.js';
/** Resolver sin DB ni módulos de infraestructura global al importar.
 * El llamador debe verificar y aislar los dos adaptadores; no garantiza ACL.
 */
export async function resolveBaileysTarget(tenantId,{queryTenant,resolveBusiness}={}){
 if(!Number.isSafeInteger(tenantId)||tenantId<1||tenantId>2147483647)throw Error('Tenant de entrada inválido');
 if(typeof queryTenant!=='function'||typeof resolveBusiness!=='function')throw Error('Adaptadores tenant requeridos');
 const r=await queryTenant('SELECT id, nombre, tipo, activo FROM clientes WHERE id = $1 AND COALESCE(activo, TRUE) = TRUE LIMIT 1',[tenantId]);
 const row=r.rows?.[0];if(!row||Number(row.id)!==tenantId||row.activo===false)throw Error('Tenant de entrada inexistente o inactivo');
 const tipo=normalizarRubroCliente(row.tipo);if(!tipo)throw Error('Rubro del tenant no verificable');
 const business=await resolveBusiness(tenantId);
 const bt=normalizeBusinessTypeInput(business?.activeBusinessType)||rubroNormToBusinessType(tipo);
 if(!bt)throw Error('Rubro del tenant no verificable');
 return {tenantId,businessType:bt,rubro:businessTypeToRubroParaTipos(bt),tenantNombre:row.nombre?String(row.nombre).trim():null,source:'baileys_tenant_socket'};
}
