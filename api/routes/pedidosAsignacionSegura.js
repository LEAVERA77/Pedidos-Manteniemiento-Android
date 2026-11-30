/** Asignación experimental atómica: sin WhatsApp, sin SQL del cliente, apagada por defecto. */
import express from 'express';
import {createHash} from 'node:crypto';
import {query,withTransaction} from '../db/neon.js';
import {strictId,verificarBearerEstricto} from '../utils/strictBearer.js';
import {tenantHostMiddleware} from '../middleware/tenantHost.js';
const router=express.Router();
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const fields=['operacion_id','business_type','tecnico_id','esperado_tecnico_id','esperado_estado','esperado_version'];
const err=(statusCode,msg)=>Object.assign(Error(msg),{statusCode});
// UUID opaco emitido por el servidor. Nunca se convierte a Number ni a fecha.
const VERSION=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
async function comprobarVersion(db){
 // Protege contra DDL concurrente; no protege contra un owner malicioso.
 await db.query('LOCK TABLE public.pedidos IN ACCESS SHARE MODE');
 const r=await db.query(`SELECT 1 FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
  JOIN pg_catalog.pg_attribute a ON a.attrelid=c.oid
  JOIN pg_catalog.pg_trigger t ON t.tgrelid=c.oid
  JOIN pg_catalog.pg_proc f ON f.oid=t.tgfoid
  JOIN pg_catalog.pg_namespace fn ON fn.oid=f.pronamespace
  WHERE n.nspname='public' AND c.relname='pedidos' AND c.relkind IN ('r','p')
   AND a.attname='version_control_segura' AND a.atttypid='pg_catalog.uuid'::regtype AND a.attnotnull AND NOT a.attisdropped
   AND t.tgname='pedidos_version_control_segura_trg' AND t.tgenabled='A' AND t.tgtype=23 AND NOT t.tgisinternal
   AND fn.nspname='public' AND f.proname='pedidos_version_control_segura_fn'`);
 if(r.rows.length!==1)throw Error('Versión no verificable');
}
router.use((_req,res,next)=>{res.set('Cache-Control','no-store');return process.env.ASIGNACION_PEDIDO_SEGURA_ENABLED==='true'?next():res.status(503).json({error:'Asignación experimental deshabilitada'});});
// Lectura puntual para preparar una operación; no sustituye el listado ni es snapshot offline.
router.get('/:id/version',verificarBearerEstricto,tenantHostMiddleware,async(req,res)=>{
 const id=strictId(req.params.id);
 if(!id||Object.keys(req.query||{}).length||(req.body!=null&&Object.keys(req.body).length))
  return res.status(400).json({error:'Solicitud inválida'});
 try{
  const {usuarioId,tenantId}=req.identidadEstricta;
  const cols=await query(`SELECT column_name FROM information_schema.columns WHERE table_schema='public'
   AND table_name='usuarios' AND column_name IN ('tenant_id','cliente_id')`,[],{bypassCache:true});
  const names=new Set(cols.rows.map(x=>x.column_name)),col=names.has('tenant_id')?'tenant_id':names.has('cliente_id')?'cliente_id':null;
  if(!col)throw Error('Organización no verificable');
  const result=await withTransaction(async db=>{
   await comprobarVersion(db);
   const actor=await db.query(`SELECT u.rol,c.active_business_type FROM public.usuarios u JOIN public.clientes c ON c.id=u.${col}
    WHERE u.id=$1 AND u.${col}=$2 AND u.activo IS TRUE AND c.activo IS TRUE FOR SHARE OF u,c`,[usuarioId,tenantId]);
   const a=actor.rows[0],rol=String(a?.rol||'').trim().toLowerCase();
   if(!a||!['admin','administrador'].includes(rol))throw err(403,'Cuenta u organización no autorizada');
   if(!['electricidad','agua','municipio'].includes(a.active_business_type))throw err(409,'Rubro no verificable');
   const pedido=await db.query(`SELECT id,estado,tecnico_asignado_id,version_control_segura::text AS version
    FROM public.pedidos WHERE id=$1 AND tenant_id=$2 AND business_type=$3 FOR SHARE`,[id,tenantId,a.active_business_type]);
   if(!pedido.rows.length)throw err(404,'Pedido no disponible');
   const row=pedido.rows[0];
   if(!VERSION.test(row.version))throw Error('Versión inválida');
   return {pedido_id:id,business_type:a.active_business_type,estado:row.estado,tecnico_id:row.tecnico_asignado_id,version:row.version};
  });
  return res.json({ok:true,...result});
 }catch(e){
  if([403,404,409].includes(e?.statusCode))return res.status(e.statusCode).json({error:e.message});
  return res.status(503).json({error:'No se pudo verificar la versión del pedido'});
 }
});
router.post('/:id',verificarBearerEstricto,tenantHostMiddleware,async(req,res)=>{
 const pedidoId=strictId(req.params.id),b=req.body;
 if(!pedidoId||!b||typeof b!=='object'||Array.isArray(b)||Object.keys(req.query||{}).length||
    Object.keys(b).length!==fields.length||fields.some(k=>!Object.hasOwn(b,k))||
    typeof b.operacion_id!=='string'||!UUID.test(b.operacion_id)||!['electricidad','agua','municipio'].includes(b.business_type)||
    !['Pendiente','Asignado','En ejecución','EnProgreso'].includes(b.esperado_estado)||typeof b.esperado_version!=='string'||!VERSION.test(b.esperado_version)||
    (b.tecnico_id!==null&&(!Number.isSafeInteger(b.tecnico_id)||!strictId(b.tecnico_id)))||
    (b.esperado_tecnico_id!==null&&(!Number.isSafeInteger(b.esperado_tecnico_id)||!strictId(b.esperado_tecnico_id)))||
    b.tecnico_id===b.esperado_tecnico_id)
  return res.status(400).json({error:'Solicitud de asignación inválida'});
 try{
  const {usuarioId,tenantId}=req.identidadEstricta;
  const cols=await query(`SELECT column_name FROM information_schema.columns WHERE table_schema='public'
    AND table_name='usuarios' AND column_name IN ('tenant_id','cliente_id')`,[],{bypassCache:true});
  const names=new Set(cols.rows.map(x=>x.column_name)),col=names.has('tenant_id')?'tenant_id':names.has('cliente_id')?'cliente_id':null;
  if(!col)return res.status(503).json({error:'No se pudo verificar la organización'});
  // La estructura y el orden se fijan en servidor; no se almacena el cuerpo.
  const digest=createHash('sha256').update(JSON.stringify(['asignacion-v1',pedidoId,b.business_type,b.tecnico_id,
    b.esperado_tecnico_id,b.esperado_estado,b.esperado_version])).digest('hex');
  const result=await withTransaction(async db=>{
   await comprobarVersion(db);
   const actor=await db.query(`SELECT u.rol,c.active_business_type FROM public.usuarios u JOIN public.clientes c ON c.id=u.${col}
    WHERE u.id=$1 AND u.${col}=$2 AND u.activo IS TRUE AND c.activo IS TRUE FOR SHARE OF u,c`,[usuarioId,tenantId]);
   const a=actor.rows[0],rol=String(a?.rol||'').trim().toLowerCase();
   if(!a||!['admin','administrador'].includes(rol))throw err(403,'Cuenta u organización no autorizada');
   if(a.active_business_type!==b.business_type)throw err(409,'El rubro cambió; actualizá la sesión');
   const inserted=await db.query(`INSERT INTO public.pedido_asignacion_operaciones_seguras(tenant_id,usuario_id,operacion_id,contenido_hash)
    VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING RETURNING 1`,[tenantId,usuarioId,b.operacion_id,digest]);
   if(!inserted.rows.length){
    const prior=await db.query(`SELECT contenido_hash,resultado FROM public.pedido_asignacion_operaciones_seguras
     WHERE tenant_id=$1 AND usuario_id=$2 AND operacion_id=$3 FOR UPDATE`,[tenantId,usuarioId,b.operacion_id]);
    if(prior.rows[0]?.contenido_hash?.trim()!==digest)throw err(409,'El identificador ya pertenece a otra operación');
    const result=prior.rows[0]?.resultado;
    if(!result||result.pedido_id!==pedidoId||!Number.isSafeInteger(result.notificaciones))throw Error('Resultado previo no verificable');
    return {...result,repetida:true};
   }
   const p=await db.query(`SELECT id,tecnico_asignado_id,estado,usuario_inicio_id,fecha_inicio::text AS fecha_inicio_valor,
    version_control_segura = $4::uuid AS version_ok
    FROM public.pedidos WHERE id=$1 AND tenant_id=$2 AND business_type=$3 FOR UPDATE`,[pedidoId,tenantId,b.business_type,b.esperado_version]);
   const row=p.rows[0];if(!row)throw err(404,'Pedido no disponible');
   if(row.estado!==b.esperado_estado||row.tecnico_asignado_id!==b.esperado_tecnico_id||row.version_ok!==true)
    throw err(409,'El pedido cambió; actualizá antes de asignar');
   const enEjecucion=['En ejecución','EnProgreso'].includes(row.estado);
   if((row.estado==='Pendiente'&&row.tecnico_asignado_id!==null)||
      ((row.estado==='Asignado'||enEjecucion)&&row.tecnico_asignado_id===null))
    throw err(409,'La asignación histórica requiere revisión');
   if(enEjecucion&&b.tecnico_id===null)throw err(409,'No se puede desasignar un pedido en ejecución');
   // Mantiene el estado crudo y la auditoría de inicio anteriores; no reescribe historia.
   const estadoNuevo=enEjecucion?row.estado:(b.tecnico_id===null?'Pendiente':'Asignado');
   const targetIds=[...new Set([b.tecnico_id,b.esperado_tecnico_id].filter(x=>x!==null))].sort((x,y)=>x-y);
   const targets=await db.query(`SELECT id,rol,activo FROM public.usuarios WHERE ${col}=$1 AND id=ANY($2::integer[])
    ORDER BY id FOR SHARE`,[tenantId,targetIds]);
   if(targets.rows.length!==targetIds.length || targets.rows.some(u=>u.activo!==true||!['tecnico','técnico','supervisor'].includes(String(u.rol||'').trim().toLowerCase())))
    throw err(409,'Técnico no verificable; requiere revisión');
   const change=await db.query(`UPDATE public.pedidos SET tecnico_asignado_id=$3,fecha_asignacion=CASE WHEN $3::integer IS NULL THEN NULL ELSE clock_timestamp() END,
    estado=$5
    WHERE id=$1 AND tenant_id=$2 AND business_type=$4 RETURNING id,tecnico_asignado_id,estado,version_control_segura::text AS version,
    usuario_inicio_id IS NOT DISTINCT FROM $6 AS usuario_inicio_ok,
    fecha_inicio IS NOT DISTINCT FROM $7 AS fecha_inicio_ok`,[pedidoId,tenantId,b.tecnico_id,b.business_type,estadoNuevo,row.usuario_inicio_id,row.fecha_inicio_valor]);
   if(change.rows.length!==1||!VERSION.test(change.rows[0].version)||change.rows[0].version===b.esperado_version)throw Error('Actualización no verificable');
   // Un trigger del esquema real transforma la primera asignación en EnProgreso.
   // No confirmar ni notificar una transición distinta a la acordada.
   if(change.rows[0].tecnico_asignado_id!==b.tecnico_id||change.rows[0].estado!==estadoNuevo||
     change.rows[0].usuario_inicio_ok!==true||change.rows[0].fecha_inicio_ok!==true)
    throw err(409,'La base aplicó un estado diferente o modificó datos de inicio; requiere revisión');
   let count=0;
   if(b.esperado_tecnico_id!==null){
    await db.query(`INSERT INTO public.notificaciones_movil(usuario_id,pedido_id,titulo,cuerpo,leida) VALUES($1,$2,$3,$4,FALSE)`,
     [b.esperado_tecnico_id,pedidoId,b.tecnico_id===null?'Pedido desasignado':'Pedido reasignado',`Ya no estás asignado al pedido #${pedidoId}. Revisá el mapa.`]);count++;
   }
   if(b.tecnico_id!==null){
    await db.query(`INSERT INTO public.notificaciones_movil(usuario_id,pedido_id,titulo,cuerpo,leida) VALUES($1,$2,$3,$4,FALSE)`,
     [b.tecnico_id,pedidoId,b.esperado_tecnico_id===null?'Pedido asignado':'Pedido reasignado',`Tenés asignado el pedido #${pedidoId}. Revisá el mapa.`]);count++;
   }
   const result={pedido_id:pedidoId,notificaciones:count};
   await db.query(`UPDATE public.pedido_asignacion_operaciones_seguras SET resultado=$4::jsonb WHERE tenant_id=$1 AND usuario_id=$2 AND operacion_id=$3`,
    [tenantId,usuarioId,b.operacion_id,JSON.stringify(result)]);
   return {...result,repetida:false};
  });
  return res.json({ok:true,operacion_id:b.operacion_id,...result});
 }catch(e){
  if([403,404,409].includes(e?.statusCode))return res.status(e.statusCode).json({error:e.message});
  return res.status(503).json({error:'No se pudo confirmar la asignación; conservá el identificador y reintentá con la misma operación'});
 }
});
export default router;
