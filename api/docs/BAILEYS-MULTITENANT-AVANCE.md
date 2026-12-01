# Baileys multi-tenant: avance experimental, NO desplegable

## Estado actualizado en los dos repositorios aislados

Esta rama WIP aislada contiene únicamente cambios de Baileys sobre el commit base; no incorpora los cambios de trabajo de campo que aún están sin commit en otras copias. Se añadió un gestor inyectable de sockets por tenant, con pruebas simuladas de conexión, QR aislado, reconexión con backoff, cierres, llamadas y filtrado. El gestor **no está conectado a la inicialización ni al bot**: las pruebas no son una conexión real a WhatsApp ni validan durabilidad/entrega.

Existe un router de warm-up con validación JWT/admin y revalidación del tenant/rol en transacción, auditoría, confirmación para forzar READY y sin posibilidad de elegir tenant desde el cliente. **El router registrado en la aplicación responde 503 incondicionalmente**, incluso si se habilitan las variables, porque las restricciones de envío no están integradas. Las pruebas con el router en modo test verifican la autorización y el default cerrado. No activar `BAILEYS_MULTITENANT_ENABLED` ni `SQL_GATEWAY_DISABLED` para probarlo en producción; desactivar el gateway rompe funciones existentes.

En los dos envíos principales que atraviesan `whatsappService.js`, la sesión Baileys global ahora requiere que el destino global esté fijado al mismo tenant; si no, falla cerrado. Esto puede impedir envíos antes aceptados y debe comprobarse en el entorno de prueba. Es una lectura previa, no un bloqueo atómico frente a un cambio concurrente de destino: NO garantiza que un cambio de selector durante el envío sea seguro, ni cubre todos los caminos. No se habilitó multi-tenant, ni se aplicó la cola o ventana de 24 horas al proveedor existente. El usuario debe saber que la función de solo respuesta y los límites aún NO se aplican en la versión publicada ni en esta integración parcial.

Pruebas locales de esta rama WIP: bloque focal 38/38 por copia (incluye unitarias y PostgreSQL con esquema mínimo/JWT simulado o real según el caso); suite API sin DSN 293 aprobadas y 39 omitidas por copia. No se probó Neon restaurada ni se conectó un WhatsApp real. Hay un commit local WIP explícitamente incompleto; se intentó el push, pero no hay remoto Git configurado. No hay APK, migración aplicada ni despliegue.

## Continuación de la rama WIP (aún NO desplegable)

Verificación focal con PostgreSQL local descartable: 57/57 pruebas por repositorio, incluyendo migración simulada. Suite API anterior a la incorporación del módulo de migración: 296 aprobadas y 47 omitidas por repositorio. No validan Neon, múltiples réplicas reales ni conexión con WhatsApp.

- Se corrigió la pausa de warm-up: sigue bloqueando después del día 14 hasta reanudar o forzar READY. Se conservan días calendario, no días efectivos de actividad; al reanudar tras día 14 pasa a READY.
- Las entradas se serializan con el mismo bloqueo de tenant que las cuotas. Así la detección de más de 25 remitentes concurrentes observa los commits precedentes. La ventana de 24 horas usa la fecha del mensaje, no la de recepción, y no retrocede por eventos fuera de orden. El silencio de 15 minutos también bloquea envíos marcados como manuales; una baja STOP deberá registrarse siempre aunque no pueda responderse.
- `baileysPolicy.js` permite reservar conjuntamente ventana/cuota y warm-up en una sola transacción; un rechazo o error revierte ambas reservas. La función de confianza debe suministrarse desde el servidor. Ya hay un almacén experimental por tenant y una composición para pruebas; no está conectada a envíos reales ni al servidor.
- El gestor cierra el socket y libera el lease ante fallos de lectura/escritura de llaves Signal; un fallo tardío de un socket anterior no detiene el nuevo. Solo hay pruebas simuladas; el estado de una operación WhatsApp en vuelo sigue siendo incierto.
- Se preparó `baileysMigrateLegacy.js` como servicio experimental no expuesto: copia cifrada y atómica con comprobación de tenant vacío, número de cuenta, respaldo/parada confirmados, lock de tenant, registro único de importación y validación de lectura; conserva intacto el origen. La detención de todos los sockets legados y el respaldo son responsabilidad externa y no pueden demostrarse con esos booleanos. La codificación antigua `categoría-id` puede ser ambigua; revisar todos los tipos/identificadores de la versión real antes de usar. No hay comando operativo ni prueba con sesión real/Neon. El lease no aporta fencing de escritura o commit frente a particiones, y la tabla de importaciones no controla el proceso global. Volver a arrancar el origen después de que el nuevo socket use llaves actualizadas puede reactivar credenciales obsoletas; el rollback seguro requiere diseño y ensayo con restauración actualizada, no alcanza con conservar una copia antigua.
- Se preparó una entrada interna experimental del bot con tenant explícito resuelto desde BD y adaptador de respuesta inyectado, sin selector global ni fallback de tenant. Requiere un solo mensaje/remitente y no permite comandos de activación global. El socket no la invoca todavía; el adaptador responsable debe aplicar siempre la cola y controles, y faltan proteger también los envíos indirectos del bot, chat, medios y campañas. Se probó el contexto con mocks, no con WhatsApp real.
- Se preparó `baileysTenantInbound.js`: acepta solo un JID telefónico directo, registra la entrada, maneja STOP antes de deduplicación y mute, envía tormenta/respuestas por la cola y liga la respuesta a tenant y remitente. La baja y la pausa por STOP no resoluble se registran en PostgreSQL si está disponible, y se verifican al reservar un envío en el motor experimental. Si la base falla antes de registrar STOP, solo se cierra el socket local: no se puede garantizar una cuarentena durable ni entre réplicas. La transformación de medios y el ciclo completo siguen siendo dependencias inyectadas; el motor no se monta en servidor. LID sin número no se procesa. Pruebas con PG local y socket simulado, no WhatsApp real.
- `baileysTenantRuntime.js` compone gestor, puente, cola, cuota, safety y confianza inyectada; pruebas con sockets simulados y PostgreSQL local para dos tenants. El runtime no está iniciado en el servidor ni aplica las restricciones a rutas heredadas.
- Las bajas bloquean todos los envíos al contacto, no solo campañas. Un STOP no resoluble pausa la entidad. Las rutas experimentales de reanudación y gestión de contactos confiables exigen confirmación, revalidan admin/tenant y auditan en DB; el router real continúa en 503. Un contacto confiable no autoriza iniciar una conversación. Rotar la clave HMAC sin migración invalidaría bajas y contactos.
- No se han integrado el bot ni las rutas, el panel sigue respondiendo 503 y el SQL gateway continúa siendo un bloqueo de seguridad. La sesión heredada conserva sus comportamientos existentes (incluida su lógica de logout); no se ejecutaron cambios contra la sesión ni migraciones. No es una implementación terminada ni lista para producción.

## Alcance y decisiones

La primera versión fue preparada en una rama aislada y luego copiada a las dos copias de trabajo, que sí contienen cambios sin commit de trabajo de campo. Las piezas multi-tenant nuevas no se conectaron al servicio existente; se añadió solo la verificación parcial del tenant para los dos envíos mencionados y no se hizo despliegue, migración, escaneo, cierre de sesión o envío real. **No aplicar los SQL ni configurar variables en producción todavía.**

El usuario eligió: (1) respetar estrictamente solo-respuesta; no iniciar conversaciones automáticas, ni siquiera entre líneas de prueba; (2) migrar la sesión global original únicamente de manera supervisada, sin borrarla automáticamente. Por eso no se implementa un generador de diálogos ni programación de mensajes en frío. El horario 08:30–20:30 deberá aplicarse a las interacciones de prueba que queden permitidas sin contradecir el servicio al ciudadano, y requiere integración posterior.

## Situación existente y riesgos

- `baileysAuthPostgres.js` ya usa `baileys_auth_state(session_id,key_id)` en Neon; no usa disco en el código actual. La tabla antigua contiene datos de autenticación en JSON. Solo el servicio experimental de importación, no invocado, la lee y conserva; no se ha ejecutado contra la sesión existente.
- `baileysWhatsapp.js` mantiene un solo socket y su caché de JID es global. `whatsappService.js` envía por él sin pasar tenant. El bot usa un selector de destino global `whatsapp_bot_active_target` y `baileys-bot`; rutas administrativas y broadcasts asumen ese diseño. No es suficiente cambiar el ID de sesión: exige rediseñar ruteo entrante, sesiones conversacionales, medios, STOP, chat humano, broadcasts y proveedor por tenant, sin cambiar la ruta Meta.
- El gateway SQL heredado usa una conexión con privilegios amplios. REVOKE a `authenticated`/PUBLIC **no** restringe al owner de ese gateway. El cifrado nuevo protege el texto de la clave frente a lectura SQL si la clave de aplicación está fuera de la DB, pero no impide borrado, alteración, rollback de filas o compromiso de la aplicación/clave. Limitar y reemplazar el gateway es un bloqueo real antes de producción.
- WhatsApp Web/Baileys es no oficial: ninguna demora, límite o curva garantiza evitar bloqueos, cumplimiento de políticas o disponibilidad. Nunca se debe presentar como protección garantizada. Para mensajes masivos evaluar la plataforma oficial, consentimiento verificable y sus políticas vigentes.

## Piezas nuevas, no integradas

