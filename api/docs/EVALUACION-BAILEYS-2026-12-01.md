# Evaluación de vinculación Baileys — 1 de diciembre de 2026

## Resultado

La vinculación multi-tenant es experimental y **no está lista para activación ni para producción**. El servidor inicializa el proveedor Baileys global heredado (`server.js` y `services/baileysWhatsapp.js`); no inicia el runtime multi-tenant configurado. El router montado en `/api/whatsapp/baileys-v2` se crea sin `enforcementReady` y responde 503. Por tanto, el código y las pruebas existentes no demuestran vinculación real por entidad.

El envío heredado pasa por una verificación de tenant en dos rutas de `whatsappService.js`, pero la documentación del proyecto advierte que no es una protección atómica ni cubre todas las vías. El gateway SQL heredado sigue siendo un riesgo para el aislamiento. Activar `BAILEYS_MULTITENANT_ENABLED` bloquea rutas del gateway usadas por funciones existentes y no pone en marcha el runtime. No activar flags, escanear QR ni migrar sesiones sobre la base de esta evaluación.

## Verificación realizada

En ambos repositorios se ejecutó `npm ci --ignore-scripts` y `npm test -- --reporter=dot` desde `api`, con Node 20.20.2 y sin DSN de prueba configurado: **493 pruebas aprobadas y 220 omitidas**, en 88 archivos aprobados y 33 omitidos, por repositorio. La instalación advirtió que dependencias del emulador requieren Node 22; no se verificó ese emulador. Las pruebas omitidas incluyen pruebas dependientes de PostgreSQL y no deben interpretarse como aprobadas. La instalación ignoró scripts, por lo que no valida el proceso completo de instalación de producción.

No se probó una cuenta WhatsApp real, QR, entrega de mensajes, Neon, despliegue, Android en dispositivo, ni se aplicaron migraciones. Los resultados no prueban el estado ni la configuración de los servicios desplegados.

## Pendiente antes de una activación supervisada

- Retirar o restringir de forma verificable el gateway SQL y revisar todas las rutas y privilegios que afectan el aislamiento entre entidades.
- Integrar y probar todas las vías de entrada y salida con las guardas, la autorización y el runtime por entidad; resolver coordinación de lease/fencing, particiones y envío en vuelo.
- Diseñar recuperación, idempotencia y reconciliación de mensajes y efectos del bot; no asumir entrega exactamente una vez.
- Validar migración, respaldo, restauración y rollback de credenciales Signal, deteniendo versiones y réplicas antiguas.
- Ejecutar pruebas PostgreSQL, multi-réplica y de particiones, y un ensayo controlado con WhatsApp real y entorno aislado antes de habilitar nada.

Consultar `BAILEYS-MULTITENANT-AVANCE.md` para los límites detallados y el historial experimental. Esta evaluación solo añade documentación; no modifica comportamiento, configuración ni migraciones.

## Avance posterior: verificación ante reemplazo de socket

`baileysTenantManager.assertHeld` captura lease, socket y generación antes de
esperar la verificación del coordinador y rechaza el resultado si alguno cambió
antes de su retorno. Se añadieron pruebas con promesa controlada para reemplazo
del socket con el mismo lease y para reemplazo de ambos. Esto cierra esa carrera
puntual: no impide pérdida inmediatamente después del retorno ni protege por sí
solo transacciones, envíos externos, STOP u otras vías. El runtime sigue sin
montarse y el router permanece cerrado; NO activar ni conectar cuentas.

Por repositorio: 15 pruebas del gestor aprobadas; suite API en Node 20.20.2,
495 aprobadas y 220 omitidas sin DSN PostgreSQL, con scripts de instalación
omitidos. Sin WhatsApp real, staging ni PostgreSQL en este avance. Quedan vigentes
los bloqueos de producción anteriores.

## Prototipo: ensayo transaccional para staging Neon

`baileysStagingTransactionalTrial.mjs` prepara un ensayo experimental sin
WhatsApp ni API. Exige las confirmaciones y el cotejo independiente de host/base
de la sonda de lectura, más `BAILEYS_STAGING_WRITE_CONFIRM` igual a
`ENSAYO_TRANSACCIONAL_BASE_DE_PRUEBA`. Host y base iguales NO demuestran
independientemente que sea la rama correcta; verificar proyecto, rama, rol,
permisos y datos en las consolas. Nunca usar credenciales ni datos de producción.

