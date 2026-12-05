# Auditoría preliminar: bot real y composición Baileys

Estado: **no habilitar QR ni cuenta real**. Revisión estática parcial; no es auditoría exhaustiva ni prueba de aislamiento. La prueba Neon con dos entidades utilizó bot y sockets simulados y una base sintética.

## Inventario de riesgos concretos

| Componente | Hallazgo | Acción previa a cuenta real |
|---|---|---|
| `api/server.js` | Llama `initBaileysIfConfigured()` heredado. No conecta el motor multi-tenant. | Mantener apagado; componer un servicio distinto, con arranque y apagado explícitos. |
| `services/baileysTenantConfiguredRuntime.js` | Usa el bot real y adaptadores con valores globales; no está montado en server.js y no garantiza separación de pools. | No habilitar. Sustituir por composición explícita y pruebas de fallo/reconexión. |
| `services/whatsappBotMeta.js` | Importa `query` de `db/neon.js`; consultas directas aprox. líneas 922 y 2361. `resolveWhatsappBotTargetForTenant()` se invoca antes de `runBaileysTenantContext`. | Inyectar adaptadores de lectura/escritura ligados al tenant; revisar autorización y destinatario, sin fallback global. |
| Mismo bot: envíos | `reply()` enruta por contexto cuando está activo; listas/botones Meta se envían directamente según `WHATSAPP_PROVIDER`. Esta condición no es una barrera probada de seguridad de todas las rutas. | Separar puertos de transporte; bloquear y probar llamadas Meta, salidas globales y destinatarios diferentes al entrante bajo contexto Baileys. |
| `pedidoWhatsappBot.js`, `whatsappBotMisReclamos.js`, `whatsappReclamanteLookup.js` | Múltiples consultas al pool global; el bot invoca creación de pedidos y búsqueda. Hay módulos transitivos adicionales. | Construir grafo completo e inyectar repositorios/tenant; ensayar aislamiento con dos entidades y base real. |
| Fotos, geocodificación y notificaciones | El flujo invoca helpers de media/red, geocodificación y notificación a administradores; `whatsappPedidoFotoHelpers.js` contiene un `fetch`. Su alcance y efectos para Baileys requieren auditoría. | Deshabilitar estos flujos de manera explícita o aislarlos y probar sus salidas; impedir efectos externos no autorizados. |
| `baileysTenantContext.js` | AsyncLocalStorage transporta tenant y callback de respuesta, pero no cubre por sí solo todas las operaciones de BD o salidas. | No tratarlo como frontera de seguridad. Probar contexto perdido y tareas asíncronas diferidas. |
| Gateway SQL | El ensayo comprobó ACL parcial y una denegación en tabla auth; el gateway HTTP real no fue conectado ni probado. | Separar pool/rol en rutas reales y verificar acceso efectivo, superficies y cambios de permisos. |

## Avance de composición

`staging/baileysIsolatedService.js` es un prototipo no montado que recibe pools, runtime y adaptadores por inyección. Espera a que terminen arranques en curso, intenta detener los tenants y cierra pools; rechaza inicialización sin comprobación de denegación de gateway. Las pruebas usan mocks. El módulo NO puede verificar que los adaptadores sean simulados o que una BD sea la correcta, no valida toda la seguridad del gateway y no se considera seguro para red o producción.

## Próximas verificaciones

1. Contrato de bot por tenant explícito: operaciones de lectura/escritura y transporte autorizados, sin pool global, y límites de destinatario.
2. Pruebas de fallos y de aislamiento real de datos, rutas HTTP y salidas indirectas; negar acceso indebido y no enviar campañas.
3. Validar credenciales, lease, cierre, QR sensible y autenticación de administración en entorno de prueba nuevo, con mínimo privilegio.
4. Recién tras revisar esos pasos y con aprobación explícita, considerar una cuenta de prueba; no habilitar `main` ni el runtime real anticipadamente.

## Extracción incremental del flujo real de estado

El flujo existente de respuesta automática de estado se extrajo a
`services/whatsappBotEstadoAutomatico.js`, con `query` y `reply` inyectados.
El bot heredado lo invoca con sus adaptadores existentes: por tanto **esa ruta
sigue usando el pool global en la composición actual**, no está aislada aún.
Las pruebas de dos tenants usan consultas/respuestas simuladas y no prueban ACL,
la identidad del remitente, ni el resto del bot o las salidas de red. Se conserva
el comportamiento previo de búsqueda por sufijo del teléfono; necesita revisión
específica de privacidad/colisiones antes de exponer estados en WhatsApp. También
se conserva el tratamiento anterior de errores de respuesta; debe revisarse.
Suite API local: 536 aprobadas y 242 omitidas. Sin despliegue ni QR.

## Prototipo limitado de estado por coincidencia exacta

`staging/baileysEstadoAislado.js` implementa una alternativa experimental no
montada, con query inyectada, tenant explícito y coincidencia de todos los dígitos
en vez de sufijo; errores de consulta y respuesta fallan cerrados. No usa el flujo
heredado y no cambia su comportamiento. La igualdad exacta puede causar falsos
negativos si los números se almacenan en formatos nacionales distintos; no
resuelve verificar que el emisor controle el número ni autoriza revelar reclamos.

Las pruebas enfocadas 13/13 usan consultas y envíos simulados, incluyendo una
colisión de sufijo y dos entidades. No ejecutan esta consulta en PostgreSQL real
ni prueban RLS, gateway, WhatsApp, bot completo o transportes externos. No usar
para QR ni producción hasta revisar la identificación del usuario, aislamiento de
la base y el resto de flujos y salidas.

## Bloqueo parcial de salidas Meta bajo contexto Baileys

