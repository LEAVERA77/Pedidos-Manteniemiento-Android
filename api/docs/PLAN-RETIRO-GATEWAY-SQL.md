# Retirada del gateway SQL — inventario y condiciones de corte

Estado WIP. Este documento no autoriza despliegues, flags, migraciones ni cambios de credenciales.

## Alcance observado

El cliente web y el paquete Android todavía contienen SQL dinámico, además de wrappers y dependencias inyectadas en módulos. Una búsqueda textual en `app.js` encontró aproximadamente 160 líneas con invocaciones `sqlSimple(...)` o `_sql(...)`; es una señal, no un inventario completo: no cuenta todas las llamadas indirectas, plantillas o el código nativo. Solo se migraron experimentalmente los nombres del detalle y la caché de usuarios. El modo heredado continúa aceptando SQL arbitrario con la conexión de la API y no ofrece aislamiento entre entidades. Los filtros de texto o `WHERE` no son una barrera de seguridad.

### Bloqueos y orden propuesto

1. **Inventario exhaustivo y matriz de equivalencia** por flujo y rol, incluido frontend diferido, Service Worker, Android y `sync-worker`: mapear lecturas, escrituras, DDL, datos sensibles, tenant, rubro, efectos y colas. La búsqueda textual anterior no basta para declarar un flujo migrado.
2. **Conectividad y sesión**: `heartbeat` usa `SELECT 1`; reconexión y disponibilidad usan `_sql`/`NEON_OK`, incluso cuando las API específicas siguen disponibles. Separar disponibilidad de API y capacidad del gateway sin marcar offline por un 503 deliberado, preservar expiración y cola local; verificar sin provocar sincronización insegura. El DDL en `conectarNeon` debe pasar a migraciones controladas y verificadas, no ejecutarse desde el usuario.
3. **Pedidos y campo offline**: lectura, creación, edición, asignación, cierres, materiales y sincronización idempotente; validar autorización por tenant y por rol/pedido, consistencia y resultados parciales. Las rutas REST existentes y sus fallbacks no se presumen seguras por existir. Diseñar migración de operaciones ya pendientes sin borrar ni enviar dos veces.
4. **Usuarios, notificaciones y ubicación**: caché de usuarios opt-in preparada; sigue habiendo SQL en administración y notificaciones de asignación. La tabla histórica de ubicaciones usa `usuario_id` sin demostrar tenant por fila: el simple join al tenant actual puede revelar posiciones previas al cambio de entidad. Hace falta un modelo y migración con aislamiento temporal/tenant, retención y pruebas de carrera, no copiar SQL. Evaluar datos personales y permisos por rol.
5. **Catálogos, paneles, estadísticas y configuración**: socios, distribuidores, transformadores, importaciones, búsquedas, reportes, dashboard y branding usan SQL y/o helpers que pueden fallar abiertos. Reemplazar y probar cada operación, con paginación y control de rubro cuando corresponda.
6. **Superficies adicionales**: existe un camino de conexión Neon directa si hay `APP_CONFIG.neon.connectionString` y falla o falta la API. Cerrar explícitamente ese camino, auditar artefactos publicados y Android, y planificar rotación de cualquier credencial que haya estado en el cliente. Cerrar solo las rutas HTTP no revoca credenciales ya distribuidas. No realizar rotación sin identificar consumidores y plan de contingencia.
7. **Permisos, TLS y endpoints restantes**: revisar todas las rutas owner, fallbacks de `tenant_id`, secretos JWT, RLS/roles y `PUBLIC`, y Node TLS/`channel_binding=require`; la sonda libpq de staging no valida el cliente Node. Prevenir llamadas en curso y procesos con flags distintos. Examinar el modelo Meta y Baileys, STOP, sesión y coordinación en paralelo; gateway cerrado es necesario, no suficiente.
8. **Corte supervisado**: ensayar con dos tenants ficticios, roles y datos aislados, red caída, pérdida de sesión, reintentos, migraciones/rollback, API/Android/web y cambios de rubro, además de regresiones reales. Usar staging separado con identidad y privilegios verificados. Medir errores y colas sin exponer datos personales. Ensayar restauración coherente de servicio y rollback de schema/sesiones antes de producir un plan de ventana. No retroceder abriendo SQL libre sin evaluación explícita del riesgo y control del tráfico.

## Listado de usuarios activos preparado

