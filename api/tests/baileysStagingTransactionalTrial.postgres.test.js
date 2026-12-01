/* PostgreSQL local descartable únicamente; NO modificar la barrera para Neon. */
import {describe,it,expect} from 'vitest';
import {execFileSync} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import pg from 'pg';
import {buildTransactionalTrialSql} from '../staging/neonPsqlTransactionalTrial.js';
const dsn=process.env.CAMPO_OFFLINE_TEST_DATABASE_URL||'';
if(dsn){const u=new URL(dsn);if(!['postgres:','postgresql:'].includes(u.protocol)||u.hostname!=='127.0.0.1'||u.port!=='55442'||u.pathname!=='/campo_offline_test'||u.search||u.hash)throw Error('Solo PostgreSQL local descartable');}
const schema=()=>`baileys_trial_${randomBytes(12).toString('hex')}`;
const psql=sql=>execFileSync('psql',['-X','-q','-t','-A','-w','-v','ON_ERROR_STOP=1','-c',sql],{
 env:{PATH:process.env.PATH,PGHOST:'127.0.0.1',PGPORT:'55442',PGUSER:decodeURIComponent(new URL(dsn).username),
 PGPASSWORD:decodeURIComponent(new URL(dsn).password),PGDATABASE:'campo_offline_test'},encoding:'utf8',stdio:['ignore','pipe','pipe'],timeout:45000});
async function exists(name){const c=new pg.Client({connectionString:dsn});await c.connect();try{return (await c.query('SELECT EXISTS(SELECT 1 FROM pg_namespace WHERE nspname=$1) AS present',[name])).rows[0].present}finally{await c.end()}}
describe.skipIf(!dsn)('ensayo transaccional: SQL real en PostgreSQL local',()=>{
 it('aplica migraciones sobre stubs, valida datos ficticios y confirma rollback',async()=>{
  const s=schema();expect(psql(buildTransactionalTrialSql(s)).trim()).toBe('ENSAYO_OK');expect(await exists(s)).toBe(false);
 });
 it('un error durante la transacción no deja el esquema al cerrarse psql',async()=>{
  const s=schema(),sql=buildTransactionalTrialSql(s).replace('ROLLBACK;',"SELECT * FROM tabla_que_no_existe;\nROLLBACK;");
  expect(()=>psql(sql)).toThrow();expect(await exists(s)).toBe(false);
 });
 it('colisión de nombre aborta sin modificar el esquema preexistente',async()=>{
  const s=schema();const c=new pg.Client({connectionString:dsn});await c.connect();
  try{await c.query(`CREATE SCHEMA "${s}"`);expect(()=>psql(buildTransactionalTrialSql(s))).toThrow();expect(await exists(s)).toBe(true)}
  finally{await c.query(`DROP SCHEMA "${s}"`);await c.end()}
 });
});
