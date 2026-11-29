import {describe,it,expect,vi} from 'vitest';
import {readFileSync,existsSync} from 'node:fs';
import {resolve} from 'node:path';
import vm from 'node:vm';

const front=existsSync(resolve('../app.js'))?resolve('../app.js'):resolve('../app/src/main/assets/app.js');
const text=readFileSync(front,'utf8');
const start=text.indexOf('async function heartbeat() {');
const end=text.indexOf('\nfunction iniciarKeepAlive()',start);
if(start<0||end<0)throw Error('No se encontró el heartbeat');
const heartbeat=text.slice(start,end);
function harness({flag=true,token='jwt',base='https://api.invalid',offline=false}={}){
 const probe=vi.fn(async()=> 'ok'),sqlSimple=vi.fn(async()=>({rows:[{ok:1}]}));
 const setModoOffline=vi.fn(),actividad=vi.fn(),sync=vi.fn(),init=vi.fn(),toast=vi.fn();
 const user={id:1,tenant_id:1};
 const c=vm.createContext({window:{APP_CONFIG:{app:{sondaHeartbeatApi:flag}}},app:{u:user},
   modoOffline:offline,NEON_OK:!offline,_sql:()=>{},keepAliveStartTime:0,SESSION_MAX_MS:3600000,
   cerrarSesionPorInactividadSiCorresponde:()=>false,getApiToken:()=>token,getApiBaseUrl:()=>base,
   apiUrl:p=>base+p,sondearSesionApi:probe,sqlSimple,registrarActividadSesionUsuario:actividad,
   setModoOffline,sincronizarOffline:sync,initNeon:init,toast,hayInternet:async()=>false,
   document:{visibilityState:'hidden'},Date,console:{log:vi.fn(),warn:vi.fn()},
   setTimeout:vi.fn(),detenerKeepAlive:vi.fn(),_lastTenantRevalidaNeonMs:0,TENANT_NEON_REVALIDA_MS:60000,
   offlineQueue:()=>[],cargarPedidos:vi.fn(),sincronizarTenantOperativoDesdeMiConfiguracionApi:vi.fn()});
 vm.runInContext(heartbeat,c);
 return {c,probe,sqlSimple,setModoOffline,actividad,sync,init,toast};
}
describe('heartbeat API experimental, sin confundir sesión y disponibilidad SQL',()=>{
 it.each(['ok','no_disponible','sesion_rechazada','contexto_cambiado'])('con flag y resultado %s no ejecuta SQL ni cambia conectividad o cola',async result=>{
  const h=harness({offline:true});h.probe.mockResolvedValue(result);await h.c.heartbeat();
  expect(h.probe).toHaveBeenCalledOnce();const arg=h.probe.mock.calls[0][0];
  expect(arg.token).toBe('jwt');expect(arg.tokenActual()).toBe('jwt');expect(arg.apiUrl('/api/sesion/estado')).toBe('https://api.invalid/api/sesion/estado');
  expect(h.sqlSimple).not.toHaveBeenCalled();expect(h.init).not.toHaveBeenCalled();expect(h.setModoOffline).not.toHaveBeenCalled();
  expect(h.sync).not.toHaveBeenCalled();expect(h.actividad).not.toHaveBeenCalled();expect(h.c.NEON_OK).toBe(false);expect(h.c.modoOffline).toBe(true);
 });
 it('sin token o sin base no manda datos ni recurre al gateway',async()=>{
  for(const options of [{token:null},{base:''}]){const h=harness(options);await h.c.heartbeat();expect(h.probe).not.toHaveBeenCalled();expect(h.sqlSimple).not.toHaveBeenCalled()}
 });
 it('un error inesperado tampoco provoca fallback ni cambia estado',async()=>{
  const h=harness();h.probe.mockRejectedValue(Error('fallo'));await h.c.heartbeat();
  expect(h.sqlSimple).not.toHaveBeenCalled();expect(h.init).not.toHaveBeenCalled();expect(h.setModoOffline).not.toHaveBeenCalled();
 });
 it('flag ausente o no booleano conserva el camino legado',async()=>{
  for(const flag of [false,null,'true']){const h=harness({flag});if(flag===null) delete h.c.window.APP_CONFIG.app.sondaHeartbeatApi;await h.c.heartbeat();expect(h.probe).not.toHaveBeenCalled();expect(h.sqlSimple).toHaveBeenCalledWith('SELECT 1');expect(h.actividad).toHaveBeenCalledOnce()}
 });
 it('no sondea si no hay usuario o se cerró sesión por inactividad',async()=>{
  const a=harness();a.c.app.u=null;await a.c.heartbeat();expect(a.probe).not.toHaveBeenCalled();expect(a.sqlSimple).not.toHaveBeenCalled();
  const b=harness();b.c.cerrarSesionPorInactividadSiCorresponde=()=>true;await b.c.heartbeat();expect(b.probe).not.toHaveBeenCalled();expect(b.sqlSimple).not.toHaveBeenCalled();
 });
});
