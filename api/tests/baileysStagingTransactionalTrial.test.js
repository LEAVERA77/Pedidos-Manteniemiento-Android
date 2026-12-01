import {describe,it,expect,vi} from 'vitest';
import {buildTransactionalTrialSql,runTransactionalTrial} from '../staging/neonPsqlTransactionalTrial.js';
const env=()=>({DB_CONNECTION:'postgresql://test:secret@ep-ficticio.us-east-2.aws.neon.tech/testdb?sslmode=require&channel_binding=require',
 BAILEYS_STAGING_EXPECTED_HOST:'ep-ficticio.us-east-2.aws.neon.tech',BAILEYS_STAGING_EXPECTED_DB:'testdb',
 BAILEYS_STAGING_READONLY_CONFIRM:'SOLO_LECTURA_BASE_DE_PRUEBA',BAILEYS_STAGING_WRITE_CONFIRM:'ENSAYO_TRANSACCIONAL_BASE_DE_PRUEBA',PATH:'/bin',PGOPTIONS:'malicioso'});
const runner=()=>vi.fn().mockResolvedValueOnce({stdout:'psql (PostgreSQL) 18.1'}).mockResolvedValueOnce({stdout:'ENSAYO_OK\n'});
describe('ensayo transaccional remoto de staging',()=>{
 it('exige confirmaciones y host/base independientes antes de invocar psql',async()=>{
  for(const e of [{...env(),BAILEYS_STAGING_WRITE_CONFIRM:''},{...env(),BAILEYS_STAGING_READONLY_CONFIRM:''},
   {...env(),BAILEYS_STAGING_EXPECTED_HOST:'otro'},{...env(),BAILEYS_STAGING_EXPECTED_DB:'otra'}]){
   const run=runner();await expect(runTransactionalTrial(e,{run})).rejects.toThrow('STAGING_ENSAYO_PREFLIGHT_RECHAZADO');expect(run).not.toHaveBeenCalled();
  }
 });
 it('solo usa psql seguro, entorno limpio, transacción y rollback comprobado',async()=>{
  const run=runner();await runTransactionalTrial(env(),{run});expect(run).toHaveBeenCalledTimes(2);
  const [cmd,args,opts]=run.mock.calls[1];expect(cmd).toBe('psql');expect(args).toContain('ON_ERROR_STOP=1');
  expect(opts.env).toMatchObject({PGSSLMODE:'verify-full',PGSSLROOTCERT:'system',PGCHANNELBINDING:'require'});
  expect(opts.env.PGOPTIONS).toBeUndefined();expect(args.join(' ')).not.toContain('secret');
  expect(args.at(-1)).toMatch(/CREATE SCHEMA "baileys_trial_[a-f0-9]{24}"/);
  expect(args.at(-1)).toContain('ROLLBACK;');expect(args.at(-1)).toContain("SELECT 'ENSAYO_OK'");
 });
 it('falla cerrado y no devuelve detalles de error ni credenciales',async()=>{
  const run=vi.fn().mockResolvedValueOnce({stdout:'psql (PostgreSQL) 18'}).mockRejectedValueOnce(Error('secret'));
  await expect(runTransactionalTrial(env(),{run})).rejects.toThrow(/^STAGING_ENSAYO_FALLIDO$/);
  const old=vi.fn().mockResolvedValue({stdout:'psql (PostgreSQL) 15'});
  await expect(runTransactionalTrial(env(),{run:old})).rejects.toThrow('STAGING_ENSAYO_FALLIDO');expect(old).toHaveBeenCalledTimes(1);
 });
 it('rechaza un esquema arbitrario o una migración modificada',()=>{
  expect(()=>buildTransactionalTrialSql('public')).toThrow('STAGING_ENSAYO_PREFLIGHT_RECHAZADO');
  expect(()=>buildTransactionalTrialSql('baileys_trial_'+ 'a'.repeat(24),{read:()=>Buffer.from('alterado')})).toThrow('STAGING_ENSAYO_PREFLIGHT_RECHAZADO');
 });
});
