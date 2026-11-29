import {describe,it,expect,vi,beforeEach,afterEach} from 'vitest';
import express from 'express';
import request from 'supertest';
import jwt from 'jsonwebtoken';
const query=vi.fn();
vi.mock('../db/neon.js',()=>({query:(...args)=>query(...args)}));
import router from '../routes/estadoSesion.js';
import {resolveJwtSecret} from '../utils/jwtSecret.js';
const app=express();app.use('/api/sesion',router);
const token=(payload,options={})=>jwt.sign(payload,resolveJwtSecret(),options);
describe('sonda experimental de sesión',()=>{
 const prev=process.env.API_SESION_ESTADO_ENABLED;
 beforeEach(()=>{query.mockReset();delete process.env.API_SESION_ESTADO_ENABLED});
 afterEach(()=>{if(prev===undefined)delete process.env.API_SESION_ESTADO_ENABLED;else process.env.API_SESION_ESTADO_ENABLED=prev});
 it('por defecto 503 sin consultar la base',async()=>{await request(app).get('/api/sesion/estado').expect(503);expect(query).not.toHaveBeenCalled()});
 it('distingue fallo de base de credencial inválida y no expone error',async()=>{
  process.env.API_SESION_ESTADO_ENABLED='true';query.mockRejectedValue(Error('información interna sensible'));
  const r=await request(app).get('/api/sesion/estado').set('Authorization','Bearer '+token({userId:1,tenant_id:1})).expect(503);
  expect(JSON.stringify(r.body)).not.toContain('información interna');
  query.mockClear();await request(app).get('/api/sesion/estado').set('Authorization','Bearer alterado').expect(401);expect(query).not.toHaveBeenCalled();
 });
 it('rechaza claims faltantes o tipos engañosos y JWT vencido antes de DB',async()=>{
  process.env.API_SESION_ESTADO_ENABLED='true';
  for(const t of [token({userId:1}),token({userId:true,tenant_id:1}),token({userId:1,tenant_id:true}),token({userId:1,tenant_id:1},{expiresIn:-1})])
   await request(app).get('/api/sesion/estado').set('Authorization','Bearer '+t).expect(401);
  expect(query).not.toHaveBeenCalled();
 });
});
