import {beforeEach,afterEach,describe,it,expect,vi} from 'vitest';
import {existsSync} from 'node:fs';import {resolve} from 'node:path';import {pathToFileURL} from 'node:url';
const f=existsSync(resolve('../offline.js'))?resolve('../offline.js'):resolve('../app/src/main/assets/offline.js');
const {enqueueOffline,OQ_KEY,offlineSave,offlineQueueVerificada,validarLoteOffline,conciliarColaOffline}=await import(pathToFileURL(f).href);
let m,storage;
beforeEach(()=>{m=new Map();storage={getItem:k=>m.get(k)??null,setItem:(k,v)=>m.set(k,String(v))};vi.stubGlobal('localStorage',storage);vi.stubGlobal('document',{getElementById:()=>null})});
afterEach(()=>vi.unstubAllGlobals());
describe('guardar en cola heredada sin pérdida silenciosa',()=>{
 it('agrega y verifica la operación preservando los elementos previos',()=>{
  m.set(OQ_KEY,JSON.stringify([{_offlineId:'anterior',tipo:'UPDATE'}]));enqueueOffline({tipo:'INSERT',query:'dato ficticio'});
  const q=JSON.parse(m.get(OQ_KEY));expect(q).toHaveLength(2);expect(q[0]._offlineId).toBe('anterior');expect(q[1]).toMatchObject({tipo:'INSERT',query:'dato ficticio'});expect(q[1]._offlineId).toMatch(/^off_/);
 });
 it.each(['{corrupto','null','{}','42'])('no reemplaza cola ilegible: %s',raw=>{
  m.set(OQ_KEY,raw);const write=vi.spyOn(storage,'setItem');expect(()=>enqueueOffline({tipo:'INSERT'})).toThrow(/no se modificó/i);
  expect(write).not.toHaveBeenCalled();expect(m.get(OQ_KEY)).toBe(raw);
 });
 it('propaga cuota agotada y deja la cola previa sin modificar',()=>{
  const old='[{"_offlineId":"anterior"}]';m.set(OQ_KEY,old);storage.setItem=()=>{throw Error('quota')};
  expect(()=>enqueueOffline({tipo:'UPDATE'})).toThrow(/no se pudo confirmar/i);expect(m.get(OQ_KEY)).toBe(old);
 });
 it('no informa éxito si el almacenamiento no confirma lo escrito',()=>{
  storage.setItem=()=>{};expect(()=>enqueueOffline({tipo:'INSERT'})).toThrow(/no se pudo confirmar/i);expect(m.has(OQ_KEY)).toBe(false);
 });
 it('informa que el resultado es incierto si la lectura posterior falla',()=>{
  const get=storage.getItem;let n=0;storage.getItem=k=>{if(++n===2)throw Error('lectura falló');return get(k)};
  expect(()=>enqueueOffline({tipo:'INSERT'})).toThrow(/revisá la cola antes de reintentar/i);expect(m.has(OQ_KEY)).toBe(true);
 });
 it('un error del indicador visual no convierte un guardado confirmado en error',()=>{
  document.getElementById=()=>{throw Error('UI no disponible')};expect(()=>enqueueOffline({tipo:'UPDATE'})).not.toThrow();expect(JSON.parse(m.get(OQ_KEY))).toHaveLength(1);
 });
 it('valida sin descartar lote con IDs ausentes o duplicados',()=>{
  for(const q of [[{tipo:'INSERT'}],[{_offlineId:'x'},{_offlineId:'x'}]])expect(()=>validarLoteOffline(q)).toThrow(/identificador único/);
 });
 it('conserva cambios simultáneos y duplicados nuevos al reconciliar',()=>{
  const a={_offlineId:'a',tipo:'INSERT',query:'vieja'},b={_offlineId:'b',tipo:'UPDATE'},nuevo={_offlineId:'c',tipo:'INSERT'};
  const actualizado={...a,query:'editada'},duplicado={...a};
  const out=conciliarColaOffline([a,b],[a,b,nuevo,actualizado,duplicado,{tipo:'UPDATE'}],[b]);
  expect(out).toEqual([b,nuevo,actualizado,duplicado,{tipo:'UPDATE'}]);
 });
 it('el guardado directo no oculta error ni lee cola ilegible como vacía',()=>{
  m.set(OQ_KEY,'{corrupto');expect(()=>offlineQueueVerificada()).toThrow(/no se modificó/);
  storage.setItem=()=>{throw Error('quota')};expect(()=>offlineSave([])).toThrow(/no se pudo confirmar/i);expect(m.get(OQ_KEY)).toBe('{corrupto');
 });

});
