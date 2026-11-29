import {describe,it,expect} from 'vitest';
import {sondearSesionApi} from '../../app/src/main/assets/modules/sonda-sesion-api.js';
const setup=(fetchFn,tokenActual=()=> 't',timeoutMs=100)=>({apiUrl:p=>'https://api.invalid'+p,token:'t',tokenActual,fetchFn,timeoutMs});
const response=(status,data)=>({status,json:async()=>data});
describe('sonda experimental de sesión sin SQL ni efectos',()=>{
 it('envía únicamente el token al endpoint acotado y no permite redirecciones',async()=>{
  let args;const result=await sondearSesionApi(setup(async(...x)=>{args=x;return response(200,{ok:true})}));
  expect(result).toBe('ok');expect(args[0]).toBe('https://api.invalid/api/sesion/estado');expect(args[1]).toMatchObject({method:'GET',cache:'no-store',credentials:'omit',redirect:'error',headers:{Authorization:'Bearer t'}});
 });
 it('distingue rechazo de sesión de fallo de servicio y respuesta inválida',async()=>{
  for(const code of [401,403])expect(await sondearSesionApi(setup(async()=>response(code,{})))).toBe('sesion_rechazada');
  for(const code of [400,500,503])expect(await sondearSesionApi(setup(async()=>response(code,{})))).toBe('no_disponible');
  expect(await sondearSesionApi(setup(async()=>response(200,{ok:false})))).toBe('no_disponible');
 });
 it('limita espera de red y lectura del body',async()=>{
  expect(await sondearSesionApi(setup(()=>new Promise(()=>{}),()=> 't',10))).toBe('no_disponible');
  expect(await sondearSesionApi(setup(async()=>({status:200,json:()=>new Promise(()=>{})}),()=> 't',10))).toBe('no_disponible');
 });
 it('descarta respuesta y errores después de cambio de token',async()=>{
  let current='t';const args=setup(async()=>{current='otro';return response(200,{ok:true})},()=>current);
  expect(await sondearSesionApi(args)).toBe('contexto_cambiado');
  current='t';args.fetchFn=async()=>{current='otro';throw Error('red')};expect(await sondearSesionApi(args)).toBe('contexto_cambiado');
 });
});
