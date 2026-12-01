/** Solo control experimental de arranque. No detiene procesos ya existentes. */
export function legacyBaileysBlockReason(env=process.env){
 const active=value=>String(value||'').trim().toLowerCase()==='true';
 if(active(env.BAILEYS_MULTITENANT_ENABLED))return 'baileys_legacy_disabled_in_multitenant_mode';
 if(active(env.BAILEYS_LEGACY_SUSPENDED))return 'baileys_legacy_suspended';
 return null;
}
