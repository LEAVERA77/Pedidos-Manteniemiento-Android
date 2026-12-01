import {runNodeChannelBindingProbe} from '../staging/neonNodeChannelBindingProbe.js';
try{
 const r=await runNodeChannelBindingProbe(process.env);
 console.log(`STAGING_NODE_PLUS_OK POSTGRES_MAJOR=${r.postgresMajor} TABLAS_PUBLICAS=${r.publicTables}`);
}catch(e){
 console.error(e?.message==='STAGING_NODE_PLUS_PREFLIGHT_RECHAZADO'?'STAGING_NODE_PLUS_PREFLIGHT_RECHAZADO':'STAGING_NODE_PLUS_FALLIDO');
 process.exitCode=1;
}
