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

## Sonda de heartbeat y coherencia de caché — WIP

La sonda de sesión preparada ahora tiene un único punto de integración optativo:
`APP_CONFIG.app.sondaHeartbeatApi === true` sustituye el `SELECT 1` del
heartbeat por `/api/sesion/estado` (servidor requiere `API_SESION_ESTADO_ENABLED`
`true`). No se habilitó ninguno de los dos flags. No envía SQL ni usa fallback
SQL si falta API, JWT o falla la sonda; no cambia `NEON_OK` ni modo offline,
no sincroniza colas, no cierra sesión en 401/403 ni renueva actividad por una
sonda. Conserva las comprobaciones previas de inactividad y duración máxima.
Esto **no** resuelve reconexión, heartbeat del gateway ni disponibilidad de
operaciones: con el flag activo ya no se ejecuta la reconexión anterior desde
este heartbeat. No activarlo hasta diseñar y probar esa máquina de estados,
colas y UX. La sonda con HTTP/JWT real y PG local verificó cambios de cuenta,
cliente y entidad, sin caché; no acredita permisos de otras rutas.

La caché SQL de servidor ahora usa texto exacto en la clave, con dominio nuevo,
pues normalizar espacios confundía literales distintos. La caché cliente usa
SHA-256 sobre destino explícito, contexto completo y SQL enviado (sin truncar
el contexto ni colapsar espacios); no guarda esos valores en la clave de
sessionStorage. Sin WebCrypto o sin identificador de destino, pasa a red sin
caché. El formato de clave v2 no lee v1; las invalidaciones eliminan claves v1
de esa misma pestaña. La clave no cifra datos: los resultados de catálogo aún
pueden permanecer en sessionStorage y requieren revisión de privacidad. Un
cambio de sesión durante una lectura cacheable hace rechazar su resultado: si
el refresh JWT ocurre en esa llamada, puede requerir reintento. Una invalidación
descarta entradas y coalescencia en vuelo y evita que una respuesta anterior
repueble la caché; la petición antigua ya iniciada puede recibir su propio
snapshot anterior. No cubre cambios ABA indetectables, otras pestañas, procesos,
rotación de credenciales, SQL no cacheable, ni invalida por escrituras externas.
Revisar rendimiento en WebView y compatibilidad antes de desplegar. Son correcciones
de caché, **no una barrera de seguridad ni un reemplazo del gateway SQL**.

El Service Worker v301 añade el módulo de sonda a la precarga obligatoria: 297
recursos. Chromium local ensayó desde recursos v300 recuperados del commit
publicado, caída de un recurso nuevo, preservación de shell/cola ficticia,
reintento e importación offline. No demuestra arranque offline completo, APK,
hosting real ni coherencia integral de versiones. La configuración sigue sin
cachearse indiscriminadamente.

## Conservación de cola SQL heredada — WIP, no garantiza entrega única

Se endureció la lectura y escritura de `pmg_offline_queue`: encolar ya no
sobrescribe una cola corrupta como si estuviera vacía, y solo informa guardado
si localStorage confirma la escritura. La sincronización valida IDs únicos,
conserva elementos agregados o editados durante el lote y no elimina los
fallidos; si no puede confirmar el resultado local, avisa que algunas
operaciones podrían haber llegado al servidor y bloquea reintentos en ESA
instancia de la página. Los lotes antiguos sin ID o con IDs duplicados quedan
pendientes para revisión, no se migran ni se borran automáticamente.

Esta mitigación **no hace segura ni idempotente la cola SQL**. La cola sigue
global, sin atribución fiable de usuario/tenant ni cifrado, y sus INSERT/UPDATE
son SQL heredado ejecutado por el gateway. Un fallo de red después de un commit
remoto puede causar repetición aunque localStorage funcione; bloqueo de
confirmación incierta se pierde al recargar o cerrar la página y no coordina
otras pestañas/WebView. No hay transacción atómica entre pestañas ni entre
servidor y localStorage; el almacenamiento de pedidos por separado también
puede fallar. No activar ni desplegar hasta migrar cada tipo de operación a
una API idempotente y acotada, implementar reconciliación durable/aislamiento
por usuario y tenant y ensayar recuperación, cuota, proceso muerto y cambios
de sesión en dispositivo. La nueva comprobación puede detener sincronizaciones
que antes seguían; comprobar primero y preservar cualquier cola real.