La ejecución por `psql` >= 16 exige `verify-full`, CA del sistema y channel
binding obligatorio, sin credenciales en argumentos/logs. Genera nombre de esquema
aleatorio, aplica seis migraciones cuyos hashes están fijados y usa únicamente
stubs y datos ficticios dentro de una transacción con rollback; comprueba ausencia
del esquema al finalizar correctamente. El rol requiere CREATE en la base; otorgar
ese privilegio tiene alcance más amplio que el ensayo, por lo que debe ser un rol
exclusivo temporal con privilegios mínimos auditados. No ejecutarlo desde un servicio
productivo ni modificar la configuración de producción. Ejecutar repetidamente por
reinicios causa nuevos ensayos. Si el proceso se corta o no se puede verificar el
rollback, el resultado es incierto y hay que inspeccionar los esquemas de prueba.

Este es un ensayo de SQL parcial, no el esquema completo ni prueba de los servicios,
las migraciones productivas, RLS, Neon real, WhatsApp o entregas. El runtime y el
router siguen cerrados. Pruebas locales: éxito, error y colisión verificadas con
psql/PostgreSQL 17 descartable; unitarias con llamadas simuladas. Solo la sonda
anterior de lectura se ejecutó en Neon (psql 18 / PostgreSQL 18, 0 tablas public
visibles). El ensayo de escritura NO se ejecutó todavía en Neon.

## Recorrido integrado experimental con gateway (ensayo local)

`baileysReplyGatewayIntegration.postgres.test.js` compone en una base local
aleatoria dos sesiones por tenant, lease y fencing PostgreSQL reales, auth
cifrada, guardia, warmup, bajas y libro de intentos. Un router administrativo
instanciado **solo en el test** conecta el runtime inyectado a JWT/admin real;
comprueba rechazo de JWT ausente, rol no administrador y tenant discordante,
registro de las solicitudes y cierre del router por defecto. Se simulan socket,
transporte y bot: el bot de ensayo intenta tanto una respuesta cruzada (se
rechaza) como una respuesta al remitente. Se prueban dos entidades con el mismo
ID de mensaje, deduplicación, STOP aislado, rechazo de envío tras la baja y
continuidad de la otra entidad. `transport_returned` significa que regresó el
transporte simulado, NO entrega en WhatsApp.

También se verifica la denegación de SELECT/DELETE del rol gateway separado
sobre tablas protegidas y el diagnóstico parcial de privilegios; las rutas HTTP
SQL responden 503. El test ejecuta el runtime con un rol dueño privilegiado y
el gateway mediante una conexión separada; **no demuestra que la aplicación real
esté configurada con esa separación**. Tampoco evalúa SQL gateway habilitado,
seguridad global de otras tablas, otras rutas owner, RLS, bot real, red, particiones,
caídas durante una transacción o entrega, ni Neon. El router real sigue cerrado,
el runtime no se inicia en `server.js` y la prueba no habilita producción. La
configuración y el corte deben diseñarse y probarse por separado; no levantar el
bloqueo ni activar flags en producción con base en este ensayo.

El ensayo transaccional de migraciones parciales fue ejecutado en Neon de pruebas
por el operador: `STAGING_ENSAYO_OK ROLLBACK_VERIFICADO`, usando la rama WIP y
psql 18. No es prueba del recorrido anterior ni de una cuenta WhatsApp.

## Composición con BD inyectada y roles separados (solo local)

`createBaileysTenantIsolatedRuntime` es una composición experimental NO montada
que exige adaptador de consulta/transacción y claves explícitas. Conecta guard,
safety, confianza, libro, política con fencing y autenticación cifrada a ese
adaptador; rechaza overrides de auth/entrada para evitar fallbacks accidentales.
No verifica que el coordinador, adaptador y bot usen el mismo destino: quien lo
integre debe validarlo; el bot inyectado puede usar otras conexiones. Tampoco
monta un router ni reemplaza el pool general de la aplicación.

Prueba local con PG 17, base aleatoria y dos roles NOINHERIT sin superusuario:
se concedieron permisos a tablas Baileys al rol runtime (y SELECT a clientes y
usuarios), mientras el gateway no puede acceder a esas tablas. Un guard simulado
de importación hace fallar cualquier uso del pool global. Dos tenants recorren
auth, lease, guard, fencing, ledger y transporte simulado; no se probó bot real.
Los grants son una fixture amplia, no política revisada de mínimo privilegio;
el rol runtime puede acceder a datos de otros tenants y depende de lógica de
aplicación. El preflight del gateway es parcial, no protege todas las tablas ni
otras rutas. En la API real SQL gateway y resto usan actualmente el mismo pool;
este prototipo no separa sus conexiones ni sustituye el SQL libre.

