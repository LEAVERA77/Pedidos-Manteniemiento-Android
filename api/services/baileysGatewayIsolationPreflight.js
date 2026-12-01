/**
 * Inventario parcial de privilegios EFECTIVOS del rol de conexión de un gateway.
 * NO bloquea el gateway, no inicia Baileys, no concede permisos ni certifica
 * aislamiento. Diseñado para ejecutarse SOLO en una conexión controlada de prueba.
 */
const tables=Object.freeze([
 'baileys_tenant_auth','baileys_tenant_fence','baileys_tenant_fence_identity',
 'baileys_tenant_safety','baileys_tenant_optout','baileys_tenant_safety_audit',
 'baileys_trusted_contacts','baileys_trusted_contacts_audit','baileys_tenant_delivery_ledger',
 'baileys_tenant_response_outbox','baileys_tenant_inbound_journal','baileys_guard_contacts','baileys_guard_inbound_ids',
 'baileys_guard_limits','baileys_guard_attempts','baileys_warmup_state','baileys_admin_audit','baileys_session_admin_audit',
]);
export async function inspectBaileysGatewayIsolation({query}={}){
 if(typeof query!=='function')throw Error('Se requiere una conexión de diagnóstico');
 const result=await query(`WITH reachable AS (
   SELECT r.oid,r.rolname,r.rolsuper,r.rolcreaterole,r.rolcreatedb,r.rolreplication,r.rolbypassrls
   FROM pg_catalog.pg_roles r WHERE pg_has_role(current_user,r.oid,'MEMBER')
  ), wanted AS (SELECT unnest($1::text[]) AS relname), checked AS (
   SELECT w.relname,c.oid,c.relowner,c.relkind FROM wanted w
   LEFT JOIN pg_catalog.pg_namespace n ON n.nspname='public'
   LEFT JOIN pg_catalog.pg_class c ON c.relnamespace=n.oid AND c.relname=w.relname AND c.relkind IN ('r','p')
  ) SELECT current_user::text AS current_role,session_user::text AS session_role,
   (SELECT count(*)::int FROM checked WHERE oid IS NULL) AS missing_tables,
   EXISTS(SELECT 1 FROM reachable WHERE rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls
    OR rolname IN ('pg_read_all_data','pg_write_all_data','pg_execute_server_program','pg_read_server_files','pg_write_server_files')) AS dangerous_role,
   EXISTS(SELECT 1 FROM reachable r WHERE has_schema_privilege(r.oid,'public','CREATE') OR has_database_privilege(r.oid,current_database(),'CREATE')) AS can_create,
   EXISTS(SELECT 1 FROM checked c CROSS JOIN reachable r WHERE c.oid IS NOT NULL AND
    (c.relowner=r.oid OR has_table_privilege(r.oid,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
      OR has_any_column_privilege(r.oid,c.oid,'SELECT,INSERT,UPDATE,REFERENCES'))) AS table_access,
   EXISTS(SELECT 1 FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace
    CROSS JOIN reachable r WHERE p.prosecdef AND n.nspname NOT IN ('pg_catalog','information_schema')
    AND n.nspname NOT LIKE 'pg_temp_%' AND has_function_privilege(r.oid,p.oid,'EXECUTE')) AS callable_definer`,[tables]);
 const row=result?.rows?.[0];
 if(!row||typeof row.current_role!=='string'||typeof row.session_role!=='string'||!Number.isInteger(row.missing_tables)||
    ['dangerous_role','can_create','table_access','callable_definer'].some(k=>typeof row[k]!=='boolean'))
  throw Error('Diagnóstico de privilegios incompleto');
 const issues=[];
 if(row.current_role!==row.session_role)issues.push('role_context_changed');
 if(row.missing_tables!==0)issues.push('protected_tables_missing');
 for(const k of ['dangerous_role','can_create','table_access','callable_definer'])if(row[k])issues.push(k);
 return {passed:issues.length===0,issues,missingTables:row.missing_tables};
}
