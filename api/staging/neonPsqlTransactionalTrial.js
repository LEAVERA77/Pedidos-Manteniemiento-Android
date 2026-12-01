/** Ensayo experimental: esquema aleatorio y rollback, sin API ni WhatsApp.
 * Identificar independientemente proyecto/rama/base y usar un rol de pruebas.
 */
import {execFile as execFileCallback} from 'node:child_process';
import {promisify} from 'node:util';
import {createHash,randomBytes} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {psqlProbeConfig} from './neonPsqlReadOnly.js';
const execFile=promisify(execFileCallback);
const FAIL='STAGING_ENSAYO_FALLIDO', BLOCK='STAGING_ENSAYO_PREFLIGHT_RECHAZADO';
const migrations=Object.freeze({
 'baileys_tenant_auth.sql':'0bd669d4cd442677a1fa8351a960c65fb531dcf2dfdde8c137e2aeb2a4e73fc4',
 'baileys_guard.sql':'fdf452dc6ed8fe8bc13e9db5786c3cfefb58979aa55e5c4f6db03d36a8f9a94e',
 'baileys_warmup_state.sql':'3cbe622eeac2b27624a67e894aed605ce30abfd6f1a5c180daf7c298436071d0',
 'baileys_tenant_safety.sql':'a2aee363c54fd2b830b077a10c3e6031a9b6545759c762db0058df6588995a86',
 'baileys_trusted_contacts.sql':'38e8ce39abcf2a88cdf8a99fc9ab31f1f8023d52e024bbde9dcac95c0a71b1b7',
 'baileys_session_admin.sql':'491e198da55f1be051889d6d017839b67a9a41e31011e24e993815f386f5da90',
});
export function buildTransactionalTrialSql(schema,{read=readFileSync}={}){
 if(!/^baileys_trial_[0-9a-f]{24}$/.test(schema))throw Error(BLOCK);
 const sql=[];
 for(const [file,expected] of Object.entries(migrations)){
  const bytes=read(new URL(`../db/migrations/${file}`,import.meta.url));
  if(createHash('sha256').update(bytes).digest('hex')!==expected)throw Error(BLOCK);
  sql.push(bytes.toString('utf8'));
 }
 return `BEGIN;
SET LOCAL lock_timeout='3s'; SET LOCAL statement_timeout='15s';
CREATE SCHEMA "${schema}";
SET LOCAL search_path TO "${schema}", pg_catalog;
CREATE TABLE clientes(id integer PRIMARY KEY); CREATE TABLE usuarios(id integer PRIMARY KEY);
${sql.join('\n')}
INSERT INTO clientes VALUES (1),(2); INSERT INTO usuarios VALUES (1);
INSERT INTO baileys_trusted_contacts(tenant_id,contact_hmac) VALUES(1,decode(repeat('01',32),'hex'));
INSERT INTO baileys_tenant_optout(tenant_id,contact_hmac) VALUES(1,decode(repeat('01',32),'hex'));
INSERT INTO baileys_tenant_safety(tenant_id,paused,reason) VALUES(2,true,'stop_unverified');
DO $$ BEGIN
 IF (SELECT count(*) FROM baileys_trusted_contacts WHERE tenant_id=1)<>1 OR
    (SELECT count(*) FROM baileys_trusted_contacts WHERE tenant_id=2)<>0 OR
    (SELECT count(*) FROM baileys_tenant_optout WHERE tenant_id=1)<>1 OR
    (SELECT count(*) FROM baileys_tenant_optout WHERE tenant_id=2)<>0 OR
    NOT (SELECT paused FROM baileys_tenant_safety WHERE tenant_id=2) THEN
  RAISE EXCEPTION 'Ensayo aislado incorrecto';
 END IF;
END $$;
ROLLBACK;
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM pg_catalog.pg_namespace WHERE nspname='${schema}') THEN
  RAISE EXCEPTION 'Esquema remanente';
 END IF;
END $$;
SELECT 'ENSAYO_OK';`;
}
export async function runTransactionalTrial(env,{run=execFile}={}){
 if(env.BAILEYS_STAGING_WRITE_CONFIRM!=='ENSAYO_TRANSACCIONAL_BASE_DE_PRUEBA')throw Error(BLOCK);
 let cfg,sql;
 try{
  cfg=psqlProbeConfig(env);
  sql=buildTransactionalTrialSql('baileys_trial_'+randomBytes(12).toString('hex'));
 }catch{throw Error(BLOCK)}
 const safeEnv={PATH:env.PATH||'/usr/bin:/bin',LC_ALL:'C'};
 try{
  const version=await run('psql',['--version'],{env:safeEnv,timeout:5000,maxBuffer:4096});
  const major=Number(/^psql \(PostgreSQL\) (\d+)/.exec(version.stdout)?.[1]);
  if(!Number.isInteger(major)||major<16)throw Error(FAIL);
  const childEnv={...safeEnv,PGHOST:cfg.host,PGPORT:'5432',PGDATABASE:cfg.database,PGUSER:cfg.user,PGPASSWORD:cfg.password,
   PGSSLMODE:'verify-full',PGSSLROOTCERT:'system',PGCHANNELBINDING:'require',PGCONNECT_TIMEOUT:'15',PGAPPNAME:'baileys_staging_trial'};
  const result=await run('psql',['-X','-q','-t','-A','-w','-v','ON_ERROR_STOP=1','-c',sql],
   {env:childEnv,timeout:45000,maxBuffer:4096});
  if(result.stdout.trim()!=='ENSAYO_OK')throw Error(FAIL);
 }catch{throw Error(FAIL)}
}