1. `baileysTenantAuthPostgres.js` y `baileys_tenant_auth.sql`: PK por tenant/categoría/llave, AES-256-GCM con AAD, HMAC para evitar UPDATE de contenido idéntico y escrituras agrupadas en transacción. Usa `rawQuery` y espera commit, sin debounce diferido que pierda estado Signal en un apagado. Las operaciones del adaptador se serializan; si fallan, dejan de operar. Una sesión incompleta, corrupta o clave incorrecta falla cerrada, conservando filas. Depende de exclusión del propietario del socket; no garantiza aislamiento ante owner malicioso ni revierte replays de filas antiguas.
2. `baileysTenantLease.js`: advisory lock **de sesión** sobre conexión dedicada y directa; evita dos propietarios cooperativos del mismo tenant mientras la conexión vive y notifica pérdida. No basta rechazar host `-pooler` para reconocer todos los proxys transaccionales; probar conexión real directa y límites de Neon. Una partición puede dejar otro socket vivo brevemente; hay que cerrar ante pérdida y verificar antes de cada operación. No protege de otros servicios que ignoren el lock ni de la sesión global antigua.
3. `baileysGuard.js`: FIFO de memoria por tenant con lectura, composing y pausas. Requiere callbacks de ventana, cuotas y lease; falla cerrado y no reintenta envíos inciertos. La cola y la última pausa no son persistentes: reinicios la pierden y todavía no se garantiza pausa entre procesos o tras reinicio. El flujo de bot todavía no la usa.
4. `baileysGuardPostgres.js` y `baileys_guard.sql`: registro por tenant de mensajes recientes, repetidos y 24 horas usando HMAC, detección de tormenta por 26 remitentes distintos y reserva transaccional de intentos (12/min, 120/h por defecto). La segunda repetición ya se suprime para poder cumplir «una sola respuesta»; la tercera silencia 15 minutos. Ignorar un evento mayor a 5 min es conservador: puede descartarse un mensaje legítimo retrasado. Los IDs son deduplicados y las tablas aún no tienen retención programada. Los JID de teléfono y LID deben normalizarse/resolverse de forma coherente antes de conectar: no dar permisos cruzados por alias inciertos. El cliente no debe poder invocar `recordInbound` ni elegir sus datos.
5. `baileysWarmup.js` y `baileys_warmup_state.sql`: curva `[5,7,10,15,20,25,30,40,45,50,55,60,70,80]` por día calendario de Buenos Aires; reserva con bloqueo de fila (cuenta intentos aunque el resultado luego sea incierto), restringe días 1–3 a contactos de confianza y pasa a READY desde día 15 si no está pausado. PAUSED bloquea las reservas en lugar de saltarse el límite. `isTrusted` debe venir de una lista autorizada en backend, nunca del cliente. El módulo no envía, no define números ni endpoints y no se aplica a los envíos existentes. La nueva política permite reservar minuto/hora y warm-up en una sola transacción con pruebas concurrentes, pero aún no está conectada a ningún envío.

## Variables previstas (solo entorno de pruebas)

- `BAILEYS_AUTH_ENCRYPTION_KEY`: 32 bytes aleatorios codificados en Base64, secreto estable fuera de PostgreSQL. Se puede generar localmente con `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`; no compartir ni registrar el resultado. Perderla impide recuperar las sesiones cifradas. No cambiarla sin un procedimiento ensayado de rotación/migración y respaldo seguro.
- `BAILEYS_GUARD_HASH_KEY`: otra clave independiente de 32 bytes Base64. Perderla o cambiarla invalida ventanas y deduplicación; se debe fallar cerrado y planificar su rotación.
- `BAILEYS_COORDINATOR_DATABASE_URL`: URL **directa**, no pooler transaccional, de la misma base; credenciales con mínimo privilegio. Cada sesión activa consume una conexión de coordinación mientras esté vinculada. No publicar la URL.
- Las variables existentes `DB_CONNECTION`/`DATABASE_URL`, `WHATSAPP_PROVIDER`, `BAILEYS_SESSION_ID` y `WHATSAPP_LINK_TOKEN` no fueron modificadas. Actualmente el proveedor es primordialmente global; la selección por tenant todavía no está implementada.

## Trabajo imprescindible antes de entrega

1. Definir propiedad exclusiva y fencing frente a reconexión, pérdida de DB, dos réplicas, cierre del proceso, `connectionReplaced`, rate limiting y DB caída. Integrar por feature flag desactivada con un gestor de sockets por tenant y pruebas de reinicio; no borrar credenciales corruptas automáticamente, porque una clave equivocada o una caída de DB no es logout. Diseñar reset explícito para `loggedOut`/`badSession` con respaldo, autorización y revisión.
2. Cambiar entrada/salida para pasar tenant explícito desde un contexto confiable a `handleInboundMetaWhatsAppPayload`, conversaciones, rutas de bot y chat, y todas las llamadas de `sendMessage`. Auditar LID/PN, imágenes, llamadas entrantes, filtros fromMe/grupos/canales y que los STOP nunca sean descartados por el antibucles. Impedir fallbacks a línea global o tenant 1.
3. Enlazar la cola a TODAS las vías Baileys, persistir/reconciliar resultados inciertos, aplicar de manera conjunta cuotas y warm-up, manejar backpressure, cierre, timeout, revalidación de consentimiento, ventana y lease; no reenviar automáticamente resultados ambiguos. Diseñar respuestas cortas coherentes en tormenta sin truncar instrucciones importantes.
4. Crear endpoints JWT con autorización admin/tenant revalidada en DB, CSRF según el cliente, no-store y sin QR o credenciales en logs; integrar panel. Dejar el proveedor Meta sin cambios funcionales y probar selección por tenant y por entorno. El endpoint global actual con token de enlace no es aislamiento multi-tenant.
5. Crear migración supervisada de la sesión original: identificar y confirmar tenant/número, exportar/respaldar cifradamente, verificar que no hay otro socket activo, importar transaccionalmente, comprobar recuperación y disponer rollback sin usar dos sockets a la vez; mantener original hasta aprobación. No ejecutar por simple `loggedOut`.
6. Ensayar en Neon restaurada (esquema real y permisos de owner) y con dos líneas/dispositivos de prueba consentidos, dos tenants, réplicas, caídas, estado corrupto, QR y reversión. Revisar efectos de 24 h sobre notificaciones existentes y uso de canal oficial; no se puede prometer «cero bloqueos».

## Verificación local

En PostgreSQL descartable `campo_offline_test` (solo localhost) las pruebas de adaptador, lease, cuota/ventana y warm-up pasaron. El bloque focal final fue 25/25 (incluye pruebas unitarias sin DB); la suite API sin DSN fue 286 aprobadas y 31 omitidas antes de dos casos adicionales de PostgreSQL, que sí se incluyeron en el focal final. En el primer ensayo de warm-up se detectó un error al comparar la fecha de PostgreSQL; se corrigió usando `date::text` y se repitió exitosamente, incluyendo carreras. Las pruebas no conectan WhatsApp ni usan Neon restaurada. Consultar `/home/user/whatsapp-baileys-focal-final.log` y `/home/user/whatsapp-baileys-api-final.log` para los resultados detallados.

## Actualización de integración experimental (reemplaza el estado anterior si difiere)

En ambos WIP, sin commit ni despliegue: existen borradores de safety/STOP durable, contactos de confianza con HMAC, runtime compuesto, admin de QR/sesión inyectado y adaptador de payload texto/ubicación/imagen. El router instalado por defecto sigue 503 y el runtime configurado **no se llama desde server.js**. El contexto interno también redirige los envíos indirectos de `sendBotWhatsAppText`/`sendTenantWhatsAppText` a la cola vinculada al remitente y no hace fallback a la sesión global ante fallo; esto NO cubre todas las vías de salida.

Se inspeccionó el código de la versión instalada de Baileys: `getHttpStream` usa `fetch` sin propagar `signal` ni deshabilitar redirecciones y el camino de descifrado no comprueba aquí MAC/hash del contenido. Por eso `downloadTenantImage` está **deshabilitado por defecto**: la validación de URL, límite de bytes y el AbortSignal pasados a un downloader de ensayo NO constituyen un transporte seguro. Falta implementación de descarga real con límite efectivo de bytes cifrados/descifrados y tiempo, sin redirecciones inseguras ni SSRF/DNS rebinding, autenticación criptográfica de medios y limpieza/cupos por tenant; también validar imágenes antes de subirlas. No montar el runtime mientras esto y los demás bloqueos estén abiertos. Los medios v2 se asocian al tenant, pero el almacén memoria es efímero y compartido y se mantiene compatibilidad con entradas legacy sin tenant; no garantiza aislamiento integral o disponibilidad. Requiere revisión al migrar y al enrutar fotos.

Admin experimental de conexión revalida y audita la **solicitud** antes de iniciar/parar un socket, pero la transacción concluye antes del efecto externo: existe carrera con revocación de permisos y la auditoría no demuestra éxito. Estado/QR solo muestra el socket de la réplica local; no hay ruteo a propietario ni fencing total. No activar panel hasta resolverlo y ensayar concurrencia y fallas de commit.

Pruebas locales secuenciales en cada WIP: **123/123 focales Baileys** con PostgreSQL descartable y sockets simulados; suite API sin DSN destructivo **323 aprobadas, 76 omitidas**. Los grupos omitidos incluyen pruebas PG que se ejecutaron por separado solo en el bloque focal Baileys. Los logs son `/home/user/baileys-focal-latest-{web,android}.log` y `/home/user/baileys-full-latest-{web,android}.log`. No son prueba de WhatsApp real, Neon ni réplicas. El ZIP de continuación anterior no incluye estos cambios.

