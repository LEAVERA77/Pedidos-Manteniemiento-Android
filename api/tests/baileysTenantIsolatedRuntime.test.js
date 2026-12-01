import {describe,it,expect,vi,beforeEach} from 'vitest';
const spy=vi.hoisted(()=>({runtime:vi.fn(),guard:vi.fn(),safety:vi.fn(),trusted:vi.fn(),ledger:vi.fn(),auth:vi.fn()}));
vi.mock('../services/baileysTenantRuntime.js',()=>({createBaileysTenantRuntime:spy.runtime}));
vi.mock('../services/baileysGuardPostgres.js',()=>({createBaileysGuardPostgres:spy.guard}));
vi.mock('../services/baileysTenantSafety.js',()=>({createBaileysTenantSafety:spy.safety}));
vi.mock('../services/baileysTrustedContacts.js',()=>({createBaileysTrustedContacts:spy.trusted}));
vi.mock('../services/baileysDeliveryLedger.js',()=>({createBaileysDeliveryLedger:spy.ledger}));
vi.mock('../services/baileysTenantFencedAuth.js',()=>({useFencedPostgresTenantAuthState:spy.auth}));
import {createBaileysTenantIsolatedRuntime as create} from '../services/baileysTenantIsolatedRuntime.js';
const key=Buffer.alloc(32,18).toString('base64');
function options(){return {db:{query:vi.fn(),transaction:vi.fn()},guardKeyBase64:key,authKeyBase64:key,managerDependencies:{acquireLease:vi.fn(),makeSocket:vi.fn(),makeQr:vi.fn()},buildPayload:vi.fn(),extractText:vi.fn(),isStop:vi.fn(),handleBot:vi.fn()}}
describe('composición inyectada por rol experimental',()=>{
 beforeEach(()=>{vi.clearAllMocks();spy.guard.mockReturnValue({});spy.safety.mockReturnValue({});spy.trusted.mockReturnValue({isTrusted:vi.fn()});spy.ledger.mockReturnValue({claim:vi.fn(),markTransportReturned:vi.fn()});spy.runtime.mockReturnValue({});});
 it('inyecta el mismo adaptador en auth, guardia, safety, confianza, ledger y fencing',async()=>{
  const o=options();create(o);const r=spy.runtime.mock.calls[0][0];
  expect(r.fencePolicyTransactions).toBe(true);expect(r.deliveryLedger).toBe(spy.ledger.mock.results[0].value);
  const a=spy.guard.mock.calls[0][0],b=spy.safety.mock.calls[0][0],c=spy.trusted.mock.calls[0][0],l=spy.ledger.mock.calls[0][0];
  expect(a.enforceSpacing).toBe(true);expect(a.query).toBe(b.query);expect(a.query).toBe(c.query);
  expect(a.transaction).toBe(b.transaction);expect(a.transaction).toBe(c.transaction);expect(a.transaction).toBe(l.transaction);expect(a.transaction).toBe(r.transaction);
  a.query('SELECT 1');expect(o.db.query).toHaveBeenCalledWith('SELECT 1');r.transaction(()=>{});expect(o.db.transaction).toHaveBeenCalledOnce();
  const fence={tenantId:1},assertOwnership=vi.fn();await r.managerDependencies.loadAuth(1,{fence,assertOwnership});
  expect(spy.auth).toHaveBeenCalledWith(1,{fence,assertOwnership,query:a.query,transaction:a.transaction,keyBase64:key});
 });
 it('rechaza dependencias ausentes, claves inválidas y overrides del pipeline',()=>{
  for(const change of [o=>delete o.db.query,o=>delete o.db.transaction,o=>delete o.managerDependencies.acquireLease,
   o=>{o.guardKeyBase64=undefined},o=>{o.authKeyBase64='incorrecta'},o=>{o.managerDependencies.loadAuth=vi.fn()},o=>{o.managerDependencies.onInbound=vi.fn()}]){
   const o=options();change(o);expect(()=>create(o)).toThrow();expect(spy.runtime).not.toHaveBeenCalled();
  }
 });
});
