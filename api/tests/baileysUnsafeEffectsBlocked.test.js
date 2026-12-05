import {describe,it,expect,vi,afterEach} from 'vitest';
const spies=vi.hoisted(()=>({query:vi.fn(),send:vi.fn(),upload:vi.fn(),download:vi.fn()}));
vi.mock('../db/neon.js',()=>({query:spies.query,rawQuery:spies.query,withTransaction:vi.fn()}));
vi.mock('../services/cloudinary.js',()=>({uploadPedidoImageBufferWithFallback:spies.upload,destroyCloudinaryImageBySecureUrl:vi.fn(),uploadImageBuffer:vi.fn()}));
vi.mock('../services/whapiWhatsapp.js',()=>({downloadWhapiMediaBuffer:spies.download,sendText:spies.send}));
import {runBaileysTenantContext} from '../services/baileysTenantContext.js';
import {crearPedidoDesdeWhatsappBot} from '../services/pedidoWhatsappBot.js';
import {notificarAdminsChatOperadorSolicitadoWhatsapp} from '../services/whatsappBotMisReclamos.js';
import {whatsappPedidoSubirFotoDesdeMediaId} from '../services/whatsappPedidoFotoHelpers.js';
afterEach(()=>vi.clearAllMocks());
describe('operaciones no aisladas bloqueadas en contexto tenant Baileys',()=>{
 const inTenant=fn=>runBaileysTenantContext({tenantId:1,sendReply:vi.fn()},fn);
 it('bloquea creación de pedido antes de la BD',async()=>{await expect(inTenant(()=>crearPedidoDesdeWhatsappBot({tenantId:1}))).rejects.toThrow('baileys_pedido_no_aislado');expect(spies.query).not.toHaveBeenCalled()});
 it('bloquea notificación a terceros antes de consultar o enviar',async()=>{await expect(inTenant(()=>notificarAdminsChatOperadorSolicitadoWhatsapp({tenantId:1}))).rejects.toThrow('baileys_notificacion_terceros_bloqueada');expect(spies.query).not.toHaveBeenCalled();expect(spies.send).not.toHaveBeenCalled()});
 it('bloquea foto antes de descargar, consumir medios o subir',async()=>{const fetch=vi.spyOn(globalThis,'fetch');try{await expect(inTenant(()=>whatsappPedidoSubirFotoDesdeMediaId('id','token',{directUrl:'https://example.invalid/x',tenantId:1}))).rejects.toThrow('baileys_foto_no_aislada');expect(fetch).not.toHaveBeenCalled();expect(spies.download).not.toHaveBeenCalled();expect(spies.upload).not.toHaveBeenCalled()}finally{fetch.mockRestore()}});
 it('fuera de contexto conserva la validación previa',async()=>{await expect(crearPedidoDesdeWhatsappBot({})).rejects.toThrow('tipo_y_descripcion_requeridos');await expect(whatsappPedidoSubirFotoDesdeMediaId('', '')).rejects.toThrow('missing_media_reference')});
});
