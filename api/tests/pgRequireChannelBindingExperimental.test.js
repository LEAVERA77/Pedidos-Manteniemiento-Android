import {describe,it,expect,vi} from 'vitest';
import {ExperimentalChannelBindingClient as Client} from '../db/pgRequireChannelBindingExperimental.js';
const config=()=>({host:'localhost',user:'fake',password:'fake',database:'fake',enableChannelBinding:true,ssl:{rejectUnauthorized:true,servername:'localhost'}});
describe('cliente experimental SCRAM-PLUS',()=>{
 it('no admite URL, TLS no verificado ni binding deshabilitado',()=>{
  for(const x of [{...config(),connectionString:'postgres://x'}, {...config(),enableChannelBinding:false}, {...config(),ssl:{rejectUnauthorized:false,servername:'localhost'}}, {...config(),ssl:{rejectUnauthorized:true}}])expect(()=>new Client(x)).toThrow('PG_CHANNEL_BINDING_REQUERIDO');
 });
 it('rechaza cleartext, MD5, ready sin SCRAM y oferta sin PLUS',()=>{
  for(const action of [c=>c._handleAuthCleartextPassword(),c=>c._handleAuthMD5Password(),c=>c._handleReadyForQuery({}),c=>c._handleAuthSASL({mechanisms:['SCRAM-SHA-256']})]){
   const c=new Client(config());const reject=vi.spyOn(c,'_rejectChannel').mockImplementation(()=>{});action(c);expect(reject).toHaveBeenCalledOnce();
  }
 });
});