Bloqueos antes de producción: gateway SQL owner, salidas legacy y otras vías (incluye chat/campañas), STOP concurrente con envío y caída de DB, coordinación de réplicas/fencing, cola y espaciado persistente, resolución LID, control de horario de números de prueba, seguridad de medios, UI/control QR entre réplicas, migración/rollback supervisados y pruebas integrales reales. No tocar sesión global, no habilitar flags ni correr migraciones en producción, no fusionar a main.

## Avance posterior al push WIP (todavía no desplegable)

- `baileys_tenant_safety` incorpora una revisión monotónica. Cada pausa incrementa la revisión aunque el motivo sea idéntico; reanudar exige motivo y revisión obtenidos al consultar el estado. Así una revisión anterior no cancela una pausa nueva. El SQL experimental incluye `ADD COLUMN IF NOT EXISTS` para una tabla de ensayo previa: no aplicarlo a producción sin plan y ensayo de migración.
- La administración experimental audita la solicitud antes y revalida nuevamente bajo `FOR SHARE` mientras se ejecuta `runtime.start/stop`: una revocación concurrente espera a que concluya esa acción. Se ensayó en PostgreSQL local con timeout de lock. No demuestra que el socket conectó, que la operación terminó si falla el commit posterior, ni que revocar un usuario cancele una conexión ya iniciada. Puede mantener filas bloqueadas si el runtime se demora; falta límite operativo y diseño de una operación externa cancelable, además de control entre réplicas. El router real continúa 503.
- Si `BAILEYS_MULTITENANT_ENABLED=true`, el inicio, envío, reset y QR globales fallan cerrados y la consola global `/baileys/*` retorna 503 antes de actuar. Con flag apagado se conserva el modo legacy. Este switch NO es un corte completo: no cerrar por sí mismo sockets antiguos en otros procesos, no coordina la antigua sesión global ni verifica que todas las réplicas usen el mismo código/configuración. Es necesario parar y verificar externamente todas las instancias legacy antes de un eventual corte; no modificar flags en caliente ni habilitarlo en producción.
- Prueba secuencial de 23 archivos en PostgreSQL descartable y sockets simulados: **134 aprobadas, 1 omitida por repo** (`/home/user/baileys-safety-cutover-{web,android}.log`). Persisten los bloqueos del gateway SQL owner, resto de vías de envío, medios, STOP entre reserva y red, fencing, cola, despliegue real y pruebas WhatsApp/Neon. El cambio todavía no fue incluido en los commits WIP subidos por el usuario.

## Continuación: separación, sesión legacy y verificación de medios (WIP)

- El adaptador PG experimental puede guardar `next_attempt_at` por tenant y reservar una separación aleatoria de 2,5–5,5 segundos en la misma transacción de cuota/ventana/safety/warm-up. El runtime configurado no montado la habilita; la cola espera si recibe `spacing_wait`, revalida lease/socket y nunca reintenta un envío de red incierto. Pruebas con dos objetos store, concurrencia, reversión de cuota y reinicio simulado. Esto persiste **separación entre reservas**, no una cola durable, ni una garantía exacta entre envíos de red durante particiones o sockets fuera de control. No resuelve STOP concurrente ni fencing.
- En el servicio global, `loggedOut` o `badSession` ahora conservan filas de credenciales, limpian el QR, marcan `needs_relink` y no reconectan automáticamente en el proceso actual. Eventos de sockets anteriores se ignoran. El reset manual existente continúa siendo destructivo y requiere decisión explícita; el estado `needs_relink` está en memoria y no impide que otro proceso o reinicio arranque el legacy. No se ejecutó sobre una sesión real; además es un cambio de comportamiento de producción si en algún momento se fusiona, por lo que requiere ensayo y procedimiento operativo.
- Se añadió `baileysTenantMediaCrypto.js`, una rutina no conectada que verifica límite, MAC y hashes cifrado/plano antes de devolver el contenido. Tests con contenido cifrado construido localmente y alteraciones. No verifica que sea una imagen segura ni resuelve descarga/SSRF/redirects/DNS/tiempos, y no se probó con medios WhatsApp reales. La descarga real permanece deshabilitada.
- Suite focal de 25 archivos: **145 aprobadas y 1 omitida** por repo con PostgreSQL local y sockets simulados. Suite API sin DSN destructivo: **333 aprobadas y 81 omitidas** por repo. Logs `/home/user/baileys-continuado-{web,android}.log` y `/home/user/baileys-continuado-api-{web,android}.log`.

Estos cambios son posteriores a los commits WIP `a013add`/`4960943` del usuario; aún no están en GitHub. No aplicar migraciones o flags ni subir a main. Persisten los bloqueos anteriores, en especial gateway SQL, todos los envíos, compatibilidad del cliente con el gateway deshabilitado, pruebas reales y procedimiento de corte/rollback.

## Pipeline de imágenes posterior (experimental, no conectado)

En ambos WIP se preparó un transporte HTTPS sin redirects ni compresión que valida el host, resuelve IPv4, rechaza rangos locales/especiales y fija la IP comprobada al socket; impone timeout y límite de bytes cifrados. Se combina en pruebas con MAC/SHA, límite de píxeles, decodificación con Sharp y recodificación JPEG sin metadatos. Hay límites de concurrencia en memoria. `sharp` 0.35.5 se agregó explícitamente a package/lock; `npm ci --ignore-scripts` en instalación limpia Linux y carga de Sharp pasaron, con advertencias de engine de dependencias preexistentes de emulador. El almacén v2 tiene límites de entradas/bytes, expiración por temporizador e identificación por tenant, separado del legacy. El contexto interno del bot ya no admite URL directa ni medio legacy como foto tenant.

Las pruebas de red usan transporte y DNS simulados, no TLS/CDN ni medios reales de WhatsApp. Falta revisión independiente del filtrado IPv4 y rangos, compatibilidad real de directPath/hosts, pruebas de TLS e interrupción de socket reales, validación del uso de Sharp en el entorno de despliegue y recursos/concurrencia entre réplicas. El pipeline `createExperimentalSecureTenantPayload` **no se usa en el runtime**; descarga real sigue deshabilitada. No confundir estas pruebas con habilitación segura de fotos.

Bloque focal local secuencial: 30 archivos, **162 aprobadas y 1 omitida por repo**, PG descartable y mocks. Suite API sin DSN de test: **350 aprobadas y 81 omitidas por repo**. Logs `/home/user/baileys-medios-total-{web,android}.log` y `/home/user/baileys-medios-api-{web,android}.log`. Sin WhatsApp real, Neon ni réplicas. Los cambios posteriores al checkpoint WIP no están en el ZIP anterior ni subidos. Persisten gateway SQL, envíos, STOP/particiones, colas, UI y migración/rollback. No integrar a main ni ejecutar flags/SQL en producción.

### Corrección adicional: STOP y pérdida de lease

Se identificó un hueco en la composición anterior: el gestor verificaba el lease antes de llamar al puente y, si fallaba, descartaba el evento incluso si era STOP; la prueba aislada del puente no detectaba ese camino. Ahora el gestor entrega el evento activo al puente, que verifica el lease y, si el mensaje es STOP y falla, intenta persistir la pausa y detener el socket. Test compuesto con PostgreSQL local y socket simulado comprueba cuarentena durable y ausencia de envío. La dependencia `onInbound` del gestor debe siempre verificar por sí misma el lease (el runtime experimental usa el puente). No se garantiza cuarentena si la DB también está caída, ni si el socket ya se invalidó antes de entregar el evento. El fix sigue no montado en servidor.

El guard PG dispone de `cleanupTenant` por lotes acotados, serializado con el mismo lock por tenant, para eliminar contactos sin ventana/mute vigente, deduplicaciones antiguas e intentos más allá del período de cuota. No toca opt-outs, pausas ni confianza. Se probó localmente con aislamiento de tenant y lotes; todavía no existe scheduler, monitoreo ni ensayo de retención operativa. No invocar desde cliente ni desplegar sin revisión de operaciones.

Tras el ajuste STOP/lease y retención, focal completo secuencial: **164 aprobadas y 1 omitida en cada repo** (`/home/user/baileys-retention-focal-{web,android}.log`). Continúan las limitaciones de entorno y bloqueos anteriores.

## Auditoría de dependencias observada en staging

El despliegue temporal del commit WIP anterior informó tres vulnerabilidades. La auditoría local de ese lock señaló `nodemon`/`minimatch`/`brace-expansion` en dependencias de desarrollo (2 moderadas, 1 alta); `npm audit --omit=dev` mostró 0 en ese momento. En el WIP posterior se reemplazó `nodemon` por `node --watch` (solo script dev) y se regeneró el lock; `npm audit` mostró 0 para las versiones registradas al momento de verificar. Se comprobó reinicio al cambiar un archivo bajo Node 22 y `npm ci --ignore-scripts` en carpeta limpia. No es garantía futura, ni aplica retroactivamente al commit desplegado en Render. No se utilizó `npm audit fix` en producción.

La prueba Render `NEON_PRUEBA_OK` solo comprueba conexión `SELECT 1`; no confirma el esquema, identidad del proyecto ni la integración. El código de aplicación normaliza `sslmode=require` a compatibilidad libpq, que puede reducir validación de certificado, por lo que antes de usar la API real debe configurarse y comprobarse TLS `verify-full` o corregirse el código, sin revelar credenciales. No habilitar WhatsApp ni crear esquema hasta verificar destino de pruebas.

