/** Ruta experimental sin SQL de cliente; deshabilitada por defecto. */
import express from 'express';
import jwt from 'jsonwebtoken';
import {authMiddleware} from '../middleware/auth.js';
import {tenantHostMiddleware} from '../middleware/tenantHost.js';
import {query} from '../db/neon.js';
import {usuariosTenantColumnName} from '../utils/tenantScope.js';
import {resolveJwtSecret} from '../utils/jwtSecret.js';

const router=express.Router();
const validId=x=>Number.isSafeInteger(x)&&x>0&&x<=2147483647;
function featureGuard(flag){
 return (_req,res,next)=>process.env[flag]==='true'?next():res.status(503).json({error:'Directorio experimental deshabilitado'});
}
// Sin businessContextMiddleware: la lectura no debe modificar el selector de WhatsApp.
function verificarSesion(req){
  const bearer=/^Bearer\s+([^\s]+)$/i.exec(req.get('Authorization')||'');
  const decoded=bearer?jwt.verify(bearer[1],resolveJwtSecret()):null;
  const claim=Number(decoded?.tenant_id),tenantId=Number(req.tenantId),actorId=Number(req.user?.id);
  // No aceptar fallback 1, JWT sin tenant o sesión cuya entidad cambió.
  if(!validId(claim)||!validId(tenantId)||!validId(actorId)||claim!==tenantId||req.jwtTenantClaimStale)return null;
  return {actorId,tenantId};
}
router.post('/nombres',featureGuard('DIRECTORIO_NOMBRES_API_ENABLED'),authMiddleware,tenantHostMiddleware,async(req,res)=>{
 res.set('Cache-Control','no-store');
 try{
  const sesion=verificarSesion(req);
  if(!sesion)return res.status(401).json({error:'Sesión sin entidad verificable'});
  const {actorId,tenantId}=sesion;
  if(!req.body||typeof req.body!=='object'||Array.isArray(req.body)||
     Object.keys(req.body).some(k=>k!=='ids')||!Array.isArray(req.body.ids)||
     req.body.ids.length<1||req.body.ids.length>50||!req.body.ids.every(validId))
   return res.status(400).json({error:'Lista de identificadores inválida'});
  const ids=[...new Set(req.body.ids)];
  const col=await usuariosTenantColumnName();
  if(col!=='tenant_id'&&col!=='cliente_id')return res.status(503).json({error:'Esquema sin aislamiento de entidad'});
  // Una sola sentencia comprueba actor/rol/tenant vigentes y selecciona el destino
  // en el mismo snapshot, sin confiar en filtros, roles ni tenant del cliente.
  const r=await query(`SELECT actor.id AS actor_id, destino.id, CASE WHEN destino.nombre IS NULL OR destino.nombre = '' THEN destino.email ELSE destino.nombre END AS nombre
   FROM public.usuarios actor
   JOIN public.clientes empresa ON empresa.id=actor.${col} AND COALESCE(empresa.activo,TRUE)=TRUE
   LEFT JOIN public.usuarios destino ON destino.${col}=actor.${col} AND destino.id=ANY($3::integer[])
   WHERE actor.id=$1 AND actor.${col}=$2 AND actor.activo=TRUE
     AND LOWER(TRIM(COALESCE(actor.rol,''))) IN ('admin','administrador','tecnico','técnico','supervisor')
   ORDER BY destino.id`,[actorId,tenantId,ids],{bypassCache:true});
  if(!r.rows.length)return res.status(403).json({error:'Entidad o rol no autorizado'});
  return res.json({rows:r.rows.filter(x=>x.id!=null).map(({id,nombre})=>({id,nombre}))});
 }catch(_){return res.status(503).json({error:'No se pudo verificar el directorio'})}
});
// Listado para la caché operativa; se mantiene aparte del buscador de nombres.
// Se incluyen teléfonos por compatibilidad heredada, por lo que requiere revisión
// de privacidad antes de su activación en un entorno real.
router.get('/activos',featureGuard('DIRECTORIO_USUARIOS_API_ENABLED'),authMiddleware,tenantHostMiddleware,async(req,res)=>{
 res.set('Cache-Control','no-store');
 try{
  const sesion=verificarSesion(req);
  if(!sesion)return res.status(401).json({error:'Sesión sin entidad verificable'});
  if(Object.keys(req.query||{}).length)return res.status(400).json({error:'No se aceptan filtros'});
  const col=await usuariosTenantColumnName();
  if(col!=='tenant_id'&&col!=='cliente_id')return res.status(503).json({error:'Esquema sin aislamiento de entidad'});
  const r=await query(`SELECT actor.id AS actor_id, destino.id, destino.nombre, destino.email, destino.rol,
    destino.telefono, destino.telefono_whatsapp, COALESCE(destino.whatsapp_notificaciones,true) AS whatsapp_notificaciones
   FROM public.usuarios actor
   JOIN public.clientes empresa ON empresa.id=actor.${col} AND COALESCE(empresa.activo,TRUE)=TRUE
   LEFT JOIN public.usuarios destino ON destino.${col}=actor.${col} AND destino.activo=TRUE
   WHERE actor.id=$1 AND actor.${col}=$2 AND actor.activo=TRUE
    AND LOWER(TRIM(COALESCE(actor.rol,''))) IN ('admin','administrador','tecnico','técnico','supervisor')
   ORDER BY destino.nombre, destino.id LIMIT 5001`,[sesion.actorId,sesion.tenantId],{bypassCache:true});
  if(!r.rows.length)return res.status(403).json({error:'Entidad o rol no autorizado'});
  if(r.rows.length>5000)return res.status(503).json({error:'Directorio demasiado grande; requiere paginación'});
  return res.json({rows:r.rows.filter(r=>r.id!=null).map(({id,nombre,email,rol,telefono,telefono_whatsapp,whatsapp_notificaciones})=>({id,nombre,email,rol,telefono,telefono_whatsapp,whatsapp_notificaciones}))});
 }catch(_){return res.status(503).json({error:'No se pudo verificar el directorio'})}
});
export default router;