Se añadieron guardias en las tres funciones directas de envío de texto, lista y
botones de `metaWhatsapp.js`: mientras exista contexto tenant Baileys devuelven
error antes de invocar red. Se probaron en concurrencia y fuera de contexto con
fetch simulado. No bloquean otros proveedores, llamadas directas a fetch,
notificaciones, media, ni ejecución fuera de AsyncLocalStorage; no equivalen a
un firewall, autorización del destinatario ni aislamiento total del bot.
La suite local de API pasó 543 pruebas y omitió 242. No hay despliegue, prueba
con el bot completo en Neon o vinculación real.

## Caducidad del callback de respuesta

El puente de entrada invalida el callback para nuevas respuestas cuando finaliza
el manejador del bot, tanto por éxito como por excepción. Las respuestas ya
encoladas no se cancelan y deben superar las comprobaciones de guard/lease;
no es garantía de cancelación de trabajo iniciado previamente ni de impedir
otros transportes. Se probó localmente con mocks. La suite local pasó 544 pruebas
y omitió 242; el bot completo sigue sin aislar, sin desplegar y sin QR.

## Repositorio scoped de consulta (prototipo)

Se añadió `staging/baileysScopedPedidos.js`, un lector de solo estado donde el
identificador del tenant se fija al construir el adaptador, sin exponer consultas
SQL arbitrarias al consumidor. Igualdad de teléfono completo, límite de tres y
solo cuatro columnas de salida. Las pruebas son unitarias con consulta simulada;
no aseguran la identidad del remitente, filtrado efectivo de un rol real, RLS,
ni aislamiento si otro código accede al pool global. No está conectado al bot.

## Bloqueos temporales de efectos no aislados

En contexto tenant Baileys, la creación de pedidos heredada, la carga de foto y
la notificación a administradores ahora rechazan antes de su BD/transporte. No
son implementaciones aisladas de estas funciones: son bloqueos temporales que
impiden usarlas hasta sustituirlas y probarlas. La prueba de media fue actualizada
para reflejar el bloqueo, por lo que estas funciones no están disponibles en el
bot tenant. Los flujos previos a esas llamadas y otros efectos transitivos siguen
sin auditar: la protección no constituye un sandbox completo ni avala QR.
La suite local pasó 551 pruebas con 242 omitidas; no hubo Neon ni WhatsApp real.

El contexto tenant ahora cubre también la resolución de destino del bot; una
prueba con dos entradas concurrentes comprueba que cada resolución observa su
propio contexto. Esto habilita las guardias basadas en contexto durante esa fase,
pero la resolución aún usa BD global y no se ha aislado. Suite 552 aprobadas,
242 omitidas, con mocks donde corresponde. Sin despliegue ni conexión real.

## Resolver inyectado: avance parcial

El manejador Baileys exige `resolveTarget` explícito, sin fallback al resolver de
BD global. La composición `baileysTenantConfiguredRuntime.js` aún no suministra
ese adaptador: falla cerrada, no es funcional ni debe habilitarse. El resolver
experimental `baileysTargetScoped.js` exige query y contexto de negocio inyectados;
su módulo base todavía importa neon.js al cargar, por lo que no cumple aún la
separación del pool a nivel de importación. Sus tests mockean neon.js y no prueban
un adaptador real de negocio, BD o ACL. El resto de flujos del bot sigue con
acceso global y las funciones de escritura/fotos/notificaciones están bloqueadas.
Suite local 555 aprobadas, 242 omitidas. Nada publicado ni conectado a WhatsApp.

El resolver experimental fue separado del módulo que importaba el pool global;
se verificó su importación en proceso nuevo sin `DB_CONNECTION` ni `DATABASE_URL`
y sin mock. Los adaptadores de query y negocio siguen siendo responsabilidad del
llamador; las pruebas los simulan. El bot completo y su composición siguen sin
adaptadores aislados, con efectos bloqueados. Suite: 556 aprobadas, 242 omitidas.

## Adaptador de negocio experimental

`staging/baileysBusinessScoped.js` recibe una query inyectada y comprueba columnas,
entidad activa y negocio válido; rechaza esquema antiguo o datos ambiguos en vez
de utilizar el fallback de electricidad. El resolver de destino puede componerse
con este adaptador. Las pruebas usan una DB simulada, no evalúan Neon ni permisos;
no se integró en el bot real. Cambia deliberadamente el comportamiento frente al
fallback heredado: no asumir equivalencia funcional. Suite 559 aprobadas y 242
omitidas; QR y flujos de escritura/fotos/avisos siguen deshabilitados.

## Composición de resolver con manejador real, prueba parcial

`staging/baileysScopedBotAdapter.js` ensambla adaptadores explícitos de target y
negocio para el manejador real, sin montarlo en un servicio. Una prueba ejecutó
el manejador real para dos entradas de ubicación con DB y envíos simulados y
otros módulos mockeados; no demuestra que las rutas restantes eviten el pool global
ni prueba permisos, PostgreSQL o WhatsApp. La composición configurada aún no lo
utiliza. Suite 560 aprobadas y 242 omitidas. QR continúa deshabilitado.

## Destino y negocio con PostgreSQL local

Los adaptadores de resolución de destino y negocio se probaron sobre PostgreSQL
17 local con dos entidades, rol de lectura y consultas reales: rechazaron entidad
inactiva y negocio inválido; se confirmó que el rol no puede actualizar clientes.
No se usó mock del adaptador ni del pool global. El control local creó rol de
administración temporal con trust solo en localhost; fue eliminado y el servidor
se detuvo. No demuestra aislamiento entre tenants con RLS (el rol SELECT puede
leer ambas entidades), ni conexión Neon, bot completo, fotos o escrituras.
