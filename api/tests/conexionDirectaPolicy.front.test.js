import {describe,it,expect} from 'vitest';
import {fuentesConexionNeon} from '../../app/src/main/assets/modules/gn-sql-cache-client.js';
describe('política opt-in de conexión directa Neon',()=>{
 it('con flag booleano nunca permite la cadena directa ni como fallback',()=>{
  expect(fuentesConexionNeon({apiBase:' https://api.invalid ',directConnectionString:'postgresql://credencial-ficticia',bloquearDirecto:true})).toEqual({apiBase:'https://api.invalid',directConnectionString:''});
  expect(fuentesConexionNeon({apiBase:'',directConnectionString:'postgresql://credencial-ficticia',bloquearDirecto:true})).toEqual({apiBase:'',directConnectionString:''});
 });
 it('sin opt-in conserva la selección heredada',()=>{
  for(const bloquearDirecto of [undefined,false,'true'])expect(fuentesConexionNeon({apiBase:'',directConnectionString:' dummy ',bloquearDirecto})).toEqual({apiBase:'',directConnectionString:'dummy'});
 });
});
