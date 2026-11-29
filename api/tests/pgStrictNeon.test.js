import {describe,it,expect,vi,afterEach} from 'vitest';
import pg from 'pg';
import {strictNeonNodeConfig} from '../db/pgStrictNeon.js';
import {acquireBaileysTenantLease} from '../services/baileysTenantLease.js';

const url='postgresql://usuario:secreto-ficticio@ep-example.us-west-2.aws.neon.tech/base?sslmode=verify-full';
describe('política TLS estricta experimental para pg',()=>{
 afterEach(()=>vi.unstubAllEnvs());
 it('construye configuración explícita, sin connectionString y con TLS verificable',()=>{
  const c=strictNeonNodeConfig(url,{});
  expect(c).toMatchObject({host:'ep-example.us-west-2.aws.neon.tech',port:5432,database:'base',user:'usuario',ssl:{rejectUnauthorized:true,servername:'ep-example.us-west-2.aws.neon.tech'},enableChannelBinding:true});
  expect(c).not.toHaveProperty('connectionString');
  const client=new pg.Client(c);
  expect(client.connectionParameters.ssl).toMatchObject({rejectUnauthorized:true,servername:c.host});
  expect(client.enableChannelBinding).toBe(true);
 });
 it('rechaza alteraciones de TLS, URL, destino, overrides, credenciales y channel binding obligatorio',()=>{
  const bad=[
   url.replace('verify-full','require'),url.replace('verify-full','no-verify'),url.replace('verify-full','verify-ca'),
   url.replace('ep-example.us-west-2.aws.neon.tech','localhost'),url.replace('neon.tech/','neon.tech.evil/'),
   url.replace('/base','/base/otra'),url.replace('/base','/base%2Fotra'),
   url+'&channel_binding=require',url+'&channel_binding=disable',url+'&sslmode=disable',url+'&host=evil',
   url+'&sslrootcert=system',url+'&uselibpqcompat=true',url+'&ssl=true',url+'#fragment',
   url.replace('usuario:secreto-ficticio@',''),url.replace('secreto-ficticio','bad%00secret'),
  ];
  for(const x of bad){try{strictNeonNodeConfig(x,{});throw Error('no rechazó')}catch(e){expect(e.message).toBe('PG_TLS_ESTRICTO_CONFIG_INVALIDA');expect(e.message).not.toContain('secreto-ficticio')}}
  for(const env of [{PGSSLMODE:'disable'},{PGOPTIONS:'unsafe'},{PGHOST:'override'},{NODE_OPTIONS:'--require x'},
   {NODE_TLS_REJECT_UNAUTHORIZED:'0'},{NODE_EXTRA_CA_CERTS:'/x'},{SSL_CERT_FILE:'/x'},{SSL_CERT_DIR:'/x'}])
   expect(()=>strictNeonNodeConfig(url,env)).toThrow('PG_TLS_ESTRICTO_CONFIG_INVALIDA');
  expect(()=>strictNeonNodeConfig(url+'&channel_binding=prefer',{})).not.toThrow();
 });
 it('pool opt-in utiliza TLS explícito y rechaza channel binding obligatorio sin conectar',async()=>{
  for(const k of Object.keys(process.env))if(k.startsWith('PG')||['NODE_OPTIONS','NODE_EXTRA_CA_CERTS','NODE_TLS_REJECT_UNAUTHORIZED','SSL_CERT_FILE','SSL_CERT_DIR'].includes(k))vi.stubEnv(k,undefined);
  vi.stubEnv('PG_STRICT_TLS_ENABLED','true');vi.stubEnv('DB_CONNECTION',url);vi.resetModules();
  const db=await import('../db/neon.js');
  try{expect(db.pool.options).toMatchObject({host:'ep-example.us-west-2.aws.neon.tech',ssl:{rejectUnauthorized:true},enableChannelBinding:true});expect(db.pool.options).not.toHaveProperty('connectionString')}
  finally{await db.pool.end()}
  vi.stubEnv('DB_CONNECTION',url+'&channel_binding=require');vi.resetModules();
  await expect(import('../db/neon.js')).rejects.toThrow('PG_TLS_ESTRICTO_CONFIG_INVALIDA');
 });
 it('coordinador opt-in aplica configuración segura y falla antes de conectar si exige binding',async()=>{
  for(const k of Object.keys(process.env))if(k.startsWith('PG')||['NODE_OPTIONS','NODE_EXTRA_CA_CERTS','NODE_TLS_REJECT_UNAUTHORIZED','SSL_CERT_FILE','SSL_CERT_DIR'].includes(k))vi.stubEnv(k,undefined);
  vi.stubEnv('PG_STRICT_TLS_ENABLED','true');let received,connections=0;
  class Client{
   constructor(c){received=c}on(){}async connect(){connections++}async query(q){if(q.includes('pg_try_advisory_lock'))return {rows:[{locked:false}]};throw Error('consulta inesperada')}async end(){}
  }
  expect(await acquireBaileysTenantLease(1,{connectionString:url,Client})).toBeNull();
  expect(received).toMatchObject({host:'ep-example.us-west-2.aws.neon.tech',ssl:{rejectUnauthorized:true},enableChannelBinding:true});expect(received).not.toHaveProperty('connectionString');expect(connections).toBe(1);
  await expect(acquireBaileysTenantLease(1,{connectionString:url+'&channel_binding=require',Client})).rejects.toThrow('PG_TLS_ESTRICTO_CONFIG_INVALIDA');expect(connections).toBe(1);
 });
 it('coordinador legado conserva compatibilidad cuando flag está apagado',async()=>{
  vi.stubEnv('PG_STRICT_TLS_ENABLED','false');let received;
  class Client{constructor(c){received=c}on(){}async connect(){}async query(){return {rows:[{locked:false}]}}async end(){}}
  await acquireBaileysTenantLease(1,{connectionString:'postgresql://user:fake@localhost/base?sslmode=require',Client});
  expect(received.connectionString).toContain('uselibpqcompat=true');
 });
});
