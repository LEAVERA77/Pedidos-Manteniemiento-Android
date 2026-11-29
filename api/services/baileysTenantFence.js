/** Fencing experimental SOLO para operaciones ejecutadas dentro de esta transacción. */
const MAX_EPOCH=9223372036854775807n;
export function validateBaileysFence(fence){
 if(!fence || !Number.isSafeInteger(fence.tenantId) || fence.tenantId<1 || fence.tenantId>2147483647 ||
    typeof fence.generation!=='string' || !/^[1-9]\d{0,18}$/.test(fence.generation) || BigInt(fence.generation)>MAX_EPOCH ||
    typeof fence.instanceId!=='string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(fence.instanceId))
  throw Error('Token de fencing Baileys inválido');
 return fence;
}
/**
 * El lock dura hasta COMMIT/ROLLBACK de transaction. La toma de un nuevo token
 * usa la misma fila; no se puede declarar nuevo dueño mientras esta mutación
 * anterior conserva la fila. work debe ser código interno, no SQL de usuario.
 */
export async function withBaileysTenantFence({fence,transaction,work}){
 validateBaileysFence(fence);
 if(typeof transaction!=='function'||typeof work!=='function')throw Error('Transacción de fencing inválida');
 return transaction(async db=>{
  const r=await db.query(`SELECT f.generation::text AS generation, i.instance_id::text AS instance_id
   FROM public.baileys_tenant_fence f CROSS JOIN public.baileys_tenant_fence_identity i
   WHERE f.tenant_id=$1 AND i.singleton=TRUE FOR UPDATE OF f`,[fence.tenantId]);
  if(r.rows.length!==1||r.rows[0].generation!==fence.generation||r.rows[0].instance_id!==fence.instanceId)throw Error('Token de fencing Baileys obsoleto');
  return work(db);
 });
}
