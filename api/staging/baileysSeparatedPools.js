/**
 * Prototipo de aislamiento de pools, no montado en API ni gateway.
 * El preflight es parcial: no certifica seguridad de todas las rutas, RLS,
 * privilegios futuros, host, rama Neon, bot, ni comportamiento tras cambios ACL.
 */
import pg from 'pg';
import {ExperimentalChannelBindingClient} from '../db/pgRequireChannelBindingExperimental.js';
import {inspectBaileysGatewayIsolation} from '../services/baileysGatewayIsolationPreflight.js';
import {nodeProbeConfig} from './neonNodeChannelBindingProbe.js';
const BLOCK='BAILEYS_POOLS_PREFLIGHT_RECHAZADO',FAIL='BAILEYS_POOLS_NO_VERIFICADOS';
function valid(c){
 return c&&typeof c.host==='string'&&!!c.host&&Number.isInteger(c.port)&&c.port>0&&c.port<=65535&&
  typeof c.database==='string'&&!!c.database&&typeof c.user==='string'&&!!c.user&&
  typeof c.password==='string'&&!!c.password&&!c.connectionString&&c.enableChannelBinding===true&&
  c.ssl&&c.ssl.rejectUnauthorized===true&&c.ssl.servername===c.host;
}
function poolOptions(c,name){
 return {host:c.host,port:c.port,database:c.database,user:c.user,password:c.password,ssl:c.ssl,
  enableChannelBinding:true,Client:ExperimentalChannelBindingClient,max:2,
  connectionTimeoutMillis:15000,query_timeout:15000,application_name:name};
}
export function stagingSeparatedConfigs(env){
 try{
  if(!env.BAILEYS_STAGING_RUNTIME_DB_CONNECTION||!env.BAILEYS_STAGING_GATEWAY_DB_CONNECTION)throw Error(BLOCK);
  const runtime=nodeProbeConfig({...env,DB_CONNECTION:env.BAILEYS_STAGING_RUNTIME_DB_CONNECTION});
  const gateway=nodeProbeConfig({...env,DB_CONNECTION:env.BAILEYS_STAGING_GATEWAY_DB_CONNECTION});
  if(!valid(runtime)||!valid(gateway)||runtime.host!==gateway.host||runtime.database!==gateway.database||runtime.user===gateway.user||runtime.host.includes('-pooler.'))throw Error(BLOCK);
  return {runtimeConfig:runtime,gatewayConfig:gateway};
 }catch{throw Error(BLOCK)}
}
/** Solo ejecutar en prueba aislada, sin usuario/SQL externo. */
export async function createExperimentalSeparatedPools({runtimeConfig:r,gatewayConfig:g,Pool=pg.Pool}={}){
 if(!valid(r)||!valid(g)||r.host!==g.host||r.port!==g.port||r.database!==g.database||r.user===g.user||typeof Pool!=='function')throw Error(BLOCK);
 const runtime=new Pool(poolOptions(r,'baileys_staging_runtime')),gateway=new Pool(poolOptions(g,'baileys_staging_gateway'));
 // Errores idle no exponen credenciales ni deben tumbar el proceso de ensayo.
 runtime.on('error',()=>{});gateway.on('error',()=>{});
 let active=false,rc,gc;
 try{
  rc=await runtime.connect();gc=await gateway.connect();
  const identity=async client=>(await client.query(`SELECT current_user::text AS role,session_user::text AS session_role,current_database()::text AS database,
   r.rolsuper,r.rolcreaterole,r.rolcreatedb,r.rolreplication,r.rolbypassrls,
   has_schema_privilege(current_user,'public','CREATE') AS schema_create,
   has_database_privilege(current_user,current_database(),'CREATE') AS database_create,
   EXISTS(SELECT 1 FROM pg_catalog.pg_roles m WHERE pg_has_role(current_user,m.oid,'MEMBER') AND
     (m.rolsuper OR m.rolcreaterole OR m.rolcreatedb OR m.rolreplication OR m.rolbypassrls OR
      m.rolname IN ('pg_read_all_data','pg_write_all_data','pg_execute_server_program','pg_read_server_files','pg_write_server_files') OR
      has_schema_privilege(m.oid,'public','CREATE') OR has_database_privilege(m.oid,current_database(),'CREATE'))) AS dangerous_membership
   FROM pg_catalog.pg_roles r WHERE r.rolname=current_user`)).rows[0];
  const a=await identity(rc),b=await identity(gc);
  for(const [row,config] of [[a,r],[b,g]]){
   if(!row||row.role!==config.user||row.session_role!==config.user||row.database!==config.database||
     ['rolsuper','rolcreaterole','rolcreatedb','rolreplication','rolbypassrls','schema_create','database_create','dangerous_membership'].some(k=>row[k]!==false))throw Error(FAIL);
  }
  const report=await inspectBaileysGatewayIsolation({query:(...args)=>gc.query(...args)});
  if(!report.passed)throw Error(FAIL);
  active=true;
 }catch{
  rc?.release();gc?.release();await Promise.allSettled([runtime.end(),gateway.end()]);throw Error(FAIL);
 }
 rc.release();gc.release();
 const check=()=>{if(!active)throw Error('BAILEYS_POOLS_CERRADOS')};
 return {
  runtimeDb:{
   async query(...args){check();return runtime.query(...args)},
   async transaction(work){
    check();if(typeof work!=='function')throw Error('Transacción inválida');
    const c=await runtime.connect();let destroy=false;
    try{await c.query('BEGIN');const out=await work(c);const commit=await c.query('COMMIT');
     if(commit.command!=='COMMIT')throw Error('Transacción no confirmada');return out;
    }catch(e){try{await c.query('ROLLBACK')}catch{destroy=true}throw e}finally{c.release(destroy)}
   },
  },
  async inspectGateway(){check();return inspectBaileysGatewayIsolation({query:(...args)=>gateway.query(...args)})},
  async close(){if(!active)return;active=false;await Promise.all([runtime.end(),gateway.end()])},
 };
}
