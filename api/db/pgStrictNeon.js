/**
 * Configuración TLS experimental para el driver JS de pg; no usa la URL como
 * connectionString porque los parámetros de la URL pueden sobreescribir ssl.
 * Esta función NO implementa channel_binding=require: pg solo lo prefiere.
 */
export function strictNeonNodeConfig(raw,env=process.env){
 const fail=()=>{throw Error('PG_TLS_ESTRICTO_CONFIG_INVALIDA')};
 // El driver consulta estas variables para parámetros no explícitos. También
 // rechazamos modificaciones de la raíz de confianza y opciones de Node.
 for(const k of Object.keys(env)){
  if(k.startsWith('PG') && !['PG_STRICT_TLS_ENABLED','PG_POOL_MAX','PG_IDLE_TIMEOUT_MS'].includes(k))fail();
  if(['NODE_OPTIONS','NODE_EXTRA_CA_CERTS','NODE_TLS_REJECT_UNAUTHORIZED','SSL_CERT_FILE','SSL_CERT_DIR'].includes(k) && env[k])fail();
 }
 let u;try{u=new URL(raw)}catch{fail()}
 if(!['postgres:','postgresql:'].includes(u.protocol)||u.hash||!u.username||!u.password||
    !/^ep-[a-z0-9-]+\.[a-z0-9-]+(?:\.[a-z0-9-]+)*\.neon\.tech$/.test(u.hostname)||
    (u.port && u.port!=='5432'))fail();
 for(const key of u.searchParams.keys())
  if(!['sslmode','channel_binding'].includes(key)||u.searchParams.getAll(key).length!==1)fail();
 if(u.searchParams.get('sslmode')!=='verify-full')fail();
 // No aceptar require y luego negociarlo como prefer. No reemplazar una
 // exigencia del usuario por una conexión más débil silenciosamente.
 if(u.searchParams.has('channel_binding')&&u.searchParams.get('channel_binding')!=='prefer')fail();
 let user,password,database;try{
  user=decodeURIComponent(u.username);password=decodeURIComponent(u.password);database=decodeURIComponent(u.pathname.slice(1));
 }catch{fail()}
 if(!user||!password||!database||database.includes('/')||[user,password,database].some(s=>/[\x00-\x1f\x7f]/.test(s)))fail();
 return {host:u.hostname,port:5432,user,password,database,ssl:{rejectUnauthorized:true,servername:u.hostname},enableChannelBinding:true};
}
