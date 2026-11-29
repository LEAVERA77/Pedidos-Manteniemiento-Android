/** Solo resumen mínimo experimental; no habilita el gateway ni el runtime. */
import express from 'express';
import jwt from 'jsonwebtoken';
import {createHmac} from 'node:crypto';
import {resolveJwtSecret} from '../utils/jwtSecret.js';
import {tenantHostMiddleware} from '../middleware/tenantHost.js';
import {query} from '../db/neon.js';

const router=express.Router();
function strictId(value){
 if(typeof value!=='string' && typeof value!=='number')return null;
 if(!/^[1-9]\d*$/.test(String(value)))return null;
 const n=Number(value);return Number.isSafeInteger(n)&&n<=2147483647?n:null;
}
function verificarBearer(req,res,next){
 try{
  const match=/^Bearer\s+(\S+)$/i.exec(req.get('Authorization')||'');
  if(!match)throw Error('sin bearer');
  const token=jwt.verify(match[1],resolveJwtSecret());
  const usuarioId=strictId(token?.userId??token?.sub),tenantId=strictId(token?.tenant_id);
  if(!usuarioId||!tenantId)throw Error('identidad inválida');
  req.resumenIdentidad={usuarioId,tenantId};req.tenantId=tenantId;
  next();
 }catch(_){return res.status(401).json({error:'Sesión inválida'});}
}