`GET /api/directorio/activos` está protegido por un flag de servidor distinto (`DIRECTORIO_USUARIOS_API_ENABLED`, por defecto desactivado) y un opt-in cliente (`APP_CONFIG.app.directorioUsuariosApi === true`). Los flags no se activaron. Verifica JWT y entidad vigente, rol actual y cliente activo; ejecuta SQL parametrizado y filtra en base al tenant del actor en el mismo snapshot. Falla cerrado ante esquema ausente, JWT obsoleto o lista de más de 5000 filas; no permite filtros del cliente. Conserva datos que usa la caché heredada (nombre, correo, rol, teléfonos y preferencias), incluidos para técnicos y supervisores. Es imprescindible revisar la exposición de teléfonos y la necesidad de un listado completo para cada rol antes de activar. No hace DDL ni expone password ni hash.

El cliente no vuelve al SQL libre si el endpoint falla y limpia la caché; el módulo evita aplicar respuestas tardías al cambiar usuario, tenant o JWT y al invalidarse el contexto, y evita que una respuesta vieja sobrescriba una nueva. No asegura que todas las demás cachés/DOM de la aplicación estén aisladas. El Service Worker incluye el módulo en la precarga y cambió la versión de la caché shell; no toca cola offline intencionalmente. El SW existente omite errores individuales durante precarga y elimina cachés anteriores al activar: una instalación parcial y actualización con red inestable requieren ensayo y mitigación antes de producción.

Ensayos locales Node 22, por repo: 50 pruebas focales aprobadas (dos variantes de esquema, dos entidades ficticias, JWT firmado, roles, validaciones, máximo y cambios de sesión; montaje deshabilitado probado con app HTTP completa y mocks); 378 aprobadas y 105 omitidas en suite completa sin DSN. Bases PostgreSQL temporales locales eliminadas. Chromium local comprobó la precarga e importación offline del módulo en las dos copias; no es prueba integral de app offline ni APK. Logs `/home/user/directorio-usuarios-focal-{web,android}.log`, `/home/user/directorio-usuarios-api-{web,android}.log`; guion de Chromium `/home/user/directorio-sw-local-check.mjs`. No se probaron las funciones con schema real ni dos dispositivos. El gateway y el resto del aislamiento continúan pendientes.

## Avance: sonda de sesión

Se preparó una sonda acotada de sesión y su helper, pero aún no se conecta al heartbeat ni a la cola offline. Ver detalles y pruebas en `BAILEYS-MULTITENANT-AVANCE.md`. No activar su flag ni interpretar éxito como disponibilidad del resto de la aplicación.

## Avance: fallback de conexión directa

La política experimental opt-in de `initNeonImpl` descarta la conexión directa, sin revocar credenciales ya distribuidas. No se activó y no sustituye retirar secretos, migrar consumidores ni revisar código Android. Ver `BAILEYS-MULTITENANT-AVANCE.md` para ensayos y límites.

## Sincronización de campo: autorización endurecida, alcance acotado

Solo `POST /api/pedidos/:id/trabajo-offline` verifica adicionalmente un JWT
firmado con identificadores explícitos y coincidentes de usuario y entidad. En la
misma transacción de la operación se vuelven a verificar y bloquear en lectura
el usuario y el cliente actuales: pertenencia, actividad, rol técnico/supervisor
y rubro. La sincronización conserva la comprobación de asignación, versión e
idempotencia del pedido; no cambia la autenticación general ni habilita
`AUTH_STRICT_TENANT`. El contexto de rubro de esta ruta no modifica el selector
global de WhatsApp. Esto puede rechazar sesiones antiguas sin `tenant_id` o con
tenant obsoleto: el cliente debe conservar el trabajo y requerir nueva sesión o
revisión, nunca descartarlo. La consulta exige las columnas de usuario activo,
rol y tenant/cliente, y `clientes.activo`, `tipo`, `active_business_type`;
verificar compatibilidad, permisos, roles, el comportamiento ante error y el
esquema reales antes de desplegar. La autorización de otras rutas y el gateway
SQL siguen siendo inseguros; este cambio no constituye aislamiento completo.

Pruebas Node 22 en cada repo: 13/13 específicas con PostgreSQL local descartable
y JWT/middleware reales o simulados, incluidas variaciones de pertenencia, rol,
cuenta, rubro, concurrencia e idempotencia. Suite API sin DSN: 406 aprobadas,
128 omitidas; las omitidas no se consideran aprobadas. No se ensayó con Neon,
dispositivos, cola real ni tráfico productivo. Los locks no sustituyen auditar
otras rutas ni las garantías de integridad del esquema. No desplegar ni activar
flags o migraciones sin completar los bloqueos de este documento.
