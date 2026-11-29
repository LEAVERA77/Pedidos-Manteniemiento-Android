/** Solo PostgreSQL local aislado; nunca ejecutar en Neon ni producción. */
import {afterAll,beforeAll,describe,expect,it} from 'vitest';
import {randomBytes} from 'node:crypto';
import pg from 'pg';
const dsn=process.env.CAMPO_OFFLINE_TEST_DATABASE_URL||'';
if(dsn){const u=new URL(dsn);if(!['postgres:','postgresql:'].includes(u.protocol)||u.hostname!=='127.0.0.1'||u.port!=='55442'||u.pathname!=='/campo_offline_test'||u.search||u.hash)throw Error('Solo PostgreSQL local descartable')}
describe.skipIf(!dsn)('caché servidor contra PostgreSQL real',()=>{
 const name='gn_cache_test_'+randomBytes(12).toString('hex');let control,db,apiDb,created=false;const saved={};
 beforeAll(async()=>{
  for(const k of ['DB_CONNECTION','NEON_QUERY_CACHE_ENABLE_IN_TESTS','NEON_QUERY_CACHE_ENABLED','REDIS_URL','UPSTASH_REDIS_URL','KV_URL'])saved[k]=process.env[k];
  control=new pg.Client({connectionString:dsn});await control.connect();await control.query(`CREATE DATABASE "${name}" TEMPLATE template0`);created=true;
  const u=new URL(dsn);u.pathname='/'+name;process.env.DB_CONNECTION=u.toString();process.env.NEON_QUERY_CACHE_ENABLE_IN_TESTS='1';delete process.env.NEON_QUERY_CACHE_ENABLED;
  delete process.env.REDIS_URL;delete process.env.UPSTASH_REDIS_URL;delete process.env.KV_URL;
  db=new pg.Client({connectionString:u.toString()});await db.connect();
  await db.query("CREATE TABLE pedidos(id integer primary key,tenant_id int,cliente text); INSERT INTO pedidos VALUES(1,1,'A  B'),(2,1,'A B'),(3,2,'A  B')");
  apiDb=await import('../db/neon.js');
 });
 afterAll(async()=>{
  if(apiDb?.pool){const n=apiDb.pool.totalCount;let done=0;const closed=n?new Promise(r=>apiDb.pool.on('remove',()=>{if(++done>=n)r()})):Promise.resolve();await apiDb.pool.end();await closed}
  await db?.end();if(created)await control.query(`DROP DATABASE "${name}"`);await control?.end();
  for(const [k,v] of Object.entries(saved)){if(v===undefined)delete process.env[k];else process.env[k]=v}
 });
 it('no confunde literales ni parámetros, y lectura repetida solo usa su clave',async()=>{
  const a="SELECT id FROM pedidos WHERE tenant_id = 1 AND cliente = 'A  B'",b="SELECT id FROM pedidos WHERE tenant_id = 1 AND cliente = 'A B'";
  const one=await apiDb.query(a,[],{scopeKey:'t:1'}),two=await apiDb.query(b,[],{scopeKey:'t:1'}),again=await apiDb.query(a,[],{scopeKey:'t:1'});
  expect(one.rows).toEqual([{id:1}]);expect(two.rows).toEqual([{id:2}]);expect(again.rows).toEqual([{id:1}]);expect(again._cacheStatus).toBe('HIT-L1');
  const p='SELECT id FROM pedidos WHERE tenant_id = $1 AND cliente = $2';
  expect((await apiDb.query(p,[1,'A  B'],{scopeKey:'t:1'})).rows).toEqual([{id:1}]);
  expect((await apiDb.query(p,[2,'A  B'],{scopeKey:'t:2'})).rows).toEqual([{id:3}]);
 });
 it('invalidación local después de escritura evita servir lectura anterior',async()=>{
  const q="SELECT id FROM pedidos WHERE tenant_id=1 AND cliente='A  B'";
  await apiDb.query(q,[],{scopeKey:'t:1'});await apiDb.query("UPDATE pedidos SET cliente='Otro' WHERE id=1");
  expect((await apiDb.query(q,[],{scopeKey:'t:1'})).rows).toEqual([]);
 });
});