## Ensayo local de esquema de pruebas

`tests/baileysStagingSchema.postgres.test.js` crea un esquema con nombre aleatorio y stubs mínimos de `clientes` y `usuarios` dentro de una sola transacción. Aplica seis migraciones experimentales y usa dos tenants ficticios para comprobar, con servicios y consulta inyectada en esa transacción, confianza, baja STOP y pausa por tenant. Revierte la transacción y comprueba que el esquema ya no exista tanto en el caso normal como ante un fallo simulado. Sin red WhatsApp ni API. Un rechazo comprobado impide DSN remoto y exige `127.0.0.1:55442/campo_offline_test` sin parámetros; no modificar esta barrera para ejecutar en Neon. Este ensayo no prueba permisos reales/RLS, condiciones concurrentes de la base, migración completa, cifrado de conexión, deploy ni WhatsApp; sus stubs no son un esquema de aplicación. Los adaptadores transaccionales inyectados reutilizan una transacción exterior; no prueban commits independientes ni aislamiento a nivel de red. Un eventual ensayo en Neon requiere runner aparte, preflight inequívoco de destino y TLS, permisos mínimos, aislamiento y pruebas previas; no está disponible aún.

## Sonda remota de solo lectura (todavía no desplegada)

`api/scripts/baileysStagingReadOnly.mjs` es un proceso manual aislado; no es un servidor web, no debe reemplazar el Start Command de Render, no importa ni inicia API/Baileys y no aplica migraciones. `api/staging/neonReadOnlyProbe.js` valida confirmación explícita, hostname Neon y base esperados por separado, URL con `sslmode=verify-full`, sin overrides de parámetros y sin variables `PG*` ni ajustes Node que puedan debilitar TLS. Establece `ssl.rejectUnauthorized=true` y nombre de servidor, ejecuta únicamente `BEGIN READ ONLY`, consulta versión/número de tablas públicas y hace `ROLLBACK` y cierre; omite errores y secretos. `pg` usa channel binding cuando se ofrece pero no exige la semántica libpq `channel_binding=require`, por ello esta versión rechaza ese parámetro: compatibilidad pendiente, no se solicita cambiar credenciales ahora. El cotejo del host no prueba que se eligió el proyecto de pruebas; el operador debe verificar en ambas consolas independientemente. Idealmente usar un rol sin permisos de escritura, aun para esta sonda. No la ejecutar hasta publicar la rama WIP y revisar destino, canal TLS y mecanismo de ejecución one-off; no modificar el servicio temporal sin un plan.

Los tests de preflight/cleanup usan cliente simulado. Un test adicional usa PostgreSQL local real mediante una inyección de cliente y confirma `transaction_read_only=on`; no es una conexión real Neon/TLS ni valida certificados de red. No demuestra seguridad de producción ni previene que se marquen manualmente datos productivos como prueba. La sonda no realiza la fase de escritura temporal: esa requiere diseño y autorización separados.

Ensayo TLS adicional con Node 22 y `pg`: frente a un servidor TLS simulado local, el cliente rechazó un certificado autofirmado (`DEPTH_ZERO_SELF_SIGNED_CERT`) y, con ese certificado confiado solo para el ensayo, rechazó un nombre DNS distinto (`ERR_TLS_CERT_ALTNAME_INVALID`). Esto prueba la configuración del cliente en ese montaje, no la conexión real a Neon, ni sustituye la verificación independiente del destino o los permisos.

## Sonda de solo lectura con psql y channel binding requerido

Render Free confirmó que `psql` existe, pero aún no conocemos su versión/libpq. `staging/neonPsqlReadOnly.js` y `scripts/baileysStagingPsqlReadOnly.mjs` son una alternativa no desplegada: comprueban confirmación explícita, host Neon y nombre de base esperados independientemente, y rechazan overrides de URL; conservan `channel_binding=require`. Para el hijo `psql` de versión 16+ crean un entorno mínimo con `PGCHANNELBINDING=require`, `PGSSLMODE=verify-full`, `PGSSLROOTCERT=system` y datos de conexión, sin exponer URL/contraseña en argumentos ni errores. Ejecutan transacción `BEGIN READ ONLY`, leen nombre/versión/número de tablas públicas, `ROLLBACK` y muestran solamente versión y número de tablas; no escriben esquema ni arrancan API o WhatsApp. No alteran DB_CONNECTION. La comparación del host no demuestra que el operador eligió pruebas; también se necesita verificación independiente, preferiblemente con rol de solo lectura. El script falla cerrado ante parámetros inesperados, versiones viejas, errores de TLS o autenticación y resultados inválidos. No es un servidor web ni debe usarse solo como Start Command de Render.

Pruebas: unitarias con proceso simulado y PostgreSQL 17 descartable con TLS, SCRAM y CA ficticia: psql conectó con channel binding requerido, rechazó nombre de host incorrecto y también rechazó autenticación `trust` sin channel binding. La CA ficticia fue configurada explícitamente en ese ensayo, no fue prueba del `sslrootcert=system` de Render ni conexión Neon real. La sonda y los scripts aún no se han ejecutado en Neon ni en Render; falta publicar este cambio, confirmar versión y CA de Render y decidir ejecución temporal que se repetirá en cada reinicio hasta restaurar el Start Command. Nunca desactivar `channel_binding=require` para facilitar la prueba.

## Rol experimental, prueba local (no instrucción para Neon)

`tests/baileysStagingRole.postgres.test.js` usa solo `127.0.0.1:55442/campo_offline_test`. Dentro de una transacción crea un rol temporal `NOLOGIN`, sin superusuario, creación de roles, bases ni BYPASSRLS; concede CREATE sobre la base descartable, cambia a ese rol y construye un esquema privado temporal con stubs de `clientes` y `usuarios` y seis migraciones. Comprueba que el rol no puede crear tablas en `public`, y que el rol y el esquema desaparecen al hacer ROLLBACK tanto en éxito como en fallo inyectado. No inicia API ni WhatsApp. `CREATE` a nivel de base aún permite crear otros esquemas, y el rol de ensayo hereda privilegios `PUBLIC`: no es prueba integral de mínimo privilegio. Se usó `SET LOCAL ROLE`, no login ni permisos de Neon. Neon puede tener ACLs y restricciones distintas, y los roles creados por consola pueden recibir privilegios elevados; no ejecutar este ensayo allí ni aplicar sus grants sin diseñar y auditar el plan del entorno real. Las credenciales y sesión productivas no se tocan.

## Cortafuegos del gateway SQL en modo multitenant experimental

`/api/sql/query` y `/api/sql/location` devuelven ahora 503 cuando `BAILEYS_MULTITENANT_ENABLED=true`, incluso si `SQL_GATEWAY_DISABLED` está ausente o en falso. También siguen bloqueados si `SQL_GATEWAY_DISABLED=true`. El cierre ocurre antes de autenticación/contexto para evitar consultas de base o side effects en peticiones rechazadas; una petición sin autenticación recibe 503 cuando el gateway está desactivado. Normalización de flag coincide con legacy (`trim`, minúsculas). La combinación de flags no inicia el runtime: el router real sigue bloqueado y el adaptador configurado sigue exigiendo ambos flags. NO activar los flags en producción: el gateway se usa en funciones existentes y su bloqueo las interrumpe. El modo normal con flags apagados continúa exponiendo SQL libre como owner y sigue siendo vulnerable. No se han migrado las funciones que dependen del gateway, ni restringido otras rutas/procesos, conexiones owner, o peticiones ya en curso; no hacer cambios de flags en caliente ni presumir aislamiento integral. Se requieren endpoints acotados, credenciales/privilegios adecuados, revisión completa y parada coherente de todas las réplicas antes de cualquier activación.

Pruebas HTTP con autenticación simulada validan el cierre de ambas rutas incluso con flag SQL en falso, sin consultas DB/efectos de middleware. Ensayo PostgreSQL local crea datos ficticios en esquema transaccional y envía dos solicitudes con JWT firmado a ambas rutas: recibe 503 y conserva los registros; como el rechazo ocurre antes de autenticar, este ensayo NO valida autorización por tenant ni la ruta completa cuando el gateway está habilitado. La suite focal incluye PG local y la API completa se ejecutó separadamente sin DSN de pruebas destructivas.

## Directorio de nombres para detalle de pedido (prototipo opt-in)

Se preparó un único reemplazo parcial del SQL de cliente: la búsqueda complementaria de nombres históricos del detalle de pedido. `POST /api/directorio/nombres` está montado pero cerrado por defecto (`DIRECTORIO_NOMBRES_API_ENABLED` distinto de `true` devuelve 503 antes de autenticación). El frontend conserva el camino legado salvo que `APP_CONFIG.app.directorioNombresApi` sea booleano `true`. Con ese opt-in el cliente no vuelve al SQL libre cuando falla la API; muestra `Usuario #id`. La memoria de nombres descarta respuestas pendientes tras reset de tenant o cambio de JWT. La caché heredada de usuarios y otras lecturas siguen existiendo.

La ruta exige JWT con `tenant_id`, usuario activo, entidad activa y rol admin/administrador/técnico/supervisor vigente en BD. En una sentencia parametrizada vuelve a comprobar actor, entidad y rol y restringe los IDs solicitados a esa misma entidad; no acepta tenant del body y rechaza esquema sin columna verificable. Soporta `tenant_id` o, si no existe, `cliente_id`, con preferencia por `tenant_id` al igual que la autorización actual. Límite 50 IDs enteros positivos hasta 2147483647; incluye usuarios inactivos de la entidad para el historial y devuelve solo id y nombre visible (email únicamente como fallback cuando no hay nombre), con `Cache-Control: no-store`. No aplica filtros de rubro ni autorización por pedido: un usuario admitido que conozca IDs puede consultar esos datos de cualquier usuario de su entidad. Este alcance y el fallback a email requieren revisión de privacidad y producto antes de activar; el rate limit general del servidor no es una cuota durable por usuario o réplica.