const MAX_ROWS=500;
// No transportar campos arbitrariamente grandes desde PostgreSQL al proceso Node.
const MAX_FIELD_BYTES=1024;
const FIELDS=['id','numero_pedido','fecha_creacion','estado','avance','prioridad','tipo_trabajo','distribuidor','lat','lng','tecnico_asignado_id'];
const fieldOversize = FIELDS.map(f=>`COALESCE(octet_length(p.${f}::text),0)>${MAX_FIELD_BYTES}`).join(' OR ');
const safeFields = FIELDS.map(f=>`CASE WHEN COALESCE(octet_length(p.${f}::text),0)>${MAX_FIELD_BYTES} THEN NULL ELSE p.${f} END AS ${f}`).join(', ');
router.use((_req,res,next)=>{
 res.set('Cache-Control','no-store');
 return process.env.PEDIDOS_RESUMEN_API_ENABLED==='true' ? next() : res.status(503).json({error:'Resumen experimental deshabilitado'});
});
// No usa businessContextMiddleware: no debe modificar el selector global WA.
router.get('/resumen',verificarBearer,tenantHostMiddleware,async(req,res)=>{
 try{
  const {usuarioId,tenantId}=req.resumenIdentidad;
  if(Object.keys(req.query||{}).length || (req.body!=null && Object.keys(req.body).length))
   return res.status(400).json({error:'No se aceptan filtros ni SQL del cliente'});
  const cols=await query(`SELECT column_name FROM information_schema.columns
   WHERE table_schema='public' AND table_name='usuarios' AND column_name IN ('tenant_id','cliente_id')`,[],{bypassCache:true});
  const names=new Set(cols.rows.map(x=>x.column_name));
  const col=names.has('tenant_id')?'tenant_id':names.has('cliente_id')?'cliente_id':null;
  if(!col)return res.status(503).json({error:'No se pudo verificar el aislamiento'});
  // Una sola sentencia revalida cuenta, rol, entidad y rubro en el mismo
  // snapshot que los pedidos. NO comparte caché con otras peticiones.
  const result=await query(`WITH actor AS (
    SELECT u.id, LOWER(TRIM(u.rol)) AS rol, LOWER(TRIM(c.active_business_type)) AS bt
    FROM public.usuarios u JOIN public.clientes c ON c.id=u.${col}
    WHERE u.id=$1 AND u.${col}=$2 AND u.activo IS TRUE AND c.activo IS TRUE
      AND LOWER(TRIM(u.rol)) IN ('admin','administrador','tecnico','técnico','supervisor')
   )
   SELECT CASE WHEN a.bt IN ('electricidad','agua','municipio') THEN a.bt ELSE NULL END AS bt,
    legacy.incompleto, p.excesivo, ${FIELDS.map(f=>`p.${f}`).join(', ')}
   FROM actor a
   CROSS JOIN LATERAL (
    SELECT EXISTS(SELECT 1 FROM public.pedidos l WHERE l.tenant_id=$2
      AND (a.rol IN ('admin','administrador') OR l.tecnico_asignado_id=a.id)
      AND (l.business_type IS NULL OR l.business_type::text NOT IN ('electricidad','agua','municipio'))) AS incompleto
   ) legacy
   LEFT JOIN LATERAL (
    SELECT (${fieldOversize}) AS excesivo, ${safeFields}
    FROM public.pedidos p WHERE p.tenant_id=$2 AND p.business_type=a.bt
      AND (a.rol IN ('admin','administrador') OR p.tecnico_asignado_id=a.id)
    ORDER BY p.id DESC LIMIT $3
   ) p ON TRUE`,[usuarioId,tenantId,MAX_ROWS+1],{bypassCache:true});
  if(!result.rows.length)return res.status(403).json({error:'Cuenta, entidad o rol no autorizado'});
  const {bt,incompleto}=result.rows[0];
  if(!['electricidad','agua','municipio'].includes(bt))return res.status(503).json({error:'Rubro no verificable'});
  if(incompleto)return res.status(409).json({error:'Hay pedidos con rubro no verificable; requieren revisión antes de listar'});
  if(result.rows.some(x=>x.excesivo))return res.status(503).json({error:'Resumen demasiado grande'});
  const rows=result.rows.filter(x=>x.id!=null).map(({bt:_bt,incompleto:_incompleto,excesivo:_excesivo,...row})=>row);
  if(rows.length>MAX_ROWS)return res.status(503).json({error:'El resumen requiere paginación'});
  // Limita respuesta y no envía listado parcial. El costo de lectura en BD debe
  // evaluarse con el esquema e índices reales antes de habilitar el flag.
  if(Buffer.byteLength(JSON.stringify(rows),'utf8')>2_000_000)
   return res.status(503).json({error:'Resumen demasiado grande'});
  return res.json({ok:true,business_type:bt,rows});
 }catch(_){
  return res.status(503).json({error:'No se pudo verificar el resumen'});
 }
});
// Una clave derivada con dominio propio impide usar el cursor como JWT de sesión.
const PAGE_SIZE=100;
const cursorKey=()=>createHmac('sha256',resolveJwtSecret()).update('gestornova/pedidos-resumen/cursor/v1').digest();
function parseCursor(raw,identity){
 if(typeof raw!=='string'||raw.length>2048)throw Error('Cursor inválido');
 const data=jwt.verify(raw,cursorKey(),{algorithms:['HS256'],maxAge:'10m'});
 if(data?.kind!=='pedidos-resumen-pagina-v1'||data.usuario!==identity.usuarioId||data.tenant!==identity.tenantId||
    !strictId(data.before)||!['admin','administrador','tecnico','técnico','supervisor'].includes(data.rol)||
    !['electricidad','agua','municipio'].includes(data.bt))throw Error('Cursor inválido');
 return data;
}
// Paginación live, NO snapshot: no sirve por sí sola para reemplazar el caché offline.
router.post('/pagina',verificarBearer,tenantHostMiddleware,async(req,res)=>{
 try{
  if(Object.keys(req.query||{}).length||!req.body||typeof req.body!=='object'||Array.isArray(req.body)||
     Object.keys(req.body).some(k=>k!=='cursor'))return res.status(400).json({error:'Solicitud inválida'});
  const identity=req.resumenIdentidad;
  let cursor=null;
  try{if(req.body.cursor!=null)cursor=parseCursor(req.body.cursor,identity)}catch(_){return res.status(400).json({error:'Cursor inválido o vencido'});}
  const cols=await query(`SELECT column_name FROM information_schema.columns
   WHERE table_schema='public' AND table_name='usuarios' AND column_name IN ('tenant_id','cliente_id')`,[],{bypassCache:true});
  const names=new Set(cols.rows.map(x=>x.column_name));
  const col=names.has('tenant_id')?'tenant_id':names.has('cliente_id')?'cliente_id':null;
  if(!col)return res.status(503).json({error:'No se pudo verificar el aislamiento'});
  // La condición del cursor verifica rol y rubro actuales EN el mismo snapshot.
  const result=await query(`WITH actor AS (
    SELECT u.id, LOWER(TRIM(u.rol)) AS rol, LOWER(TRIM(c.active_business_type)) AS bt
    FROM public.usuarios u JOIN public.clientes c ON c.id=u.${col}
    WHERE u.id=$1 AND u.${col}=$2 AND u.activo IS TRUE AND c.activo IS TRUE
      AND LOWER(TRIM(u.rol)) IN ('admin','administrador','tecnico','técnico','supervisor')
      AND ($4::text IS NULL OR (LOWER(TRIM(u.rol))=$4 AND LOWER(TRIM(c.active_business_type))=$5))
   )
   SELECT a.rol, CASE WHEN a.bt IN ('electricidad','agua','municipio') THEN a.bt ELSE NULL END AS bt,
    legacy.incompleto, p.excesivo, ${FIELDS.map(f=>`p.${f}`).join(', ')}
   FROM actor a
   CROSS JOIN LATERAL (
    SELECT EXISTS(SELECT 1 FROM public.pedidos l WHERE l.tenant_id=$2
      AND (a.rol IN ('admin','administrador') OR l.tecnico_asignado_id=a.id)
      AND (l.business_type IS NULL OR l.business_type::text NOT IN ('electricidad','agua','municipio'))) AS incompleto
   ) legacy
   LEFT JOIN LATERAL (
    SELECT (${fieldOversize}) AS excesivo, ${safeFields}
    FROM public.pedidos p WHERE p.tenant_id=$2 AND p.business_type=a.bt
      AND (a.rol IN ('admin','administrador') OR p.tecnico_asignado_id=a.id)
      AND ($3::bigint IS NULL OR p.id<$3::bigint)
    ORDER BY p.id DESC LIMIT $6
   ) p ON TRUE`,[identity.usuarioId,identity.tenantId,cursor?.before??null,cursor?.rol??null,cursor?.bt??null,PAGE_SIZE+1],{bypassCache:true});
  if(!result.rows.length)return res.status(403).json({error:'Cuenta, entidad o contexto no autorizado'});
  const {rol,bt,incompleto}=result.rows[0];
  if(!['electricidad','agua','municipio'].includes(bt))return res.status(503).json({error:'Rubro no verificable'});
  if(incompleto)return res.status(409).json({error:'Hay pedidos con rubro no verificable; requieren revisión antes de listar'});
  if(result.rows.some(x=>x.excesivo))return res.status(503).json({error:'Página demasiado grande'});
  const records=result.rows.filter(x=>x.id!=null);
  // Sin ID de tipo esperado no se emite un cursor inseguro o una página parcial.
  if(records.some(row=>!strictId(row.id)))return res.status(503).json({error:'Identificador no verificable'});
  const hasMore=records.length>PAGE_SIZE;
  const rows=records.slice(0,PAGE_SIZE).map(({rol:_rol,bt:_bt,incompleto:_inc,excesivo:_exc,...row})=>row);
  if(Buffer.byteLength(JSON.stringify(rows),'utf8')>2_000_000)return res.status(503).json({error:'Página demasiado grande'});
  const next_cursor=hasMore?jwt.sign({kind:'pedidos-resumen-pagina-v1',usuario:identity.usuarioId,tenant:identity.tenantId,
   rol,bt,before:strictId(rows.at(-1).id)},cursorKey(),{algorithm:'HS256',expiresIn:'10m'}):null;
  return res.json({ok:true,business_type:bt,rows,next_cursor,snapshot_consistente:false});
 }catch(_){return res.status(503).json({error:'No se pudo verificar la página'});}
});
export default router;
