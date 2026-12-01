/**
 * Prototipo experimental para pg 8.20.0. Usa hooks privados: NO activar en
 * producción. Exige TLS validado y finalización SCRAM-SHA-256-PLUS antes de
 * entregar la conexión. No sustituye auditoría ni validación contra Neon.
 */
import pg from 'pg';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const version=require('pg/package.json').version;
const FAIL='PG_CHANNEL_BINDING_REQUERIDO';
export class ExperimentalChannelBindingClient extends pg.Client {
 constructor(config){
  if(version!=='8.20.0'||!config || config.connectionString || config.enableChannelBinding!==true ||
     !config.ssl||config.ssl.rejectUnauthorized!==true || typeof config.ssl.servername!=='string'||!config.ssl.servername)
   throw Error(FAIL);
  super(config);this._plusStarted=false;this._plusVerified=false;this._plusRejected=false;
 }
 _rejectChannel(){
  if(this._plusRejected)return;this._plusRejected=true;
  this.connection.emit('error',new Error(FAIL));this.connection.stream.destroy();
 }
 _handleAuthCleartextPassword(){this._rejectChannel()}
 _handleAuthMD5Password(){this._rejectChannel()}
 _handleAuthSASL(msg){
  const stream=this.connection.stream;
  if(this._plusRejected||this._plusStarted||!stream?.encrypted||stream.authorized!==true||
     !Array.isArray(msg?.mechanisms)||!msg.mechanisms.includes('SCRAM-SHA-256-PLUS'))return this._rejectChannel();
  this._plusStarted=true;
  // Forzar la única opción admitida; la verificación de SCRAM permanece en pg.
  return super._handleAuthSASL({...msg,mechanisms:['SCRAM-SHA-256-PLUS']});
 }
 _handleAuthSASLContinue(msg){
  if(this._plusRejected||!this._plusStarted||this.saslSession?.mechanism!=='SCRAM-SHA-256-PLUS')return this._rejectChannel();
  return super._handleAuthSASLContinue(msg);
 }
 _handleAuthSASLFinal(msg){
  if(this._plusRejected||!this._plusStarted||this.saslSession?.mechanism!=='SCRAM-SHA-256-PLUS')return this._rejectChannel();
  super._handleAuthSASLFinal(msg);
  // pg 8.20.0 deja saslSession=null únicamente si el servidor fue verificado.
  if(this.saslSession===null&&!this._plusRejected)this._plusVerified=true;
 }
 _handleReadyForQuery(msg){
  if(this._plusRejected||!this._plusVerified)return this._rejectChannel();
  return super._handleReadyForQuery(msg);
 }
}
