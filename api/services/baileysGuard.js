/**
 * Cola de envío por tenant. Borrador: requiere almacenamiento de permisos/cuotas
 * transaccional y conexión/socket exclusivamente coordinados antes de integrarse.
 * No garantiza entrega ni inmunidad a bloqueos; jamás reintenta un resultado incierto.
 */
export function createBaileysGuard({checkAndReserve,checkBeforeSend,isReplyWindowOpen,assertLease,claimDelivery=null,markTransportReturned=null,prepareReply=null,beginReply=null,markReplyReturned=null,sleep,now=Date.now,random=Math.random,maxQueue=250}={}) {
  if([checkAndReserve,checkBeforeSend,isReplyWindowOpen,assertLease].some(f=>typeof f!=='function') ||
     ((claimDelivery!==null||markTransportReturned!==null) && (typeof claimDelivery!=='function'||typeof markTransportReturned!=='function')) ||
     ((prepareReply!==null||beginReply!==null||markReplyReturned!==null) &&
      ([prepareReply,beginReply,markReplyReturned].some(f=>typeof f!=='function')||claimDelivery!==null||markTransportReturned!==null)))throw Error('Faltan verificadores seguros');
  const wait=sleep || (ms=>new Promise(resolve=>setTimeout(resolve,ms)));
  const queues=new Map();
  const jitter=()=>2500+Math.floor(random()*3001);
  function valid(tenant,jid,text) {
    return Number.isSafeInteger(tenant)&&tenant>0&&tenant<=2147483647 &&
      typeof jid==='string'&&/^\d{8,22}@(s\.whatsapp\.net|lid)$/.test(jid) && typeof text==='string'&&!!text.trim();
  }
  async function send(q,job,outboxId=null){
    const {tenantId,jid,text,getSocket,messageKey,responseIndex=0,inboundAt,automatic=true}=job;
    if(!valid(tenantId,jid,text)||typeof getSocket!=='function'||!Number.isSafeInteger(responseIndex)||responseIndex<0||responseIndex>7)return {ok:false,error:'invalid_params'};
    let tried=false,composingSock=null,outboxToken=null;
    try {
      const since=now()-q.lastAttempt;
      if(q.lastAttempt!==null)await wait(Math.max(0,q.nextGap-since));
      if(!await isReplyWindowOpen({tenantId,jid,automatic}))return {ok:false,error:'outside_reply_window_or_muted'};
      await assertLease(tenantId);
      let sock=getSocket();
      if(!sock)return {ok:false,error:'not_connected'};
      if(messageKey){
        await wait(1000+Math.floor(random()*1501));
        await assertLease(tenantId);
        if(sock!==getSocket())return {ok:false,error:'socket_changed'};
        try{await sock.readMessages([messageKey]);}catch(_){/* leer es opcional; nunca reenviar por su falla */}
      }
      composingSock=sock;
      try{await sock.sendPresenceUpdate('composing',jid);}catch(_){}
      const writing=Math.max(2000,Math.min(6000,Math.round(text.length*45)));
      await wait(writing);
      if(sock!==getSocket())return {ok:false,error:'socket_changed'};
      if(!await isReplyWindowOpen({tenantId,jid,automatic}))return {ok:false,error:'outside_reply_window_or_muted'};
      await assertLease(tenantId);
      let allowed;
      // Solo reintentar una reserva explícitamente no realizada. Nunca reintentar
      // un envío de red; acotar espera y revalidar socket/lease cada vez.
      for(let i=0;i<8;i++){
        if(sock!==getSocket())return {ok:false,error:'socket_changed'};
        await assertLease(tenantId);
        allowed=await checkAndReserve({tenantId,jid,automatic});
        if(allowed?.error!=='spacing_wait')break;
        const ms=allowed.retry_after_ms;
        if(!Number.isSafeInteger(ms)||ms<1||ms>6000)return {ok:false,error:'spacing_unavailable'};
        if(i===7)return {ok:false,error:'spacing_busy'};
        await wait(ms);
      }
      // Cuotas agotadas fallan cerrado: quien llama decide si informa al usuario.
      if(!allowed?.allowed)return {ok:false,error:allowed?.error||'rate_limit'};
      if(sock!==getSocket())return {ok:false,error:'socket_changed'};
      await assertLease(tenantId);
      // La baja/pause o la confianza pueden haber cambiado desde la reserva.
      // Esta lectura reduce la ventana, pero no es atómica con la red.
      const finalCheck=await checkBeforeSend({tenantId,jid,automatic});
      if(!finalCheck?.allowed)return {ok:false,error:finalCheck?.error||'safety_unavailable'};
      if(!await isReplyWindowOpen({tenantId,jid,automatic}))return {ok:false,error:'outside_reply_window_or_muted'};
      if(sock!==getSocket())return {ok:false,error:'socket_changed'};
      await assertLease(tenantId);
      if(beginReply){
        const attempt=await beginReply({tenantId,id:outboxId});
        if(!attempt?.started)return {ok:false,error:'duplicate_or_unresolved_delivery'};
        const p=attempt.payload;
        if(!p||p.jid!==jid||p.text!==text.trim()||p.eventId!==messageKey?.id||p.responseIndex!==responseIndex||p.inboundAt!==inboundAt||typeof attempt.attemptToken!=='string')
          return {ok:false,error:'guard_unavailable'};
        outboxToken=attempt.attemptToken;
      }
      if(claimDelivery||beginReply){
        // Un intento durable por respuesta ordinal; una caída antes del envío también
        // queda incierta y NO se reintenta automáticamente.
        if(claimDelivery){
          const claim=await claimDelivery({tenantId,jid,messageKey,responseIndex});
          if(!claim?.claimed)return {ok:false,error:'duplicate_or_unresolved_delivery'};
        }
        // La reserva no hace atómico el envío de red con STOP o con el lease.
        if(sock!==getSocket())return {ok:false,error:'socket_changed'};
        await assertLease(tenantId);
        const safeAgain=await checkBeforeSend({tenantId,jid,automatic});
        if(!safeAgain?.allowed)return {ok:false,error:safeAgain?.error||'safety_unavailable'};
        if(!await isReplyWindowOpen({tenantId,jid,automatic}))return {ok:false,error:'outside_reply_window_or_muted'};
        if(sock!==getSocket())return {ok:false,error:'socket_changed'};
        await assertLease(tenantId);
      }
      tried=true;
      const data=await sock.sendMessage(jid,{text:text.trim()});
      if(markTransportReturned)await markTransportReturned({tenantId,jid,messageKey,responseIndex});
      if(markReplyReturned)await markReplyReturned({tenantId,id:outboxId,attemptToken:outboxToken});
      return {ok:true,data};
    } catch(_) {
      // Podría haberse enviado antes de la excepción. No volver a transmitir automáticamente.
      return {ok:false,error:tried?'delivery_unknown':'guard_unavailable',deliveryUnknown:tried};
    } finally {
      if(tried){q.lastAttempt=now();q.nextGap=jitter();}
      try{if(composingSock && composingSock===getSocket())await composingSock.sendPresenceUpdate('paused',jid);}catch(_){}
    }
  }
  function enqueue(job){
    const tenant=job?.tenantId;
    const responseIndex=job?.responseIndex??0;
    if(!valid(tenant,job?.jid,job?.text)||typeof job?.getSocket!=='function'||!Number.isSafeInteger(responseIndex)||responseIndex<0||responseIndex>7)
      return Promise.resolve({ok:false,error:'invalid_params'});
    let q=queues.get(tenant);
    if(!q){q={tail:Promise.resolve(),pending:0,lastAttempt:null,nextGap:0};queues.set(tenant,q);}
    if(q.pending>=maxQueue)return Promise.resolve({ok:false,error:'queue_full'});
    // Congelar los valores de esta operación para que no cambien mientras espera.
    const task={...job,responseIndex,messageKey:job.messageKey?{...job.messageKey}:job.messageKey};
    q.pending++;
    // La preparación empieza inmediatamente; el envío sigue serializado por tenant.
    // Hasta que la transacción confirme no existe garantía durable alguna.
    const prepared=prepareReply ? Promise.resolve().then(async()=>{
      await assertLease(tenant);
      if(!task.getSocket())return {ok:false,error:'not_connected'};
      const draft=await prepareReply({tenantId:tenant,jid:task.jid,text:task.text.trim(),messageKey:task.messageKey,responseIndex,inboundAt:task.inboundAt});
      if(!draft?.created||draft.state!=='prepared'||typeof draft.id!=='string')return {ok:false,error:'duplicate_or_unresolved_delivery'};
      return {ok:true,id:draft.id};
    }).catch(()=>({ok:false,error:'guard_unavailable',deliveryUnknown:false})) : Promise.resolve({ok:true,id:null});
    const run=q.tail.then(async()=>{const staged=await prepared;return staged.ok?send(q,task,staged.id):staged;});
    q.tail=run.catch(()=>{}).finally(()=>{q.pending--});
    return run;
  }
  return {enqueue};
}
