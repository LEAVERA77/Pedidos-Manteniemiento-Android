import {describe,it,expect,vi,afterEach} from 'vitest';
import {runBaileysTenantContext} from '../services/baileysTenantContext.js';
import {sendWhatsAppTextWithCredentials,sendWhatsAppInteractiveListWithCredentials,sendWhatsAppInteractiveButtonsWithCredentials} from '../services/metaWhatsapp.js';
const creds={accessToken:'token-ficticio',phoneNumberId:'12345'};
const calls=[()=>sendWhatsAppTextWithCredentials('5493436980000','hola',creds),()=>sendWhatsAppInteractiveListWithCredentials('5493436980000',{bodyText:'hola',tipos:['agua']},creds),()=>sendWhatsAppInteractiveButtonsWithCredentials('5493436980000',{bodyText:'hola',buttons:[{id:'a',title:'A'}]},creds)];
afterEach(()=>vi.unstubAllGlobals());
describe('bloqueo del transporte Meta bajo contexto Baileys',()=>{
 it('impide texto, lista y botones antes de invocar red',async()=>{const fetch=vi.fn();vi.stubGlobal('fetch',fetch);for(const call of calls){const result=await runBaileysTenantContext({tenantId:1,sendReply:vi.fn()},call);expect(result).toEqual({ok:false,error:'baileys_meta_transport_blocked'})}expect(fetch).not.toHaveBeenCalled()});
 it('conserva el flujo Meta fuera de contexto con red simulada',async()=>{const fetch=vi.fn(async()=>({ok:true,status:200,json:async()=>({messages:[{id:'falso'}]})}));vi.stubGlobal('fetch',fetch);await sendWhatsAppTextWithCredentials('5493436980000','hola',creds);expect(fetch).toHaveBeenCalledOnce()});
 it('contexto permanece aislado en solicitudes concurrentes',async()=>{const fetch=vi.fn(async()=>({ok:true,status:200,json:async()=>({messages:[]})}));vi.stubGlobal('fetch',fetch);const [blocked]=await Promise.all([runBaileysTenantContext({tenantId:2,sendReply:vi.fn()},async()=>{await Promise.resolve();return calls[0]()}),calls[0]()]);expect(blocked.error).toBe('baileys_meta_transport_blocked');expect(fetch).toHaveBeenCalledOnce()});
});
