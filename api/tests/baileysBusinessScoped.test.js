import {describe,it,expect,vi} from 'vitest';
import {createScopedBusinessResolver as create} from '../staging/baileysBusinessScoped.js';
import {createScopedBaileysTargetResolver} from '../staging/baileysTargetScoped.js';
describe('adaptador de negocio aislado experimental',()=>{
 it('rechaza falta de DB e identificador inválido antes de consultar',async()=>{expect(()=>create()).toThrow('BAILEYS_NEGOCIO_DB_REQUERIDA');const query=vi.fn();await expect(create({query})(0)).rejects.toThrow('BAILEYS_NEGOCIO_TENANT_INVALIDO');expect(query).not.toHaveBeenCalled()});
 it('resuelve dos tenants y target usando solo DB inyectada',async()=>{
  const query=vi.fn(async(sql,args)=>sql.includes('pg_catalog.pg_attribute')?{rows:[{cliente_ok:true,pedido_ok:true}]}:sql.includes('nombre, tipo')?{rows:[{id:args[0],nombre:'Prueba',tipo:'cooperativa_agua',activo:true}]}:{rows:[{id:args[0],active_business_type:args[0]===1?'agua':'municipio'}]});
  const resolve=createScopedBaileysTargetResolver({queryTenant:query,resolveBusiness:create({query})});const [a,b]=await Promise.all([resolve(1),resolve(2)]);
  expect(a).toMatchObject({tenantId:1,businessType:'agua'});expect(b).toMatchObject({tenantId:2,businessType:'municipio'});
 });
 it('rechaza columnas ausentes, filas discordantes, negocio desconocido y error de DB',async()=>{
  const queries=[async()=>({rows:[{cliente_ok:false,pedido_ok:true}]}),async sql=>sql.includes('pg_attribute')?{rows:[{cliente_ok:true,pedido_ok:true}]}:{rows:[{id:2,active_business_type:'agua'}]},async sql=>sql.includes('pg_attribute')?{rows:[{cliente_ok:true,pedido_ok:true}]}:{rows:[{id:1,active_business_type:'invalido'}]},async()=>{throw Error('secreto')}];
  for(const query of queries)await expect(create({query})(1)).rejects.toThrow('BAILEYS_NEGOCIO_NO_VERIFICADO');
 });
});
