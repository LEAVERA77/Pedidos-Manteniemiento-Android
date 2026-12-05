import {describe,it,expect,vi} from 'vitest';
const m=vi.hoisted(()=>({upload:vi.fn(async()=>({secureUrl:'ok'})),downloadMeta:vi.fn(),downloadWhapi:vi.fn()}));
vi.mock('../services/cloudinary.js',()=>({uploadPedidoImageBufferWithFallback:m.upload,destroyCloudinaryImageBySecureUrl:vi.fn()}));
vi.mock('../services/metaWhatsapp.js',()=>({downloadWhatsAppMediaById:m.downloadMeta}));
vi.mock('../services/whapiWhatsapp.js',()=>({downloadWhapiMediaBuffer:m.downloadWhapi}));
import {runBaileysTenantContext} from '../services/baileysTenantContext.js';
import {storeBaileysMediaBuffer} from '../services/baileysMediaStore.js';
import {whatsappPedidoSubirFotoDesdeMediaId} from '../services/whatsappPedidoFotoHelpers.js';
describe('consumo de imagen en contexto interno tenant',()=>{
 it('bloquea todo consumo y subida mientras no exista transporte aislado',async()=>{
  const media='baileys-media:v2:media-context-test',buffer=Buffer.from('image');
  storeBaileysMediaBuffer(media,buffer,'image/jpeg',{tenantId:1});
  const run=fn=>runBaileysTenantContext({tenantId:1,sendReply:async()=>({ok:true})},fn);
  await expect(run(()=>whatsappPedidoSubirFotoDesdeMediaId(media,'',{tenantId:2}))).rejects.toThrow('baileys_foto_no_aislada');
  await expect(run(()=>whatsappPedidoSubirFotoDesdeMediaId(media,'',{tenantId:1,directUrl:'https://example.com/x'}))).rejects.toThrow('baileys_foto_no_aislada');
  await expect(run(()=>whatsappPedidoSubirFotoDesdeMediaId('baileys-media:legacy','',{tenantId:1}))).rejects.toThrow('baileys_foto_no_aislada');
  await expect(run(()=>whatsappPedidoSubirFotoDesdeMediaId('1234','token',{tenantId:1}))).rejects.toThrow('baileys_foto_no_aislada');
  await expect(run(()=>whatsappPedidoSubirFotoDesdeMediaId(media,'',{tenantId:1}))).rejects.toThrow('baileys_foto_no_aislada');
  expect(m.upload).not.toHaveBeenCalled();expect(m.downloadMeta).not.toHaveBeenCalled();expect(m.downloadWhapi).not.toHaveBeenCalled();
 });
});
