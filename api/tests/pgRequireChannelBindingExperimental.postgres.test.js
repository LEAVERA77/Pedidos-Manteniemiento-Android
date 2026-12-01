/* Servidor TLS de pruebas local explícito, nunca Neon. Certificado de fixture. */
import {describe,it,expect} from 'vitest';
import {readFileSync} from 'node:fs';
import net from 'node:net';
import tls from 'node:tls';
import {ExperimentalChannelBindingClient as Client} from '../db/pgRequireChannelBindingExperimental.js';
const cert=process.env.PG_CHANNEL_BIND_TEST_CERT||'';
if(cert && cert!=='/home/user/pg-test-cert.pem')throw Error('Solo fixture local explícita');
const opts=()=>({host:'127.0.0.1',port:55443,user:'gn_channel_test',password:'test-only-password',database:'campo_offline_test',enableChannelBinding:true,connectionTimeoutMillis:3000,ssl:{rejectUnauthorized:true,servername:'localhost',ca:readFileSync(cert)}});
async function attempt(options){const c=new Client(options);try{await c.connect();return (await c.query('SELECT 1 AS n')).rows[0].n}finally{await c.end().catch(()=>{})}}
describe.skipIf(!cert)('SCRAM-PLUS con TLS y PostgreSQL local',()=>{
 it('conecta únicamente después de SCRAM-PLUS verificado',async()=>{expect(await attempt(opts())).toBe(1)});
 it('rechaza autenticación trust antes de entregar la conexión',async()=>{await expect(attempt({...opts(),user:'gn_channel_trust'})).rejects.toThrow()});
 it('rechaza contraseña incorrecta aunque el servidor ofrezca PLUS',async()=>{await expect(attempt({...opts(),password:'incorrecta'})).rejects.toThrow()});
 it('un servidor TLS que ofrece solo SCRAM sin PLUS no recibe respuesta de contraseña',async()=>{
  const context=tls.createSecureContext({cert:readFileSync(cert),key:readFileSync('/home/user/pg-test-key.pem')});
  let messages=0,offered=false,rawSocket,tlsSocket;
  const server=net.createServer(socket=>{
   rawSocket=socket;socket.once('data',()=>{
    socket.write('S');tlsSocket=new tls.TLSSocket(socket,{isServer:true,secureContext:context});
    tlsSocket.on('error',()=>{});tlsSocket.on('data',()=>{
     if(offered){messages++;return}offered=true;
     const mechanisms=Buffer.from('SCRAM-SHA-256\0\0'),packet=Buffer.alloc(9+mechanisms.length);
     packet[0]='R'.charCodeAt(0);packet.writeInt32BE(8+mechanisms.length,1);packet.writeInt32BE(10,5);mechanisms.copy(packet,9);tlsSocket.write(packet);
    });
   });socket.on('error',()=>{});
  });
  await new Promise((resolve,reject)=>server.listen(0,'127.0.0.1',resolve).once('error',reject));
  try{
   await expect(attempt({...opts(),port:server.address().port})).rejects.toThrow();
   await new Promise(resolve=>setTimeout(resolve,50));expect(offered).toBe(true);expect(messages).toBe(0);
  }finally{tlsSocket?.destroy();rawSocket?.destroy();await new Promise(resolve=>server.close(resolve))}
 });
 it('rechaza nombre de certificado y CA incorrectos',async()=>{
  await expect(attempt({...opts(),ssl:{...opts().ssl,servername:'otro.example'}})).rejects.toThrow();
  await expect(attempt({...opts(),ssl:{rejectUnauthorized:true,servername:'localhost'}})).rejects.toThrow();
 });
});
