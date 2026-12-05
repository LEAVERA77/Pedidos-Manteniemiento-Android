/** Resolver de laboratorio: sin fallback de pool global. No montado en la API.
 * resolveBusiness también debe ser aislado: este módulo no lo puede comprobar.
 * No certifica autorización, identidad ni aislamiento del resto del bot.
 */
import {resolveBaileysTarget} from '../services/baileysTargetResolverIsolated.js';
export function createScopedBaileysTargetResolver({queryTenant,resolveBusiness}={}){
 if(typeof queryTenant!=='function'||typeof resolveBusiness!=='function')throw Error('BAILEYS_TARGET_ADAPTADORES_REQUERIDOS');
 return async tenantId=>resolveBaileysTarget(tenantId,{queryTenant,resolveBusiness});
}
