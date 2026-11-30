/**
 * Prototipo SIN INTEGRAR: validación local de una captura para inicio o cierre.
 * No prueba presencia física, identidad ni confiabilidad de reloj/GPS del cliente.
 */
const RADIO_METROS=100;
// Limite de precision elegido por el usuario; puede implicar errores grandes.
const MAX_PRECISION_METROS=100;
const MAX_ANTIGUEDAD_MS=60_000;
const FUTURO_MAX_MS=5_000;
const R=6371000;
const real=n=>typeof n==='number'&&Number.isFinite(n);
function coord(v,min,max){return real(v)&&v>=min&&v<=max;}
export function distanciaGeocercaMetros(a,b,c,d){
 if(!coord(a,-90,90)||!coord(c,-90,90)||!coord(b,-180,180)||!coord(d,-180,180))return null;
 const k=Math.PI/180,dl=(c-a)*k,dn=(d-b)*k;
 const x=Math.sin(dl/2)**2+Math.cos(a*k)*Math.cos(c*k)*Math.sin(dn/2)**2;
 return 2*R*Math.atan2(Math.sqrt(Math.max(0,Math.min(1,x))),Math.sqrt(Math.max(0,1-x)));
}
/** La hora es referencia local para prevalidar; al sincronizar no demuestra cuándo ocurrió. */
export function validarCapturaGeocerca100({latitudPedido,longitudPedido,gps,horaEventoMs}={}){
 if(!coord(latitudPedido,-90,90)||!coord(longitudPedido,-180,180))return {ok:false,razon:'pedido_sin_coordenadas'};
 if(!real(horaEventoMs)||!gps||gps.fuente!=='gps'||!coord(gps.lat,-90,90)||!coord(gps.lng,-180,180)||
    !real(gps.timestamp)||!real(gps.accuracy)||gps.accuracy<0||gps.accuracy>MAX_PRECISION_METROS)
  return {ok:false,razon:'gps_no_verificable'};
 if(gps.timestamp>horaEventoMs+FUTURO_MAX_MS||horaEventoMs-gps.timestamp>MAX_ANTIGUEDAD_MS)
  return {ok:false,razon:'gps_no_reciente'};
 const distancia=distanciaGeocercaMetros(latitudPedido,longitudPedido,gps.lat,gps.lng);
 if(distancia===null)return {ok:false,razon:'gps_no_verificable'};
 // Se usa la distancia estimada, no distancia + margen. Exactamente 100 m se rechaza.
 if(distancia>=RADIO_METROS)return {ok:false,razon:'fuera_de_radio',distancia_metros:distancia};
 return {ok:true,distancia_metros:distancia};
}

/** Valida ambas capturas por separado. No elimina ni modifica eventos anteriores. */
export function validarEventosGeocerca100({latitudPedido,longitudPedido,eventos}={}){
 if(!Array.isArray(eventos)||eventos.length>100)return {ok:false,razon:'eventos_no_validos'};
 for(let i=0;i<eventos.length;i++){
  const e=eventos[i];
  if(e?.tipo!=='inicio'&&e?.tipo!=='cierre')continue;
  const hora=typeof e.fecha==='string'?Date.parse(e.fecha):NaN;
  const resultado=validarCapturaGeocerca100({latitudPedido,longitudPedido,gps:e.gps,horaEventoMs:hora});
  if(!resultado.ok)return {ok:false,indice:i,tipo:e.tipo,razon:resultado.razon};
 }
 return {ok:true};
}
