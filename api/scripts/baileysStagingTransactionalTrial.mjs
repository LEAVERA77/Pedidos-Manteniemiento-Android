import {runTransactionalTrial} from '../staging/neonPsqlTransactionalTrial.js';
try{
 await runTransactionalTrial(process.env);
 console.log('STAGING_ENSAYO_OK ROLLBACK_VERIFICADO');
}catch(e){
 console.error(e?.message==='STAGING_ENSAYO_PREFLIGHT_RECHAZADO'?'STAGING_ENSAYO_PREFLIGHT_RECHAZADO':'STAGING_ENSAYO_FALLIDO');
 process.exitCode=1;
}
