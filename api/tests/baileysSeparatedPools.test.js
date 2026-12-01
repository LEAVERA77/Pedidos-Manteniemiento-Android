import {describe,it,expect,vi} from 'vitest';
import {stagingSeparatedConfigs,createExperimentalSeparatedPools as create} from '../staging/baileysSeparatedPools.js';
import {ExperimentalChannelBindingClient} from '../db/pgRequireChannelBindingExperimental.js';
const env=()=>({BAILEYS_STAGING_RUNTIME_DB_CONNECTION:'postgresql://runtime:secret@ep-ficticio.us-east-2.aws.neon.tech/testdb?sslmode=require&channel_binding=require',BAILEYS_STAGING_GATEWAY_DB_CONNECTION:'postgresql://gateway:secret@ep-ficticio.us-east-2.aws.neon.tech/testdb?sslmode=require&channel_binding=require',BAILEYS_STAGING_EXPECTED_HOST:'ep-ficticio.us-east-2.aws.neon.tech',BAILEYS_STAGING_EXPECTED_DB:'testdb',BAILEYS_STAGING_READONLY_CONFIRM:'SOLO_LECTURA_BASE_DE_PRUEBA'});
const identity=user=>({role:user,session_role:user,database:'testdb',rolsuper:false,rolcreaterole:false,rolcreatedb:false,rolreplication:false,rolbypassrls:false,schema_create:false,database_create:false,dangerous_membership:false});
const audit={current_role:'gateway',session_role:'gateway',missing_tables:0,dangerous_role:false,can_create:false,table_access:false,callable_definer:false};
function fakePools({badAudit=false}={}){
 const pools=[];
 class Pool{
  constructor(opts){this.opts=opts;this.end=vi.fn(async()=>{});this.release=vi.fn();pools.push(this)}
  on(){}
  async connect(){const p=this;return {release:p.release,query:async q=>{
   if(q.includes('current_user::text AS role'))return {rows:[identity(p.opts.user)]};
   if(q.includes('WITH reachable'))return {rows:[{...audit,table_access:badAudit}]};
   if(q==='COMMIT')return {command:'COMMIT'};return {rows:[]};
  }}}
  async query(q){return q.includes('WITH reachable')?{rows:[{...audit,table_access:badAudit}]}:{rows:[{ok:true}]}}
 }
 return {Pool,pools};
}
describe('pools separados experimentales',()=>{
 it('solo admite credenciales distintas en el mismo host directo y base verificados',()=>{
  const e=env(),c=stagingSeparatedConfigs(e);expect(c.runtimeConfig.user).toBe('runtime');expect(c.gatewayConfig.user).toBe('gateway');
  for(const x of [{...e,BAILEYS_STAGING_GATEWAY_DB_CONNECTION:e.BAILEYS_STAGING_RUNTIME_DB_CONNECTION},
   {...e,BAILEYS_STAGING_GATEWAY_DB_CONNECTION:e.BAILEYS_STAGING_GATEWAY_DB_CONNECTION.replace('/testdb','/otro')},
   {...e,BAILEYS_STAGING_EXPECTED_HOST:'otro'}, {...e,BAILEYS_STAGING_GATEWAY_DB_CONNECTION:undefined},
   {...e,BAILEYS_STAGING_GATEWAY_DB_CONNECTION:e.BAILEYS_STAGING_GATEWAY_DB_CONNECTION.replace('channel_binding=require','channel_binding=prefer')}])
   expect(()=>stagingSeparatedConfigs(x)).toThrow('BAILEYS_POOLS_PREFLIGHT_RECHAZADO');
 });
 it('falla cerrado sin fallback y cierra ambos pools si gateway es privilegiado',async()=>{
  const c=stagingSeparatedConfigs(env()),{Pool,pools}=fakePools({badAudit:true});
  await expect(create({...c,Pool})).rejects.toThrow('BAILEYS_POOLS_NO_VERIFICADOS');
  expect(pools).toHaveLength(2);for(const p of pools){expect(p.end).toHaveBeenCalledOnce();expect(p.release).toHaveBeenCalledOnce()}
 });
 it('conecta ambos pools con cliente PLUS y bloquea operaciones después de cerrar',async()=>{
  const {Pool,pools}=fakePools(),db=await create({...stagingSeparatedConfigs(env()),Pool});
  for(const p of pools)expect(p.opts).toMatchObject({Client:ExperimentalChannelBindingClient,enableChannelBinding:true,ssl:{rejectUnauthorized:true}});
  expect(await db.runtimeDb.query('SELECT 1')).toEqual({rows:[{ok:true}]});expect(await db.runtimeDb.transaction(async()=>42)).toBe(42);
  expect((await db.inspectGateway()).passed).toBe(true);await db.close();
  await expect(db.runtimeDb.query('SELECT 1')).rejects.toThrow('BAILEYS_POOLS_CERRADOS');
 });
});