La prueba local usa dos bases nuevas con nombres aleatorios, crea stubs y las elimina; solo acepta DSN `127.0.0.1:55442/campo_offline_test` sin parámetros y requiere privilegio local CREATE DATABASE. Un apagado abrupto puede dejar una base de nombre `gn_dir_test_*`, verificar antes de cualquier limpieza. Ensaya HTTP en router con JWT y PostgreSQL real, dos tenants ficticios y variantes de columna, roles, errores de sesión, IDs y falta de columna. El montaje en app completa cerrado se verifica con DB simulada. Pruebas de frontend ensayan cambio de JWT/reset, offline, error sin fallback y modo heredado. No se probó en navegador/dispositivo real, schema de producción, Neon, red real ni condiciones de carrera entre múltiples réplicas; las consultas de autorización heredadas tienen comportamientos fallback fuera de esta ruta. La caché global previa de usuarios, la invalidez/revocación de JWT y otras funciones SQL necesitan revisión separada.

Últimos ensayos por repo con Node 22: focal de estos archivos más seguridad SQL, 35/35 aprobados con PostgreSQL local; API completa sin DSN, 369 aprobados y 99 omitidos. Logs `/home/user/directorio-nombres-focal-{web,android}.log` y `/home/user/directorio-api-baileys-{web,android}-wip.log`. No activar ninguno de los dos opt-ins ni cerrar el gateway: este cambio migra solo una lectura y no soluciona el riesgo de SQL owner en modo legado, ni habilita Baileys, ni prueba aislamiento integral.

## Caché de usuarios activos y plan de retiro del gateway

Avance posterior: endpoint y cliente opt-in para caché de usuarios activos. Sus límites de privacidad, pruebas y condiciones de corte se documentan en `PLAN-RETIRO-GATEWAY-SQL.md`. No activar flags, no cerrar gateway ni desplegar: el cambio reemplaza una lectura, no el resto de operaciones ni otras vías de acceso owner. La precarga del nuevo módulo fue verificada offline en Chromium local; sigue pendiente una prueba de actualización parcial de service worker con cola realista.

## Sonda de sesión independiente del gateway y verificación adicional de lease

Se preparó `GET /api/sesion/estado`, cerrada por defecto con `API_SESION_ESTADO_ENABLED`. Verifica firma/vigencia JWT, IDs estrictos, usuario y entidad activos y coincidencia del tenant en BD sin confiar en un tenant enviado por el cliente ni sembrar el selector de WhatsApp. No devuelve datos personales ni detalle de errores, usa `no-store` y, una vez habilitada, distingue sesión rechazada (401/403) de error de verificación/BD (503). La validación de host conserva el middleware existente y sus límites de configuración. El helper `sonda-sesion-api.js` está creado y probado con timeout, sin redirects/credenciales de cookies, y descarta cambios detectados de token, pero **no está integrado** a heartbeat, indicadores ni sincronización offline: no demuestra conectividad de todas las funciones y no cambia la operación actual. La identidad del token puede cambiar y volver al mismo valor entre comprobaciones: un consumidor futuro debe agregar generación de sesión y controlar cancelación, cola e in-flight. La sonda aún no está incluida en precaché del SW porque no se importa; debe incorporarse y ensayar la actualización offline antes de integrarla. La ruta no sustituye autenticación global, JWT revocables ni TLS seguro hacia DB.

En Baileys experimental, el manager rechaza llamadas de llaves Signal procedentes de una generación de socket inválida y entrega al adaptador una función para comprobar el lease. `usePostgresTenantAuthState` la ejecuta al cargar el estado, al ejecutar cada operación encolada y dentro de la transacción antes y después de las escrituras; `saveCreds` sigue tomando el snapshot antes de encolar. El runtime configurado y la migración experimental proveen el verificador. El adaptador exige un verificador explícito y falla antes de leer credenciales si falta. Los tests aislados inyectan un verificador simulado; una función ficticia no constituye coordinación real. La migración sigue sin exponerse ni ejecutarse contra sesión real.

Esto reduce ventanas de operación de procesos obsoletos pero **no es fencing completo**: si el lease cae después de la última comprobación y antes del COMMIT, o si la operación de red ya fue emitida, puede haber efecto de un propietario anterior; tampoco garantiza STOP cuando la base está inaccesible. Los tiempos y volumen de consultas adicionales al coordinador, bloqueos, recuperación y señales de pérdida de red deben probarse. No habilitar runtime ni vincular cuentas hasta resolver fencing/particiones, gateway, todas las vías legacy y demás condiciones anteriores.

Pruebas Node 22 por repo: focal de 12 archivos, 95/95 aprobadas con PG local, JWT y sockets simulados. Se terminó una única conexión de lease local seleccionada por nombre aleatorio y se verificó que un adaptador anterior no escribe después de detectar pérdida y que otro puede adquirir el lease; no es una simulación exhaustiva de redes partidas. También se ensayó rollback ante pérdida simulada durante transacción y snapshots de credenciales. Los tests de auth ahora exigen `127.0.0.1:55442/campo_offline_test` sin parámetros. Ensayo de directorio ajustado para esperar cierre del pool y eliminar bases sin `FORCE`, después de detectar una carrera de limpieza; las repeticiones pasaron y no quedaron bases temporales. API completa sin DSN destructivo: 388 aprobadas y 112 omitidas por repo. Logs `/home/user/gateway-baileys-focal-{web,android}.log` y `/home/user/gateway-baileys-api-{web,android}.log`. No hay despliegue, QR, Neon real ni tráfico WhatsApp.

## Fencing experimental para autenticación y migración; fallback Neon directo

**Estado: parcial, NO listo para producción.** La migración nueva `baileys_tenant_fence.sql` es experimental y solo se aplicó a bases locales desechables, nunca a Neon ni a una sesión real. El lease en modo `requireFence` aumenta una generación `bigint` por tenant usando la misma conexión PostgreSQL que conserva el advisory lock y entrega un token junto con una identidad de instalación UUID. El runtime configurado experimental exige ese modo; el manager pasa el token al adaptador y las escrituras de credenciales/llaves Signal usan `withBaileysTenantFence`, que bloquea la fila correspondiente y comprueba tenant, generación e identidad en la misma transacción de escritura. La migración de sesión legacy, aún no expuesta, también exige el lease fenced y mantiene el lock de fencing durante toda la transacción. Si falta la tabla o la identidad, falla cerrado. En el modo compatible del lease, si la tabla existe, el código actual también incrementa la generación; si no existe puede obtener un lease sin fencing, por eso el runtime configurado y la migración exigen explícitamente `requireFence`. No mezclar versiones de procesos viejas que no incrementen esta generación.

La toma nueva espera cualquier transacción anterior que todavía tenga la fila bloqueada, y después incrementa la generación; el token anterior ya no puede escribir mediante ese adaptador. Una transacción antigua que ya tenía el lock puede completar **antes** de que la nueva generación se entregue, aun después de perder el advisory lock. Se comprobó en PostgreSQL local terminando la conexión coordinadora y observando el bloqueo real de la nueva adquisición. También se comprobó rechazo de token obsoleto, otra entidad y la ausencia del esquema, y se ejecutó una escritura de auth válida con el nuevo propietario. Dos bases locales con igual generación pero UUID distinto rechazaron el token cruzado. La identidad evita una confusión accidental entre bases inicializadas por separado, pero un clon/restauración copia el UUID; no prueba proyecto, branch o destino. Verificación independiente de destino y aislamiento de credenciales siguen siendo obligatorios.

Este mecanismo cubre solo las transacciones que usan explícitamente el wrapper: las de autenticación del runtime configurado y la migración preparada. Las cuotas, guardas, STOP, contactos confiables, estado administrativo y otros servicios **no están todos fenced**; falta definir operaciones que deban poder procesar una baja incluso sin lease. Una aplicación anterior, SQL arbitrario owner, permisos elevados, borrado/reset de la tabla o restauración que retroceda el contador puede invalidar la garantía. Se requiere detener todas las versiones viejas, restringir privilegios, preservar generaciones y coordinar backup/restore antes de operar. El lock puede bloquear nuevas tomas si queda una transacción vieja colgada: faltan timeouts y pruebas de partición/recuperación. Tampoco puede revocar un envío WhatsApp ya entregado a la red: sin una primitiva de idempotencia/fencing del proveedor no hay garantía de exactamente una entrega. No confundir el fencing de PG con protección completa de socket/envío/STOP.

Para el gateway se agregó `APP_CONFIG.app.bloquearNeonDirecto === true`: en `initNeonImpl` se descarta la cadena directa y no se cae al SDK Neon si la API falta o falla. Por defecto mantiene el comportamiento legado y no se activó. Esta preferencia en cliente no es una barrera contra un usuario modificado ni revoca secretos ya distribuidos; se deben retirar credenciales del cliente, identificar todos sus consumidores y rotarlas de forma supervisada. No arregla heartbeat ni el resto de lecturas/escrituras SQL. La caché shell cambió a v298; Chromium local verificó precarga e importación offline de los módulos, no la actualización parcial ni la cola en un dispositivo real.

