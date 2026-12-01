/**
 * Composición experimental del motor multi-tenant. NO se inicia desde server.js.
 * Los adaptadores de socket/payload/trust son internos y deben pasar revisión real.
 * No expone sockets ni una función que permita enviar conversaciones en frío.
 */
import {createBaileysTenantManager} from './baileysTenantManager.js';
import {createBaileysGuard} from './baileysGuard.js';
import {createBaileysPolicy} from './baileysPolicy.js';
import {createBaileysTenantInbound} from './baileysTenantInbound.js';
import {withBaileysTenantFence} from './baileysTenantFence.js';
import {withTransaction} from '../db/neon.js';

export function createBaileysTenantRuntime({managerDependencies,guardStore,safety,resolveTrusted,buildPayload,
 extractText,isStop,handleBot,sleep,now,random,fencePolicyTransactions=false,deliveryLedger=null,responseOutbox=null,transaction=withTransaction}={}){
 if(!managerDependencies || !guardStore || !safety ||
    [handleBot,buildPayload,extractText,isStop,resolveTrusted,guardStore.recordInbound,guardStore.isReplyWindowOpen,
     safety.recordStop,safety.pauseTenant,safety.checkForSend].some(f=>typeof f!=='function'))
  throw Error('Dependencias del motor Baileys incompletas');
 if(typeof fencePolicyTransactions!=='boolean'||typeof transaction!=='function' ||
    (deliveryLedger!==null&&(!fencePolicyTransactions||typeof deliveryLedger.claim!=='function'||typeof deliveryLedger.markTransportReturned!=='function')) ||
    (responseOutbox!==null&&(!fencePolicyTransactions||deliveryLedger!==null||['prepare','beginAttempt','markTransportReturned'].some(k=>typeof responseOutbox[k]!=='function'))))throw Error('Configuración de fencing inválida');
 let bridge;
 const manager=createBaileysTenantManager({...managerDependencies,onInbound:args=>bridge.onInbound(args)});
 const transactionForTenant=fencePolicyTransactions
  ? (tenantId,work)=>withBaileysTenantFence({fence:manager.fenceFor(tenantId),transaction,work})
  : null;
 const policy=createBaileysPolicy({guard:guardStore,safety,resolveTrusted,transactionForTenant});
 const queue=createBaileysGuard({
  isReplyWindowOpen:args=>guardStore.isReplyWindowOpen(args),
  checkAndReserve:args=>policy.checkAndReserve(args),
  checkBeforeSend:args=>policy.checkBeforeSend(args),
  assertLease:id=>manager.assertHeld(id),
  ...(responseOutbox?{
   prepareReply:args=>responseOutbox.prepare({fence:manager.fenceFor(args.tenantId),payload:{jid:args.jid,eventId:args.messageKey?.id,responseIndex:args.responseIndex,text:args.text,inboundAt:args.inboundAt}}),
   beginReply:args=>responseOutbox.beginAttempt({fence:manager.fenceFor(args.tenantId),id:args.id}),
   markReplyReturned:args=>responseOutbox.markTransportReturned({fence:manager.fenceFor(args.tenantId),id:args.id,attemptToken:args.attemptToken}),
  }:{}),
  ...(deliveryLedger?{
   claimDelivery:args=>deliveryLedger.claim({...args,transaction:work=>transactionForTenant(args.tenantId,work)}),
   markTransportReturned:args=>deliveryLedger.markTransportReturned({...args,transaction:work=>transactionForTenant(args.tenantId,work)}),
  }:{}),sleep,now,random,
 });
 // Ventanas de entrada, deduplicación y mute también deben pertenecer a la
 // generación vigente. STOP y cuarentena permanecen fuera de esta barrera.
 const inboundGuardStore=fencePolicyTransactions?{
  ...guardStore,
  recordInbound:args=>guardStore.recordInbound({...args,transaction:work=>transactionForTenant(args.tenantId,work)}),
 }:guardStore;
 bridge=createBaileysTenantInbound({manager,guardStore:inboundGuardStore,queue,handleBot,buildPayload,extractText,isStop,
  recordStop:args=>safety.recordStop(args),pauseTenant:args=>safety.pauseTenant(args)});
 return {start:id=>manager.start(id),stop:id=>manager.stop(id),status:id=>manager.status(id)};
}
