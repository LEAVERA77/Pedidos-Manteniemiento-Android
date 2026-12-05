/** Adaptador experimental de destino inyectado en el bot.
 * No es una composición segura del bot completo: sus demás rutas siguen
 * utilizando dependencias globales. No conectar a un socket real.
 */
import {createScopedBusinessResolver} from './baileysBusinessScoped.js';
import {createScopedBaileysTargetResolver} from './baileysTargetScoped.js';
export function createScopedBotAdapter({query,handleBot}={}){
 if(typeof query!=='function'||typeof handleBot!=='function')throw Error('BAILEYS_BOT_ADAPTADORES_REQUERIDOS');
 const resolveTarget=createScopedBaileysTargetResolver({queryTenant:query,resolveBusiness:createScopedBusinessResolver({query})});
 return async (body,tenantId,{sendReply,senderDigits}={})=>{
  if(!Number.isSafeInteger(tenantId)||tenantId<1||tenantId>2147483647||typeof sendReply!=='function'||
     typeof senderDigits!=='string'||!/^\d{8,22}$/.test(senderDigits))throw Error('BAILEYS_BOT_CONTEXTO_INVALIDO');
  return handleBot(body,tenantId,{sendReply,senderDigits,resolveTarget});
 };
}
