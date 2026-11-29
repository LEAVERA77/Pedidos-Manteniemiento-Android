/** Sonda experimental: no arranca WhatsApp ni ejecuta SQL proporcionado por cliente. */
import express from 'express';
import jwt from 'jsonwebtoken';
import {query} from '../db/neon.js';
import {usuariosTenantColumnName} from '../utils/tenantScope.js';
import {tenantHostMiddleware} from '../middleware/tenantHost.js';
import {resolveJwtSecret} from '../utils/jwtSecret.js';

const router=express.Router();
function strictId(x){
 if(typeof x!=='string'&&typeof x!=='number')return null;
 const raw=String(x);if(!/^[1-9]\d*$/.test(raw))return null;
 const n=Number(raw);return Number.isSafeInteger(n)&&n<=2147483647?n:null;
}
router.get('/estado',
 (_req,res,next)=>process.env.API_SESION_ESTADO_ENABLED==='true'?next():res.status(503).json({error:'Sonda no habilitada'}),
 async(req,res,next)=>{
  res.set('Cache-Control','no-store');
  if(Object.keys(req.query||{}).length)return res.status(400).json({error:'No se aceptan filtros'});
  const match=/^Bearer\s+(\S+)$/i.exec(req.get('Authorization')||'');
  let decoded;try{if(!match)throw Error();decoded=jwt.verify(match[1],resolveJwtSecret())}catch(_){return res.status(401).json({error:'Sesión inválida'})}
  const uid=strictId(decoded?.userId??decoded?.sub),tid=strictId(decoded?.tenant_id);
  if(uid==null||tid==null)return res.status(401).json({error:'Sesión inválida'});
  try{
   const col=await usuariosTenantColumnName();
   if(col!=='tenant_id'&&col!=='cliente_id')return res.status(503).json({error:'No se pudo verificar la sesión'});
   const r=await query(`SELECT 1 FROM public.usuarios u JOIN public.clientes c
    ON c.id=u.${col} AND COALESCE(c.activo,TRUE)=TRUE
    WHERE u.id=$1 AND u.${col}=$2 AND u.activo=TRUE LIMIT 1`,[uid,tid],{bypassCache:true});
   if(!r.rows.length)return res.status(401).json({error:'Sesión inválida'});
   req.tenantId=tid;
   return next();
  }catch(_){return res.status(503).json({error:'No se pudo verificar la sesión'})}
 },tenantHostMiddleware,
 (_req,res)=>res.json({ok:true}));
export default router;