## Resumen de pedidos experimental, sin cliente ni corte

`GET /api/pedidos-resumen-seguro/resumen` está montado, pero cerrado salvo que
`PEDIDOS_RESUMEN_API_ENABLED` sea exactamente `true`. **No activar**. No se
cambió `cargarPedidos`, `norm`, cachés, cola ni Service Worker; la aplicación
sigue usando SQL heredado y el resumen **no lo sustituye**. Sin parámetros ni
SQL de cliente, exige JWT firmado con usuario y tenant explícitos, y revalida
en el mismo snapshot de PostgreSQL el usuario activo, cliente activo, rol,
pertenencia, rubro activo y asignación. Admin/administrador ve el tenant y
rubro activos; técnico/supervisor solo pedidos explícitamente asignados a él.
Son reglas conservadoras experimentales, **no** autorización aprobada ni
comportamiento equivalente a los filtros legacy: por ejemplo, supervisor no
ve todos y pedidos creados pero no asignados no se incluyen. Ignora preferencias
de visualización del cliente. Las coordenadas son datos sensibles y se requiere
validar su exposición por rol. No devuelve descripción, cliente, teléfono,
fotos, firmas ni `SELECT *`; incluye únicamente ID, número, fecha, estado,
avance, prioridad, tipo, distribuidor, coordenadas y ID asignado. `no-store`;
no usar como persistencia offline.

Requiere columnas `usuarios.id/tenant_id` (o `cliente_id`), activo y rol; `clientes.id/activo/active_business_type`; y `pedidos.tenant_id`,
`business_type` y los campos enumerados en la ruta. Se presupone unicidad y
tipos apropiados de IDs y consistencia de la base, no verificados en Neon.
Un rubro activo desconocido, esquema ausente, fallo de BD o campo mayor a
1024 bytes causa error sin listado; registros accesibles con rubro nulo o
no reconocido causan 409. No infiere tenant de pedidos históricos sin tenant
y no afirma que todos los pedidos legacy sean visibles; requiere inventario
y saneamiento supervisado. Devuelve hasta 500 filas y como máximo 2 MB de JSON;
501 o más o demasiado contenido falla cerrado, sin truncar. El resumen completo no implementa
paginación, y ninguna ruta tiene timeout ni índices propios: inspeccionar planes y costos en datos
representativos antes de habilitar. Los límites no impiden que PostgreSQL
descomprima o lea datos grandes para evaluarlos.

Autorización y lectura comparten un snapshot por sentencia, no locks ni
revocación instantánea: una respuesta iniciada antes de una baja o cambio de
asignación puede completarse después. No cubre el gateway, otras rutas,
réplicas obsoletas, solicitudes en vuelo, conservación del trabajo offline,
rubros sin normalizar ni exposición en clientes. Hacen falta contrato de
producto, paginación consistente, permisos aprobados, esquema y datos reales
revisados de forma segura, migración offline y pruebas de compatibilidad antes
de conectarlo, desplegarlo o considerar un corte del gateway.

Los ensayos con JWT y middleware de la ruta real usan exclusivamente una base PostgreSQL
local aleatoria con datos ficticios y la eliminan; comprueban aislamiento entre
dos tenants/rubros, roles, asignaciones, cambios entre solicitudes, campos
privados, flags, esquema faltante, límite y errores. También se comprueba el
montaje desactivado en la app HTTP completa con BD simulada. Ningún ensayo
verifica producción, Neon, dispositivo o privacidad integral.

En cada repositorio: 32 pruebas focales aprobadas (10 con PostgreSQL local
descartable); suite API sin DSN: 441 aprobadas y 145 omitidas. Las omitidas
no son pruebas aprobadas.


### Paginación por clave WIP (no es snapshot)

