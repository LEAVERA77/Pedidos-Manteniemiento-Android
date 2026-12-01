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
