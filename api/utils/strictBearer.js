/** Identidad firmada y estricta para rutas experimentales; no autoriza por sí sola. */
import jwt from 'jsonwebtoken';
import {resolveJwtSecret} from './jwtSecret.js';
export function strictId(value){
 if(typeof value!=='string' && typeof value!=='number')return null;
 if(!/^[1-9]\d*$/.test(String(value)))return null;
 const n=Number(value);return Number.isSafeInteger(n)&&n<=2147483647?n:null;
}
export function verificarBearerEstricto(req,res,next){
 try{
  const match=/^Bearer\s+(\S+)$/i.exec(req.get('Authorization')||'');
  if(!match)throw Error('sin bearer');
  const token=jwt.verify(match[1],resolveJwtSecret());
  const usuarioId=strictId(token?.userId??token?.sub),tenantId=strictId(token?.tenant_id);
  if(!usuarioId||!tenantId)throw Error('identidad inválida');
  req.identidadEstricta={usuarioId,tenantId};req.tenantId=tenantId;
  next();
 }catch(_){return res.status(401).json({error:'Sesión inválida'});}
}