`POST /api/pedidos-resumen-seguro/pagina` comparte el flag cerrado y el
contrato restrictivo del resumen. Acepta únicamente `{}` o `{ "cursor": "…" }`
en JSON: devuelve hasta 100 filas por ID descendente, `next_cursor` o null y
`snapshot_consistente: false`. El cursor vence a los 10 minutos, va firmado
con una clave derivada con dominio propio, y está ligado al usuario, entidad,
rol y rubro; cada página revalida actividad, pertenencia, rol, rubro y
asignación en su sentencia. Los IDs deben ser enteros positivos de 32 bits.
No contiene los pedidos, pero sí identificadores y contexto codificados, NO
cifrados: no registrarlo, tratarlo como dato sensible, usar HTTPS. Una rotación
de JWT_SECRET invalida los cursores. El servidor no acepta filtros ni IDs
arbitrarios a través de este contrato. No se añadieron índices ni timeouts.

Esto es navegación **en vivo**, no un snapshot ni un listado consistente: entre
páginas pueden cambiar asignaciones, altas o bajas, por lo que pueden faltar
resultados o aparecer nuevos por debajo del cursor. Incluso si `next_cursor`
es null, nunca se debe interpretar como inventario completo estable ni usar
para reemplazar o borrar caché offline. Requiere otra estrategia de snapshot y
reconciliación antes de integrar en `cargarPedidos` o retirar SQL. Siguen
pendientes aprobación de permisos, privacidad y validación del esquema e
índices reales. No habilitar el flag ni conectar a datos productivos.

Pruebas adicionales locales por repo: 34 focales aprobadas en total (12 con
PG/JWT reales); cursor alterado, vencido, cruzado y tras cambio de rol/rubro;
esquema y cuenta; demostración de cambios entre páginas. No prueban Neon,
producción ni funcionalidad offline.


### Primitiva experimental IndexedDB para diarios de campo

Se agregó `modules/offline-trabajo-campo-idb.js` como prototipo independiente;
no está importado por la aplicación, no migra `localStorage`, no está en la
precarga del SW y no reemplaza ni modifica la cola actual. Es asincrónico y
usa transacciones IndexedDB por operación: índice único por usuario, tenant,
rubro y pedido; verifica que base, copia y eventos anteriores no se reescriban;
congela y compara el contenido completo antes de eliminar tras una confirmación
coincidente. Dos pestañas que compiten por crear o editar un diario no deberían
sobrescribir silenciosamente el trabajo ganador. Los registros corruptos no se
convierten en lista vacía. Las APIs de lectura requieren contexto explícito.

NO es una frontera de autorización: cualquier JavaScript del mismo origen o
un usuario con acceso al dispositivo puede leer o manipular IndexedDB, y el
almacenamiento NO está cifrado ni protegido contra limpieza/evicción del
navegador. La confirmación debe provenir de una respuesta autenticada y
validada por el llamador; la estructura no demuestra por sí misma que provenga
del servidor. No prueba que los eventos sean válidos; se deben usar además las
validaciones del diario y del servidor. No migra ni borra SQL legado ni diarios
pendientes, no gestiona destinos de API, cambios de identidad, identidad de
instalación, cuota ni multi-dispositivo, y no concede idempotencia al servidor.
No integrar ni activar hasta diseñar transición con inventario, respaldo,
recuperación de fallos y consentimiento, persistencia, seguridad del dispositivo
y pruebas reales de WebView/APK; el bloqueo previo por WebCrypto/configuración
offline sigue pendiente.

Ensayo manual con Chromium local, dos pestañas del mismo origen, por repo:
creaciones y ediciones concurrentes, congelado, confirmación y contextos
separados, cierre/reapertura y corrupción conservada. Guion
`api/tests/manual/offlineCampoIdb.chromium.mjs`; requiere Playwright externo.
No es prueba de corte de energía, espacio agotado, almacenamiento persistente,
navegadores reales, APK ni integración con la cola y endpoint existentes.

Validación ampliada por repositorio: suite API con PostgreSQL local descartable
594 aprobadas y 7 omitidas; 6 de las omitidas se ejecutaron aparte en otras
tres bases locales dedicadas y aprobaron (una prueba permanece omitida). Se
corrió Chromium local con dos pestañas tres veces por repo. Esto no sustituye
las pruebas y revisiones de producción indicadas arriba.