Node 22, por repo: 44 archivos focales con PostgreSQL local, 249 pruebas aprobadas; suite API sin DSN destructivo, 390 aprobadas y 120 omitidas. Ensayos usan bases aleatorias aisladas en `127.0.0.1:55442/campo_offline_test`, con borrado normal sin FORCE; no quedaron bases temporales al terminar. Logs `/home/user/fencing-gateway-focal-{web,android}.log` y `/home/user/fencing-gateway-api-{web,android}.log`. No se activaron flags, no se publicó, no se migró la sesión, no hubo mensajes ni API de producción.

### Incremento local: fencing de la reserva combinada (experimental)
La composición configurada exige ahora el token vigente para la transacción de
reserva de guard, safety, confianza y warmup. La prueba local con PostgreSQL y
socket simulado verifica una reserva válida y, tras alterar la generación,
rechaza la siguiente sin registrar reserva ni emitir respuesta. También registra
un STOP con generación obsoleta pero lease todavía aparentemente válido;
STOP/pausas no usan este wrapper. Cuando el lease falla, el puente intenta
cuarentena y cierra el socket; no se garantiza recepción ni persistencia si la
base falla o el socket ya fue invalidado.

Esto NO protege recordInbound, cambios administrativos, mutaciones por otras
vías ni efectos externos; hay ventana entre commit y envío, y un proceso antiguo
puede ignorar fencing. No usarlo como garantía de entrega única ni habilitar el
runtime. Las 44 pruebas focales pasaron 250/250 en PostgreSQL local por repo;
la suite API sin DSN pasó 390, con 121 omitidas por repo. Sin prueba de red real.

## TLS estricto opcional para el driver Node (avance incompleto)

`PG_STRICT_TLS_ENABLED=true` usa configuración explícita en el pool API y el
coordinador Baileys, con verificación de certificado/nombre y channel binding
preferido por pg. Acepta solo host Neon, URL sin parámetros alternativos ni
variables PG auxiliares, y exige `sslmode=verify-full`. Rechaza expresamente
`channel_binding=require`: el driver JS puede hacer fallback, por lo que no es
seguro fingir que lo impone. No cambiar la cadena del usuario ni activar el
flag para eludir esa exigencia. El comportamiento legado, que puede desactivar
la verificación de certificado, permanece por defecto y sigue siendo inseguro.

Ensayo local con PostgreSQL 17 SCRAM/TLS, CA local inyectada solo en el test,
Node 22 y pg: certificado/nombre correcto conectó; CA o nombre erróneos fueron
rechazados. La configuración intencionalmente insegura aceptó ese mismo servidor
con CA y nombre incorrectos. Este ensayo no usa Neon ni prueba las CA de Render,
ni comprueba que la conexión haya negociado SCRAM-PLUS. La función está cubierta
por tests de parsing, pool y coordinador con simulación; no es política integral
para otras librerías, CLI, versiones antiguas, ni mitiga endpoints SQL arbitrario.
Hace falta solución revisada que imponga channel binding o un driver que lo soporte,
prueba real supervisada con rol restringido y migración sin caída. No se activó.

## Actualización parcial de shell offline (WIP)

El SW v299 ensaya impedir la activación cuando falla cualquier precarga de los
243 recursos enumerados: espera el resultado de todas, rechaza redirecciones y
respuestas opacas o HTTP no satisfactorias, y solo después llama skipWaiting.
En un fallo borra la nueva caché parcial si no existía antes; nunca elimina la
preexistente. En activate limita la limpieza a caches de nombre pmg-shell-v*,
en vez de borrar caches de otros usos. Cada futura versión del shell debe usar
un nombre nuevo; no es seguro reutilizar la caché de una versión activa.

Chromium local web/Android: con SW v298 activo se guardó y congeló una operación
ficticia usando el módulo real de cola de campo; se simuló un 503 en un módulo
durante la actualización v299, se observó instalación rechazada, permanencia de
v298 e import offline y cola intacta. Al restaurar red el reintento completó,
activó v299 y conservó la cola y una caché de otro uso. El caso anterior a la
corrección activaba la versión parcial y la importación offline fallaba. En el
ensayo también se observó que una caché antigua podía reaparecer durante el
relevo; no se promete limpieza inmediata. Tests unitarios simulan caída, cuota,
redirección y ausencia de recurso. No se comprobó APK/WebView físico, espacio
insuficiente real, múltiples pestañas en uso ni el flujo completo de sincronización.

La estrategia network-first del SW heredado puede mezclar recursos servidos por
un despliegue nuevo antes de la activación del SW nuevo. El test no prueba
integridad de contenido ni servidor que devuelve HTML 200 para un JS ausente;
se requiere control de versiones/integridad de assets y prueba de despliegue
real. Exigir 243 recursos puede bloquear actualizaciones si uno falta o cuota
es insuficiente; dejar la versión anterior es deliberado, pero debe monitorearse.
No certifica el ciclo completo offline ni autoriza producción.

## Revalidación antes de responder (experimental)

Después de reservar, la cola vuelve a comprobar baja/pausa, confianza y estado
warm-up sin contabilizar de nuevo; también vuelve a verificar la ventana de
respuesta, socket y lease antes de enviar. En el runtime configurado, la revisión
utiliza la misma barrera de fencing que las reservas. Una negativa o error falla
cerrado; la cuota de reserva ya consumida no se devuelve. Se probó STOP insertado
entre reserva y revalidación, pausa, baja de confianza, ventana y token obsoleto,
con PostgreSQL local y socket simulado. No se modificó el camino de recepción de
STOP que intenta cuarentena al perder lease. Las comprobaciones no son atómicas
con el envío: un STOP, revocación, relevo o caída pueden ocurrir después de la
última comprobación. No garantiza STOP, no revoca un efecto de red y no garantiza
entrega única; falta cola durable y revisión integral de otras vías/procesos.

El test de relevo del fencing ahora espera el evento de desconexión antes de
solicitar el nuevo lease: pg_terminate_backend puede devolver antes de liberar el
advisory lock. Antes de corregir la carrera, una ejecución no observó espera de
fila; posteriormente pasó tres veces por repositorio. Ensayos finales por repo:
46 archivos focales con PG local, 265/265 aprobadas; API completa sin DSN, 402
aprobadas y 124 omitidas. Sin Neon, WhatsApp ni dispositivo real.

### Corrección adicional de dependencias del shell (v300)

La precarga de v299 descrita arriba no cubría todo el grafo de imports: el
análisis con es-module-lexer encontró 53 archivos locales faltantes, algunos
imports directos de app.js. La versión local v300 agrega esos 53 (296 en total)
y los ensayos verifican que existen, no hay duplicados, que ambas páginas
index incluyen sus referencias locales explícitas y que los JS precargados
incluyen imports locales estáticos y dinámicos literales transitivos. No analiza
imports calculados, referencias CSS dinámicas, recursos CDN o rutas generadas.
La instalación comprueba además MIME de JS/CSS/HTML y rechaza por ejemplo HTML
200 servido en lugar de JS, pero no verifica hashes ni coherencia entre versiones.

En Chromium local se repitió fallo parcial, cola ficticia, reintento y arranque
offline del módulo real con v300; las cachés ajenas se preservaron. Otro ensayo
cargó index.html offline sin errores JS y con window.app inicializado, pero NO
completó el arranque: `/config.json` no estaba disponible offline y las 9
peticiones externas fueron bloqueadas. El ensayo no suministró el bridge nativo
de Android. No se debe guardar config.json indiscriminadamente: puede contener
credenciales y cambiar de destino con operaciones pendientes es riesgoso. Se
requiere diseñar configuración offline mínima sin secretos, validar origen y
contexto de cola, y probar interfaz/flujo reales antes de hablar de soporte
completo. También falta evaluar tamaño, cuota, publicación y MIME reales, además
de los riesgos de mezclas de versiones y pestañas en uso.

## Fencing de registro de entrada — WIP

En el runtime configurado experimental, `recordInbound` usa ahora el wrapper
de fencing de la misma generación que las reservas: la escritura de ventana,
deduplicación y estado de repetición queda en esa transacción. La prueba con
socket simulado y PostgreSQL local comprobó entrada válida y, tras adelantar
manualmente la generación, rechazo de una nueva entrada antes de mutar, invocar
el bot o enviar. Un fallo inyectado durante escritura revierte toda la entrada.
STOP y cuarentena siguen deliberadamente fuera de ese fencing, para no descartar
bajas solo por un token obsoleto cuando el lease todavía parece válido. No
garantiza recepción ni persistencia de STOP si el socket ya se invalidó o la
base no está disponible. Una transacción que ya obtuvo el lock puede completar
antes del relevo; el bot, otros writes y red aún no quedan todos protegidos.
No activar el runtime ni conectar WhatsApp; no garantiza entrega única.


## Libro experimental de un intento por evento de entrada

Se preparó `baileys_tenant_delivery_ledger.sql` y el adaptador
`baileysDeliveryLedger.js`. No se ejecutó la migración ni se inicia el runtime.
El runtime experimental acepta inyectar el libro solo si las transacciones de
fencing están habilitadas. Con el adaptador activado, antes de cada envío reserva
transaccionalmente por tenant y HMAC del teléfono normalizado y del ID de evento
entrante; una segunda reserva para esa clave se rechaza incluso después de
reiniciar. El libro no guarda teléfono, ID ni cuerpo en claro. Un resultado de
`sendMessage` se marca `transport_returned`; no significa que el destinatario
lo haya recibido ni leído. La cola revalida nuevamente STOP/pausa, confianza,
ventana, socket y lease tras reclamar. El comportamiento sin el libro sigue
siendo el anterior; no está habilitado por defecto.

