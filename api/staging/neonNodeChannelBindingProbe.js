/** Sonda Node experimental y de solo lectura. No inicia API ni WhatsApp. */
import {psqlProbeConfig} from './neonPsqlReadOnly.js';
import {strictNeonNodeConfig} from '../db/pgStrictNeon.js';
import {ExperimentalChannelBindingClient} from '../db/pgRequireChannelBindingExperimental.js';
const BLOCK='STAGING_NODE_PLUS_PREFLIGHT_RECHAZADO',FAIL='STAGING_NODE_PLUS_FALLIDO';
export function nodeProbeConfig(env){
 try{
  const expected=psqlProbeConfig(env); // comprueba confirmación, host, base y URL
  const u=new URL(env.DB_CONNECTION);
  // La sonda siempre eleva sslmode=require a verify-full. La clase de cliente
  // exige PLUS, aunque el parser de configuración solo conozca prefer.
  u.searchParams.set('sslmode','verify-full');u.searchParams.set('channel_binding','prefer');
  const c=strictNeonNodeConfig(u.toString(),env);
  if(c.host!==expected.host||c.database!==expected.database)throw Error(BLOCK);
  return {...c,application_name:'baileys_staging_node_plus',connectionTimeoutMillis:15000,query_timeout:15000};
 }catch{throw Error(BLOCK)}
}
export async function runNodeChannelBindingProbe(env,{Client=ExperimentalChannelBindingClient}={}){
 const config=nodeProbeConfig(env),client=new Client(config);let began=false;
 try{
  await client.connect();await client.query('BEGIN READ ONLY');began=true;
  const r=await client.query(`SELECT current_database() AS db,
   current_setting('server_version_num')::integer AS version_num,
   (SELECT count(*)::integer FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='public' AND c.relkind IN ('r','p')) AS public_tables`);
  const row=r.rows[0];
  if(!row||row.db!==config.database||!Number.isInteger(row.version_num)||!Number.isInteger(row.public_tables)||row.public_tables<0)throw Error(FAIL);
  return {postgresMajor:Math.floor(row.version_num/10000),publicTables:row.public_tables};
 }catch{throw Error(FAIL)}
 finally{
  let failed=false;if(began)try{await client.query('ROLLBACK')}catch{failed=true}
  try{await client.end()}catch{failed=true}if(failed)throw Error(FAIL);
 }
}
