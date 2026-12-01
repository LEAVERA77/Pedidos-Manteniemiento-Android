/**
 * Composición inyectable experimental. NO se inicia en server.js.
 * DB y coordinación deben ser conexiones aisladas de prueba a la misma base.
 * Esto no comprueba destino, TLS, privilegios ni seguridad del bot inyectado.
 */
import {createBaileysTenantRuntime} from './baileysTenantRuntime.js';
import {createBaileysGuardPostgres} from './baileysGuardPostgres.js';
import {createBaileysTenantSafety} from './baileysTenantSafety.js';
import {createBaileysTrustedContacts} from './baileysTrustedContacts.js';
import {createBaileysDeliveryLedger} from './baileysDeliveryLedger.js';
import {useFencedPostgresTenantAuthState} from './baileysTenantFencedAuth.js';

export function createBaileysTenantIsolatedRuntime({db,managerDependencies,guardKeyBase64,authKeyBase64,
 buildPayload,extractText,isStop,handleBot,sleep,now,random}={}){
 if(!db||typeof db.query!=='function'||typeof db.transaction!=='function'||!managerDependencies||
    ['acquireLease','makeSocket','makeQr'].some(k=>typeof managerDependencies[k]!=='function')||
    Object.hasOwn(managerDependencies,'loadAuth')||Object.hasOwn(managerDependencies,'onInbound'))
  throw Error('Dependencias aisladas Baileys incompletas');
 // Evitar fallback silencioso a las claves o al pool global al omitir opciones.
 const validKey=s=>typeof s==='string'&&/^[A-Za-z0-9+/]{43}=$/.test(s)&&Buffer.from(s,'base64').toString('base64')===s;
 if(!validKey(guardKeyBase64)||!validKey(authKeyBase64))throw Error('Claves aisladas Baileys inválidas');
 const query=(...args)=>db.query(...args),transaction=work=>db.transaction(work);
 const guard=createBaileysGuardPostgres({keyBase64:guardKeyBase64,query,transaction,enforceSpacing:true});
 const safety=createBaileysTenantSafety({keyBase64:guardKeyBase64,query,transaction});
 const trusted=createBaileysTrustedContacts({keyBase64:guardKeyBase64,query,transaction});
 const ledger=createBaileysDeliveryLedger({keyBase64:guardKeyBase64,transaction});
 return createBaileysTenantRuntime({guardStore:guard,safety,resolveTrusted:trusted.isTrusted,
  transaction,fencePolicyTransactions:true,deliveryLedger:ledger,buildPayload,extractText,isStop,handleBot,sleep,now,random,
  managerDependencies:{...managerDependencies,
   loadAuth:(tenantId,{fence,assertOwnership})=>useFencedPostgresTenantAuthState(tenantId,
    {fence,assertOwnership,query,transaction,keyBase64:authKeyBase64}),
  },
 });
}
