import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

const spies=vi.hoisted(()=>({runtime:vi.fn(),ledger:vi.fn(),guard:vi.fn(),safety:vi.fn(),trusted:vi.fn()}));
vi.mock('../services/baileysTenantRuntime.js',()=>({createBaileysTenantRuntime:spies.runtime}));
vi.mock('../services/baileysDeliveryLedger.js',()=>({createBaileysDeliveryLedger:spies.ledger}));
vi.mock('../services/baileysGuardPostgres.js',()=>({createBaileysGuardPostgres:spies.guard}));
vi.mock('../services/baileysTenantSafety.js',()=>({createBaileysTenantSafety:spies.safety}));
vi.mock('../services/baileysTrustedContacts.js',()=>({createBaileysTrustedContacts:spies.trusted}));
vi.mock('../db/neon.js',()=>({rawQuery:vi.fn(),query:vi.fn(),withTransaction:vi.fn(),pool:{}}));
import {createBaileysTenantConfiguredRuntime} from '../services/baileysTenantConfiguredRuntime.js';

describe('composición configurada experimental del libro de entrega',()=>{
 const keys=['WHATSAPP_PROVIDER','BAILEYS_MULTITENANT_ENABLED','SQL_GATEWAY_DISABLED'];
 const saved={};
 beforeEach(()=>{
  for(const k of keys)saved[k]=process.env[k];
  process.env.WHATSAPP_PROVIDER='baileys';process.env.BAILEYS_MULTITENANT_ENABLED='true';process.env.SQL_GATEWAY_DISABLED='true';
  vi.clearAllMocks();
  spies.ledger.mockReturnValue({claim:vi.fn(),markTransportReturned:vi.fn()});
  spies.guard.mockReturnValue({});spies.safety.mockReturnValue({});spies.trusted.mockReturnValue({isTrusted:vi.fn()});
  spies.runtime.mockReturnValue({start:vi.fn()});
 });
 afterEach(()=>{for(const k of keys){if(saved[k]===undefined)delete process.env[k];else process.env[k]=saved[k]}});
 it('exige y conecta libro durable junto con fencing',()=>{
  const result=createBaileysTenantConfiguredRuntime(),args=spies.runtime.mock.calls[0][0];
  expect(result).toBeDefined();expect(spies.ledger).toHaveBeenCalledOnce();
  expect(args.deliveryLedger).toBe(spies.ledger.mock.results[0].value);expect(args.fencePolicyTransactions).toBe(true);
  expect(spies.guard).toHaveBeenCalledWith({enforceSpacing:true});
 });
 it('falla cerrado si no se puede construir el libro',()=>{
  spies.ledger.mockImplementation(()=>{throw Error('clave inválida')});
  expect(()=>createBaileysTenantConfiguredRuntime()).toThrow('clave inválida');expect(spies.runtime).not.toHaveBeenCalled();
 });
 it.each(keys)('no crea el runtime si falta la configuración %s',key=>{
  delete process.env[key];expect(()=>createBaileysTenantConfiguredRuntime()).toThrow(/no está habilitada/);
  expect(spies.ledger).not.toHaveBeenCalled();expect(spies.runtime).not.toHaveBeenCalled();
 });
});
