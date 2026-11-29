/** Adaptador experimental: asegura que cada escritura del estado use el fencing PG. */
import {withTransaction} from '../db/neon.js';
import {usePostgresTenantAuthState} from './baileysTenantAuthPostgres.js';
import {validateBaileysFence,withBaileysTenantFence} from './baileysTenantFence.js';
export async function useFencedPostgresTenantAuthState(tenantId,{fence,assertOwnership,transaction=withTransaction,...options}={}){
 validateBaileysFence(fence);
 if(fence.tenantId!==tenantId)throw Error('Fencing de otro tenant');
 return usePostgresTenantAuthState(tenantId,{...options,assertOwnership,
  transaction:work=>withBaileysTenantFence({fence,transaction,work})});
}