Bloqueo de staging: `DB_CONNECTION` allí exige channel_binding=require. El
cliente Node `pg` usado por runtime prefiere SCRAM-PLUS pero no lo garantiza y
`strictNeonNodeConfig` rechaza require en vez de degradarlo; la conexión psql
exitosa NO prueba la seguridad de Node. No quitar ese requisito para facilitar la
prueba. Falta diseñar y verificar transporte Node equivalente, destino y roles
independientes en Neon, conexión directa de coordinación, migraciones de ensayo,
arranque aislado sin bot/red real, cleanup y supervisión. No se aplicaron grants
ni migraciones persistentes en Neon, ni se probó este runtime allí. NO PRODUCCIÓN.

## Prototipo Node SCRAM-PLUS: solo sonda de lectura

`ExperimentalChannelBindingClient` es un experimento aislado, no usado por
`server.js`, gateway ni runtime. Con `pg` exactamente 8.20.0 exige TLS con CA y
nombre verificados y que la autenticación SCRAM-SHA-256-PLUS haya sido validada
antes de liberar la conexión; rechaza trust, MD5, cleartext y falta de PLUS.
Depende de métodos privados de pg y rechaza otras versiones: necesita auditoría,
pruebas adversariales, mantenimiento y verificación de las interacciones con
pools, reconexiones y coordinador. No se considera apto para producción.

`baileysStagingNodePlusReadOnly.mjs` usa el cliente experimental y el preflight
independiente de la sonda psql. Si la URL dice sslmode=require, exige TLS
verify-full en memoria; no modifica la URL almacenada. Requiere
`channel_binding=require` y la clase exige PLUS (no lo rebaja a prefer); ejecuta
BEGIN READ ONLY, consulta metadatos y termina con ROLLBACK. No usa una conexión
app, no prueba runtime ni permisos, y su cliente prototipo no valida identidad
independiente de proyecto/rama. No ejecutar contra producción ni compartir URL.

Ensayo local PG 17/TLS con CA ficticia: PLUS correcto conectó; trust, contraseña
incorrecta, CA o nombre incorrectos se rechazaron. Mocks verifican preflight,
rollback y fallos sanitizados. Un servidor TLS simulado que ofrece solo SCRAM
sin PLUS fue rechazado sin recibir respuesta de contraseña. Falta revisión del
protocolo completo; no se ejecutó aún en Neon.
La separación real del gateway sigue pendiente y el runtime continúa cerrado.

## Pools separados con SCRAM-PLUS: prototipo local, no integrado

La sonda Node de lectura anterior fue ejecutada por el operador en Render/Neon:
`STAGING_NODE_PLUS_OK POSTGRES_MAJOR=18 TABLAS_PUBLICAS=0`. Esto valida UNA
conexión de la sonda con el cliente experimental, no un pool ni un lease remoto.

`staging/baileysSeparatedPools.js` crea dos pools separados mediante el cliente
experimental SCRAM-PLUS; exige host y base iguales y usuarios distintos, TLS
verificado y ausencia de acceso peligroso/DDL por roles verificables en el
preflight. El preflight del gateway exige las tablas Baileys e inspecciona
privilegios de manera parcial. El adaptador expone operaciones de BD para el
runtime y diagnóstico del gateway; no expone ni monta la ruta SQL. Inicialización
fallida cierra ambos pools, sin fallback a la conexión owner. La comprobación se
realiza al inicio, no en cada conexión ni ante cambios posteriores de permisos;
DNS/proxy/destino, privilegios, roles y todas las rutas requieren control externo.
El host y nombre de base no demuestran por sí solos el proyecto o rama.

En PostgreSQL 17 local, con TLS, SCRAM-PLUS y dos roles reales de prueba se
comprobó preflight, consultas/rollback en pool runtime, denegación al rol gateway,
error por ACL de gateway ampliada, contraseña o CA erróneas. Se compuso el runtime
experimental con pool separado y un lease de prueba también con SCRAM-PLUS y
sockets/bot simulados: dos tenants enviaron respuestas simuladas. Los permisos
concedidos al rol runtime son amplios sobre las tablas Baileys y NO son un diseño
final de mínimo privilegio; la base de pruebas y roles locales se eliminaron.
El lease del ensayo usa una clase ad hoc, NO integrada en el coordinador real.

No se crearon roles ni tablas persistentes en Neon, ni se ejecutó allí este
prototipo o el runtime. La BD de staging no tiene las tablas requeridas; antes de
una prueba real se necesita un plan revisado de roles específicos, esquema
ficticio, destino directo no-pooler, migraciones, claves, cleanup y apagado. El
bot real, gateway HTTP y múltiples vías de aplicación siguen usando conexiones
globales; el gateway SQL real no está conectado a este módulo. SCRAM-PLUS usa
hooks privados de pg y debe auditarse antes de uso operativo. No habilitar flags,
conectar WhatsApp ni tratar esta prueba como aislamiento integral o autorización
de producción.
