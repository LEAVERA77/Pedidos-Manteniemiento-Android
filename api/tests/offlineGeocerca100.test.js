import {describe,it,expect} from 'vitest';
import * as backend from '../services/offlineGeocerca100.js';
import * as frontend from '../../app/src/main/assets/modules/offline-geocerca-100.js';
const t=1_800_000_000_000,lat=-31.3,lng=-60.1,delta=m=>m/6371000*180/Math.PI;
const gps=(changes={})=>({lat,lng,timestamp:t,accuracy:5,fuente:'gps',...changes});
const payload=(g=gps(),extra={})=>({latitudPedido:lat,longitudPedido:lng,gps:g,horaEventoMs:t,...extra});
for(const [name,mod] of [['backend',backend],['frontend',frontend]])describe(`geocerca experimental 100 m ${name}`,()=>{
 it('acepta ubicación cercana con distancia estimada, sin sumar precisión',()=>{
  const v=mod.validarCapturaGeocerca100(payload(gps({lat:lat+delta(95),accuracy:30})));
  expect(v.ok).toBe(true);expect(v.distancia_metros).toBeGreaterThan(94.9);
 });
 it('bloquea fuera del radio',()=>{
  expect(mod.validarCapturaGeocerca100(payload(gps({lat:lat+delta(100.1)}))).razon).toBe('fuera_de_radio');
  expect(mod.validarCapturaGeocerca100(payload(gps({lat:lat+delta(99.9)}))).ok).toBe(true);
 });
 it('acepta precisión informada hasta 100 m y rechaza peor, ausente o no numérica',()=>{
  expect(mod.validarCapturaGeocerca100(payload(gps({accuracy:100}))).ok).toBe(true);
  for(const v of [100.01,null,-1,Infinity,'5'])expect(mod.validarCapturaGeocerca100(payload(gps({accuracy:v}))).ok).toBe(false);
 });
 it('rechaza GPS viejo, excesivamente futuro y fuentes distintas',()=>{
  expect(mod.validarCapturaGeocerca100(payload(gps({timestamp:t-60001}))).razon).toBe('gps_no_reciente');
  expect(mod.validarCapturaGeocerca100(payload(gps({timestamp:t+5001}))).razon).toBe('gps_no_reciente');
  expect(mod.validarCapturaGeocerca100(payload(gps({fuente:'network'}))).razon).toBe('gps_no_verificable');
  expect(mod.validarCapturaGeocerca100(payload(gps({timestamp:t-60000}))).ok).toBe(true);
 });
 it('rechaza coordenadas ausentes, ambiguas y fuera de rango',()=>{
  for(const v of [null,'',NaN,Infinity,91])expect(mod.validarCapturaGeocerca100(payload(gps(),{latitudPedido:v})).ok).toBe(false);
  for(const v of [null,'',NaN,181])expect(mod.validarCapturaGeocerca100(payload(gps({lng:v}))).ok).toBe(false);
 });
 it('exige capturas independientes para inicio y cierre sin alterar el diario',()=>{
  const fecha=new Date(t).toISOString();const a={tipo:'inicio',fecha,gps:gps()};const cierre={tipo:'cierre',fecha,gps:gps({lat:lat+delta(99),accuracy:100})};
  const eventos=[a,{tipo:'avance',fecha},cierre],antes=JSON.stringify(eventos);
  expect(mod.validarEventosGeocerca100({latitudPedido:lat,longitudPedido:lng,eventos})).toEqual({ok:true});
  expect(JSON.stringify(eventos)).toBe(antes);
  const fallido=[a,{tipo:'cierre',fecha,gps:gps({lat:lat+delta(101)})}];
  expect(mod.validarEventosGeocerca100({latitudPedido:lat,longitudPedido:lng,eventos:fallido})).toMatchObject({ok:false,indice:1,tipo:'cierre',razon:'fuera_de_radio'});
 });
 it('un cierre anterior sin GPS queda pendiente para revisión, no se modifica',()=>{
  const eventos=[{tipo:'cierre',fecha:new Date(t).toISOString()}],antes=JSON.stringify(eventos);
  expect(mod.validarEventosGeocerca100({latitudPedido:lat,longitudPedido:lng,eventos})).toMatchObject({ok:false,tipo:'cierre',razon:'gps_no_verificable'});
  expect(JSON.stringify(eventos)).toBe(antes);
 });
 it('resultado simétrico y puntos idénticos',()=>{
  expect(mod.distanciaGeocercaMetros(lat,lng,lat,lng)).toBe(0);
  const x=mod.distanciaGeocercaMetros(lat,lng,lat+0.001,lng+0.001);
  expect(x).toBeCloseTo(mod.distanciaGeocercaMetros(lat+0.001,lng+0.001,lat,lng),7);
 });
});
