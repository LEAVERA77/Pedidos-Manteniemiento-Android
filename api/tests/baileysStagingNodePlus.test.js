import {describe,it,expect} from 'vitest';
import {nodeProbeConfig,runNodeChannelBindingProbe} from '../staging/neonNodeChannelBindingProbe.js';
const env=()=>({DB_CONNECTION:'postgresql://user:fakepass@ep-ficticio.us-east-2.aws.neon.tech/testdb?sslmode=require&channel_binding=require',BAILEYS_STAGING_EXPECTED_HOST:'ep-ficticio.us-east-2.aws.neon.tech',BAILEYS_STAGING_EXPECTED_DB:'testdb',BAILEYS_STAGING_READONLY_CONFIRM:'SOLO_LECTURA_BASE_DE_PRUEBA'});
describe('sonda Node SCRAM-PLUS de staging',()=>{
 it('requiere destino independiente, binding obligatorio y TLS estricto',()=>{
  expect(nodeProbeConfig(env())).toMatchObject({host:'ep-ficticio.us-east-2.aws.neon.tech',database:'testdb',ssl:{rejectUnauthorized:true,servername:'ep-ficticio.us-east-2.aws.neon.tech'},enableChannelBinding:true});
  for(const v of [{...env(),BAILEYS_STAGING_EXPECTED_DB:'otra'},{...env(),DB_CONNECTION:env().DB_CONNECTION.replace('channel_binding=require','channel_binding=prefer')},{...env(),NODE_TLS_REJECT_UNAUTHORIZED:'0'},{...env(),PGOPTIONS:'bad'}])
   expect(()=>nodeProbeConfig(v)).toThrow('STAGING_NODE_PLUS_PREFLIGHT_RECHAZADO');
 });
 it('ejecuta solo una transacción de lectura y cierra; sin credenciales en resultado',async()=>{
  const queries=[];let ended=false;
  class Client{constructor(c){this.c=c}async connect(){}async query(q){queries.push(q);return q.startsWith('SELECT')?{rows:[{db:'testdb',version_num:180000,public_tables:0}]}:{rows:[]}}async end(){ended=true}}
  expect(await runNodeChannelBindingProbe(env(),{Client})).toEqual({postgresMajor:18,publicTables:0});
  expect(queries).toHaveLength(3);expect(queries[0]).toBe('BEGIN READ ONLY');expect(queries[2]).toBe('ROLLBACK');expect(ended).toBe(true);
 });
 it('suprime detalles de fallo y falla si no logra rollback',async()=>{
  class Client{async connect(){}async query(q){if(q==='ROLLBACK')throw Error('fakepass');return q.startsWith('SELECT')?{rows:[{db:'testdb',version_num:180000,public_tables:0}]}:{rows:[]}}async end(){}}
  await expect(runNodeChannelBindingProbe(env(),{Client})).rejects.toThrow(/^STAGING_NODE_PLUS_FALLIDO$/);
 });
});