Es una política conservadora de **máximo un intento de respuesta por evento**:
puede bloquear respuestas múltiples legítimas, y ante caída o denegación tras
reservar puede dejar una respuesta sin enviar. Jamás se reintenta automáticamente
una reserva existente; requiere diseño de resolución manual, atención al usuario,
retención y auditoría antes de usar. Una caída después del envío o fallo al marcar
produce resultado incierto. Cambiar la clave HMAC, normalización, ID recibido,
perder/restaurar la tabla, usar copias desfasadas, conexiones fuera del runtime
o versiones anteriores puede permitir duplicados. No se implementa limpieza;
su crecimiento, privacidad, respaldo y rotación necesitan un plan. El lease y
los locks solo cercan las transacciones de BD, no el transporte: STOP o relevo
pueden ocurrir después de la última comprobación. No garantiza recepción de STOP,
entrega, orden o exactamente una vez; no iniciar el runtime ni vincular WhatsApp.

Prueba local por repositorio: 25 pruebas aprobadas de libro, cola y fencing,
incluidas reclamaciones concurrentes, tenant/canonicalización, lease obsoleto,
recreación de cola, fallo incierto, STOP observado, y runtime con socket simulado.
No se probó WhatsApp real, Neon ni reinicio de un proceso remoto.


### STOP observado al cambiar el socket — WIP

El gestor ya no descarta en el microtask un evento que aceptó mientras el
socket estaba activo. Si al procesarlo cambió el socket o falló el lease, el
puente rechaza entradas ordinarias; para un STOP capturado activo intenta
persistir la baja sin depender del token anterior, intenta cuarentena durable y
detiene el tenant local. Un LID no resuelto o fallo al guardar también intenta
cuarentena y detiene el socket. La lógica es conservadora: una baja tardía puede detener un socket
nuevo del mismo tenant. `stop` es idempotente bajo llamadas concurrentes y
`start` mientras se detiene no adquiere un lease nuevo. Se necesita control
administrativo y UX antes de convertir esa decisión en comportamiento operativo.

Pruebas locales con socket simulado y PG muestran que STOP observado antes de
invalidación se guarda después de perder lease, que LID o fallo intentan
cuarentena, y que entradas ordinarias obsoletas no ejecutan el bot. No captura
eventos que WhatsApp no entregó o que llegaron ya con el socket inactivo; una
caída de proceso o de BD puede impedir tanto guardar STOP como pausa. No hace
atómica la revocación con una llamada de red ya en curso. No garantiza que una
baja nunca se pierda ni que nunca se responda después de STOP, y no autoriza
iniciar el runtime.

Validación ampliada por repositorio: suite API con PostgreSQL local descartable
594 aprobadas y 7 omitidas; 6 de las omitidas se ejecutaron aparte en otras
tres bases locales dedicadas y aprobaron (una prueba permanece omitida). Se
corrió Chromium local con dos pestañas tres veces por repo. Esto no sustituye
las pruebas y revisiones de producción indicadas arriba.


## Libro obligatorio en la composición configurada experimental

El factory `createBaileysTenantConfiguredRuntime` ahora crea e inyecta el
libro durable, siempre con fencing. Si falta la clave HMAC válida, no crea el
motor; si la tabla falta o la reserva falla, la cola no transmite. Esto sigue
siendo un factory no iniciado en server.js: NO protege el socket legacy ni
habilita el modo multitenant. La migración del libro no se ha aplicado en remoto.

La política es deliberadamente conservadora: un único intento por evento, no
exactly-once. Puede bloquear múltiples respuestas válidas y perder una respuesta
si la reserva se registró antes de una caída. No borrar reservas, rotar claves o
restaurar tablas desfasadas sin procedimiento: comprometería la deduplicación.
Faltan UX y reconciliación auditada de resultados inciertos, retención, respaldo,
pruebas reales del bot y de varias réplicas, mitigación del gateway SQL y una
transición de sesión legacy supervisada. No vincular un número ni activar flags.


### Respuestas múltiples ordinales (experimental)

En lugar de un único intento para todo el evento, el puente asigna hasta ocho
ordinales correlativos al pedir una respuesta válida al remitente; se serializan
y una falla, incluido resultado incierto, impide respuestas posteriores. El
libro reclama (tenant, remitente canónico, ID de evento, ordinal); el ordinal
cero conserva el digest anterior v1 y los posteriores usan otro dominio HMAC.
No se acepta el ordinal desde WhatsApp o HTTP. Se probó con eventos y sockets
simulados y PostgreSQL local, nunca con el bot completo ni WhatsApp real.

Esta mejora NO termina el problema: la secuencia y contenido no son una outbox
durable, el límite de ocho aún no se verificó contra todos los flujos, y un
proceso caído puede perder respuestas. `recordInbound` puede bloquear una nueva
ejecución del evento aunque el bot no haya concluido; un orden distinto en una
reproducción no equivale a la misma operación. Aún hay tareas del bot en segundo
plano y efectos de BD que no son atómicos con la salida, sin recuperación ni
auditoría operacional de intentos inciertos. Un fallo previo puede dejar una
conversación parcialmente respondida. Nunca reintentar en automático ni activar
esto hasta diseñar y probar recuperación y comportamiento completo del bot.
La conexión, STOP, gateway y aislamientos anteriores siguen pendientes.


### Diagnóstico agregado e identidad estricta en panel experimental

Se agregó `GET /delivery-summary` al router experimental de administración;
el montaje real continúa incondicionalmente bloqueado. En el montaje de prueba,
requiere Bearer firmado con usuario y tenant explícitos, coincidencia con cuenta
activa, administrador y cliente activo revalidados en la misma transacción. No
usa businessContextMiddleware, que podía sembrar el selector legacy global.
Rechaza parámetros, limita la consulta a dos segundos y cuenta solo filas del
tenant; no devuelve HMAC, teléfonos, contenidos, IDs ni permite reenviar o borrar.
Sin libro devuelve 503. Requiere usuarios/cliente válidos al momento de consultar
y podrían rechazarse sesiones antiguas sin tenant explícito. El mismo requisito
estricto se aplica a las otras acciones del router experimental.

Los conteos `claimed` y `claimed_older_5m` NO distinguen reserva previa al envío,
envío incierto, proceso vivo o fallo deliberado posterior a la reserva.
`transport_returned` no demuestra entrega. Los cinco minutos son un umbral de
diagnóstico, no prueba de caída. El registro contiene HMAC no reversible y no
permite identificar ni recuperar mensajes: aún faltan outbox y procedimiento
de revisión, respaldo, retención y manejo sin duplicación; nunca borrar o
reintentar automáticamente. El resumen puede fallar por timeout si el libro
crece; no se ha hecho medición ni índice adicional. El gateway owner, permisos
y clientes viejos pueden alterar el registro y saltar estos controles.

Pruebas JWT y HTTP reales contra dos tenants ficticios en PG descartable,
rechazo de JWT sin tenant, cambio de rol/tenant y consulta cruzada, ausencia de
tabla y router real cerrado. No hay Neon, tráfico WhatsApp ni despliegue remoto.


## Diario cifrado experimental para recuperación (sin conectar)

Se agregó `baileysResponseOutbox.js` y migración
`baileys_tenant_response_outbox.sql`, solo para ensayos locales. El servicio
recibe una transacción y fencing explícitos; no se integra al bot, a la cola, al
router, ni arranca en servidor. Guarda teléfono, texto, ID del evento y tiempo
en payload AES-256-GCM con AAD de entidad e identificador; deriva subclaves por
HKDF para cifrar y HMAC. El identificador se calcula por entidad, remitente
canónico, evento y ordinal; repetición del mismo contenido es idempotente y
contenido distinto se rechaza. No guarda esos campos sensibles en texto claro,
pero timestamps, estado y volumen son visibles y la aplicación/clave sí los lee.

`prepared` representa preparación en este componente, `attempt_started` es
un intento que ya no se permite iniciar otra vez, y `transport_returned` solo
indica retorno del transporte. La transición de inicio confirma antes de devolver
un token aleatorio de intento y el contenido; solo ese token y una generación
válida pueden marcar retorno. Un reinicio pierde el token en memoria y conserva
el estado incierto, sin reenvío automático. No hay método de borrado/reversión
o resolución administrativa ni workers. Un `prepared` **no autoriza enviar**:
hay que revalidar STOP, ventana, identidad, orden, consentimiento y socket;
hasta integrar atómicamente el camino completo tampoco demuestra ausencia de
un envío por versiones anteriores u otras vías. El contenido cifrado no es un
respaldo, ni protege de owner que borra/restaura o edita estado, o de un proceso
con la clave. Puede quedar con clave errónea/cifrado corrupto; falla cerrado.

Pendiente: decidir integración entre outbox, libro previo y deduplicación de
entrada sin doble escritura, protección de efectos del bot, recuperación y
paginación supervisadas, gestión y rotación de claves, retención, backups,
privacidad, monitorización, migración de sesión, roles y gateway, y pruebas del
bot entero con caída de proceso y transporte real controlado. No basta un
conjunto de tests simulados ni se garantiza exactamente una entrega. Nunca
ejecutar la migración en producción ni activar flags por este avance.


### Conexión de outbox al runtime inyectable (no al servidor)

