import {describe,it,expect,beforeEach,afterEach} from 'vitest';
import * as mod from '../../app/src/main/assets/modules/gn-usuario-nombres.js';
describe('prefetch de nombres con ruta opt-in',()=>{
 beforeEach(()=>{globalThis.window={app:{usuariosCache:[],u:{id:999}}};mod.gnResetUsuarioNombresMap()});afterEach(()=>{delete globalThis.window});
 it('usa ruta y nunca SQL ante error',async()=>{let calls=0;window.__gnUsuarioNombresDeps=()=>({usarDirectorioApi:()=>true,modoOffline:()=>false,fetchDirectorioNombres:async()=>{throw Error('sin API')},sqlSimple:()=>calls++});await mod.gnPrefetchNombresPedidoDetalle({uc:12});expect(calls).toBe(0);expect(mod.gnNombreUsuarioDisplay(12)).toBe('Usuario #12')});
 it('guarda solo IDs solicitados sin necesitar Neon',async()=>{window.__gnUsuarioNombresDeps=()=>({usarDirectorioApi:()=>true,modoOffline:()=>false,fetchDirectorioNombres:async ids=>{expect(ids).toEqual([12]);return [{id:12,nombre:'Ana'},{id:15,nombre:'Otra'}]}});await mod.gnPrefetchNombresPedidoDetalle({uc:12});expect(mod.gnNombreUsuarioPorId(12)).toBe('Ana');expect(mod.gnNombreUsuarioPorId(15)).toBeNull()});
 it('descarta respuestas pendientes tras reset de entidad',async()=>{let resolve;window.__gnUsuarioNombresDeps=()=>({usarDirectorioApi:()=>true,modoOffline:()=>false,fetchDirectorioNombres:()=>new Promise(r=>{resolve=r})});const pending=mod.gnPrefetchNombresPedidoDetalle({uc:12});mod.gnResetUsuarioNombresMap();resolve([{id:12,nombre:'Anterior'}]);await pending;expect(mod.gnNombreUsuarioPorId(12)).toBeNull()});
 it('descarta nombres y respuestas al cambiar JWT',async()=>{
  let token='A',resolve;window.__gnUsuarioNombresDeps=()=>({usarDirectorioApi:()=>true,tokenSesion:()=>token,modoOffline:()=>false,fetchDirectorioNombres:()=>new Promise(r=>{resolve=r})});
  const pending=mod.gnPrefetchNombresPedidoDetalle({uc:12});token='B';resolve([{id:12,nombre:'Anterior'}]);await pending;expect(mod.gnNombreUsuarioPorId(12)).toBeNull();
 });
 it('con opt-in apagado conserva consulta SQL heredada',async()=>{
  let sql='';window.__gnUsuarioNombresDeps=()=>({usarDirectorioApi:()=>false,neonOk:()=>true,modoOffline:()=>false,sqlReady:()=>true,sqlFiltroUsuariosPorTenant:async()=> ' AND tenant_id=1',sqlSimple:async q=>{sql=q;return {rows:[{id:12,nombre:'Heredado'}]}}});
  await mod.gnPrefetchNombresPedidoDetalle({uc:12});expect(sql).toContain('AND tenant_id=1');expect(mod.gnNombreUsuarioPorId(12)).toBe('Heredado');
 });
 it('offline no llama API',async()=>{let calls=0;window.__gnUsuarioNombresDeps=()=>({usarDirectorioApi:()=>true,modoOffline:()=>true,fetchDirectorioNombres:()=>calls++});await mod.gnPrefetchNombresPedidoDetalle({uc:12});expect(calls).toBe(0)});
});
