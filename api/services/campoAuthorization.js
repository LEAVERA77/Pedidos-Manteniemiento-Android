/** Autorización de la sincronización de campo, dentro de su transacción. */
import jwt from 'jsonwebtoken';
import {resolveJwtSecret} from '../utils/jwtSecret.js';
import {normalizarRubroCliente,rubroNormToBusinessType} from './businessType.js';
const id=v=>{if(typeof v!=='string'&&typeof v!=='number')return null;const s=String(v);if(!/^[1-9]\d*$/.test(s))return null;const n=Number(s);return Number.isSafeInteger(n)&&n<=2147483647?n:null};
function denied(status,message){throw Object.assign(Error(message),{statusCode:status,code:'campo_sesion_no_autorizada'})}
export function validarSesionCampo(req){
 const match=/^Bearer\s+(\S+)$/i.exec(req.get('Authorization')||'');let decoded;
 try{if(!match)throw Error();decoded=jwt.verify(match[1],resolveJwtSecret())}catch{denied(401,'Sesión inválida; el trabajo se conserva.')}
 const usuarioId=id(decoded?.userId??decoded?.sub),tenantId=id(decoded?.tenant_id);
 if(!usuarioId||!tenantId||usuarioId!==id(req.user?.id)||tenantId!==id(req.tenantId)||req.jwtTenantClaimStale)
  denied(401,'La sesión no coincide con la organización; el trabajo se conserva.');
 return {usuarioId,tenantId};
}
export async function verificarActorCampo(db,{usuarioId,tenantId,businessType}){
 const cols=await db.query(`SELECT column_name FROM information_schema.columns
  WHERE table_schema='public' AND table_name='usuarios' AND column_name IN ('tenant_id','cliente_id')`);
 const names=new Set(cols.rows.map(r=>r.column_name));const col=names.has('tenant_id')?'tenant_id':names.has('cliente_id')?'cliente_id':null;
 if(!col)denied(503,'No se pudo verificar la organización; el trabajo se conserva.');
 // Los cambios en usuario o cliente esperan hasta que termine esta transacción.
 const result=await db.query(`SELECT u.rol,c.tipo,c.active_business_type FROM public.usuarios u
  JOIN public.clientes c ON c.id=u.${col}
  WHERE u.id=$1 AND u.${col}=$2 AND u.activo=TRUE AND COALESCE(c.activo,TRUE)=TRUE
  FOR SHARE OF u,c`,[usuarioId,tenantId]);
 const row=result.rows[0];
 const rol=String(row?.rol||'').trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g,'');
 if(!row||!['tecnico','supervisor'].includes(rol))denied(403,'La cuenta o el rol ya no están habilitados; el trabajo se conserva.');
 const active=String(row.active_business_type||'').trim().toLowerCase();
 const current=['electricidad','agua','municipio'].includes(active)?active:rubroNormToBusinessType(normalizarRubroCliente(row.tipo));
 if(current!==businessType)denied(409,'El rubro cambió; el trabajo se conserva para revisión.');
}