La composición `createBaileysTenantRuntime` permite inyectar opcionalmente una
outbox cifrada en vez del libro anterior; exige fencing y rechaza combinar ambos
para no hacer dos registros contradictorios. El runtime configurado que se
preparó antes sigue usando el libro anterior y tampoco se inicia desde servidor.
El puente entrega timestamp del evento, y la cola prepara el texto cifrado,
verifica permisos, registra inicio de intento y vuelve a verificar STOP, ventana,
lease y socket antes de llamar al transporte. Si ya existe la respuesta, se
bloquea incluso si está `prepared`; no hay recuperación automática. Si el
transporte retorna, marca el registro; si falla después del inicio, queda
inconcluso. Tests con PG y socket simulado cubren retorno, negativa antes del
intento, STOP posterior, fallo de BD, error incierto, reinicio simulado y replay.

Limitaciones críticas: `prepared` se crea cuando el trabajo llega a la cabeza
de la cola, no en el momento de aceptar la entrada; una caída previa lo pierde.
La deduplicación de entrada, estados del bot, generación de texto y outbox no
comparten transacción: repetir el bot puede duplicar otros efectos o producir
otro contenido. El runtime no arranca recuperación de respuestas ni proporciona
procedimiento o interfaz de revisión. Un estado incierto no identifica entrega
y un rechazo después de `attempt_started` puede ser falso positivo de intento.
La reserva de cuota y outbox tampoco son atómicas; puede consumirse una cuota
sin enviar. STOP o cambio de lease después de la última verificación no son
atómicos con la red; no se garantiza exactamente una entrega. Persisten todos
los bloqueos de seguridad del gateway owner, legacy y gestión de claves/retención.
El resultado NO autoriza activar flags, migraciones ni vincular WhatsApp.


### Preparación temprana en la cola inyectable

La cola experimental empieza a guardar la respuesta cifrada en cuanto admite
el trabajo, sin esperar a que termine el envío anterior; solo los envíos
continúan serializados por entidad. Se comprueba el lease y socket antes de
preparar; un fallo o límite de capacidad falla cerrado y no envía. La operación
y la key se copian al entrar para evitar cambios mientras esperan. PostgreSQL
local ensayó dos respuestas: la segunda quedó `prepared` mientras la primera
estaba bloqueada y se preservó el orden al enviar con socket simulado.

Esto reduce, no elimina, la ventana de pérdida. La escritura es asíncrona y una
caída antes del commit la pierde; deduplicación de entrada y lógica del bot
siguen separadas. La segunda respuesta al MISMO evento puede no ser encolada
hasta concluir la primera, y la cola llena no la prepara. No hay recuperación
manual ni automática, ni atómico con cuota o efectos de negocio; no demuestra
entrega. Sigue sin integrarse al runtime configurado ni habilitarse en servidor.


### Pausa separada de legacy preparada para transición, no activada

`BAILEYS_LEGACY_SUSPENDED=true` bloquea los puntos existentes de inicio y envío
Baileys global, QR, reset y consola global; por defecto queda desactivado y no
cambia el proveedor o la sesión. Es independiente de BAILEYS_MULTITENANT_ENABLED
y SQL_GATEWAY_DISABLED, por lo que no desactiva el gateway SQL por sí solo.
La lógica normal permanece si ambas flags están apagadas. Tests con socket/DB
simulados verifican que si la pausa está presente ANTES del arranque no carga
credenciales ni inicia socket y bloquea consola, envío y reset. No se cambió
la configuración de Render y no debe activarse sin un plan supervisado.

NO es un corte transaccional: no cierra automáticamente sockets de procesos
existentes, no drena trabajo en vuelo, no detiene procesos viejos sin esta
versión ni revoca envíos ya iniciados. `creds.update` podría seguir actuando en
un socket anterior; no se garantiza registro STOP durante la pausa. El corte
requiere detener y comprobar todas las réplicas antiguas y el tráfico, respaldo
y monitoreo; pausar también interrumpe WhatsApp. No implica que multitenant esté
listo ni permite migrar sesión automáticamente. Un rollback que vuelva a iniciar
credenciales antiguas requiere revisión por obsolescencia del estado Signal.

### Diario cifrado entrante: ensayo local, no recuperación

La composición inyectable `createBaileysTenantRuntime` acepta opcionalmente un
`inboundJournal` y requiere fencing y outbox para usarlo. No se instala en el
runtime configurado ni en `server.js`; la migración es experimental y no se
aplicó remotamente. Para una entrada ordinaria admitida, convierte una copia
protobuf de `WebMessageInfo` a bytes, limita el tamaño a 1 MiB y la cifra con
AES-256-GCM; el identificador es HMAC por tenant/JID/ID, y el tenant e ID quedan
incluidos como datos autenticados. La deduplicación/guardia y la inserción se
confirman o revierten juntas en la misma transacción fenced; si falta la tabla,
falla la inserción o se encuentra un diario previo, el bot no se llama. Una
entrada denegada revierte también las escrituras parciales de la guardia. El
preflight parcial incorpora la tabla nueva, sin que ello certifique aislamiento.

Las pruebas locales en bases descartables y sockets simulados cubren duplicados
concurrentes, rollback después del INSERT, ausencia de tabla, aislamiento de
consultas, generación reemplazada, manipulación del tag de autenticación, clave errónea,
tamaño y muestras de texto/ubicación/metadatos de imagen. STOP conserva su vía
propia y no depende de la captura: NO es un diario integral de todos los eventos.
El protobuf puede descartar campos no reconocidos; se probaron solo algunos tipos
con la versión instalada. Las fotos/documentos remotos no se descargan ni se
conservan como archivos, y sus referencias pueden vencer. Tampoco se guardan
mensajes rechazados, LID sin resolver, grupos ni eventos no admitidos. El tamaño
se comprueba después de serializar, no protege contra un objeto fuente gigantesco.

La entrada se confirma ANTES de llamar al bot, no junto con él: caída o fallo
posterior puede dejar la entrada deduplicada sin respuesta o con efectos parciales.
Un ensayo con efecto de negocio ficticio y error posterior demuestra que el
registro no revierte ese efecto y que el duplicado no reinicia el bot. No hay
estado de finalización ni recuperación manual/automática, punto de reanudación,
correspondencia transaccional con outbox, ni atomicidad de efectos del bot. `list`
solo devuelve los primeros 50 sin paginación, `inspect` es una función interna
sin autorización HTTP ni auditoría operativa y no es una interfaz de recuperación.
No usar estos métodos para reejecutar, enviar ni borrar mensajes.

El fencing verifica la generación bajo lock, NO la existencia actual del lease:
una prueba local muestra que un token de lease liberado sigue aceptándose hasta
que otro dueño incrementa la generación. El runtime verifica lease y socket antes,
pero existe una ventana de carrera entre esa comprobación y la transacción; esto
no protege por sí solo contra pérdida de conexión antes de un nuevo dueño. Falta
resolver esa coordinación para un corte o recuperación seguros. También faltan
retención, rotación y custodia de claves, backups y análisis de capacidad; la
pérdida de clave vuelve ilegibles los registros y cambiarla afecta la identidad
HMAC. Un owner o gateway SQL amplio puede borrar o alterar datos; cifrado no es
backup ni protección frente a quien posee la clave. Mantener desactivado y no
escanear QR ni migrar o modificar producción por este ensayo.

### Ensayo: transacciones en la sesión propietaria del lease

`baileysOwnedTransactionLease.js` es un prototipo separado, NO utilizado por
el gestor, runtime, auth, migración ni servidor. Mantiene el advisory lock de
cada tenant y ejecuta sus transacciones SQL serializadas en ESA misma conexión
PostgreSQL, sin pool transaccional. Verifica generación y lock, y bloquea nuevas
operaciones al iniciarse la liberación. Un callback interno que sigue abierto
cuando se solicita release se revierte si todavía no comenzó COMMIT. Se probó
contra la guardia y diario reales usando una composición local de ensayo: ambos
se confirmaron o revirtieron juntos en esa sesión; NO es integración al runtime.

El ensayo terminó realmente el backend PG local durante una transacción con
INSERT, antes de COMMIT: PostgreSQL revirtió la escritura, se informó la pérdida
y el dueño siguiente obtuvo nueva generación. Se ensayaron simultaneidad,
liberación, pérdida del lock, errores SQL y sesiones independientes por tenant.
Esto aborda la brecha solo para las operaciones SQL que eventualmente se
trasladen correctamente a esa misma sesión. El código actual del runtime sigue
usando el fencing anterior y conserva la carrera descrita arriba.

Límites: si COMMIT ya se ejecutó, release no lo deshace; se demostró además que
una respuesta perdida después de COMMIT puede reportar error aunque sí confirmó.
No reintentar ni deducir rollback a partir de ese error sin reconciliación. No
protege llamadas de red, acciones del bot fuera de esta transacción, STOP, otras
rutas/conexiones, SQL libre con owner ni entrega de WhatsApp. La conexión directa
y su TLS, identidad y permisos requieren verificación real: filtrar el nombre
`-pooler` no garantiza que la ruta no tenga un proxy transaccional. Conexión por
tenant, esperas y bloqueos requieren estudio de capacidad, timeouts y shutdown;
release espera a que el callback termine y puede quedar bloqueado indefinidamente.
Los callbacks deben ser código interno confiable, sin SQL de usuario, sin cambiar
control transaccional o advisory locks, sin transacciones anidadas, y deben esperar
cada consulta. El prototipo no es una frontera frente a código o roles maliciosos.
Ningún cambio en producción, activación ni QR se autoriza con esta prueba.
