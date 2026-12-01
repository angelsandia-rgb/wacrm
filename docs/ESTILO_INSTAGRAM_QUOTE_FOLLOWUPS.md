# Estilo y Confort: seguimiento de cotizaciones en Instagram

Implementación del 29 de noviembre de 2026. Preparada en rama; no activada, sin migraciones aplicadas en producción ni mensajes de prueba a clientes.

## Inspección previa

- El barrido existente `ai/followups-sweep.ts` filtra WhatsApp y mide desde el mensaje del cliente; no sirve como disparador de una cotización de Instagram.
- Automatizaciones y flows ya despachan según canal, pero no cuentan con una tarea durable vinculada al envío de la cotización. Se aprovecha el cron autenticado `/api/ai/followups/cron`, sin activar el seguimiento genérico de WhatsApp.
- La IA crea cotizaciones mediante `autoCreateQuoteFromChat` y llama a `sendQuoteByAccountPreference`. Los envíos PDF y texto comparten ahora el nuevo punto de programación después de la entrega confirmada por el proveedor y su persistencia local.
- Lectura de producción, sin escrituras: cuenta `02377d99-6819-484a-8add-def5a718b2c5`, nombre Estilo y Confort, proveedor Instagram **Zernio**. IA activa, respuesta automática activa, seguimiento genérico desactivado y sin pasos configurados. El prompt identifica a Julissa y exige **usted**, cordialidad y un emoji por párrafo.
- Pipeline: Cliente reciente → Cotización → Convencimiento → Venta cerrada; la última etapa tiene `is_won=true`. Al corte no había filas en `quotes` para esta cuenta. Mover una tarjeta a Cotización o escribir un precio en texto libre no prueba que se entregó una cotización. No se programa retroactivamente desde esas señales.

## Ventanas y evidencia

Documentación oficial consultada el 29/11/2026:

- [Changelog de Instagram Messaging, actualización del 28/09/2026](https://developers.facebook.com/documentation/business-messaging/instagram-messaging/changelog): ventana general de 24 horas; ciertas conversaciones iniciadas por Click-to-Direct pueden tener hasta 7 días desde el primer mensaje posterior al clic. «Hasta» no permite asumir que todas las cuentas o conversaciones tienen siete días.
- [Instagram Platform Overview](https://developers.facebook.com/documentation/instagram-platform/overview).
- [Webhooks de Instagram](https://developers.facebook.com/documentation/business-messaging/instagram-messaging/webhooks): el evento de mensaje contiene `timestamp`; la referencia CTD incluye `source=ADS`, `type=OPEN_THREAD` y `ad_id`.
- [Mensajería de Meta](https://developers.facebook.com/docs/messenger-platform/send-messages/): HUMAN_AGENT corresponde a atención manual. El seguimiento no usa esa etiqueta ni plantillas de WhatsApp.

Antes del cambio, `contacts.referral` guardaba atribución de primer contacto, pero no un ancla temporal autorizante por conversación. Los mensajes usaban la hora de inserción local. El nuevo webhook directo guarda en `messages.instagram_window_evidence` la hora original de Meta y la referencia CTD que viene en el **propio mensaje entrante**. Una referencia aislada, un eco, un enlace, el contacto histórico o la hora de recepción no habilitan la excepción. Usuarios de navegador no pueden modificar esa evidencia.

Zernio: `extractZernioReferral` busca campos posibles en distintos niveles del payload; el código advierte que esa referencia de Instagram no tiene un contrato público acreditado. El adaptador actual no entrega evidencia verificable de inicio/fin de ventana extendida. Por eso este cambio **no considera la atribución de Zernio como permiso para enviar**. En la conexión actual de Estilo y Confort, los seguimientos de 48 horas se bloquearán con registro hasta resolver este requisito.

Para habilitar envíos reales hace falta acreditar con Meta/Zernio la duración aplicable a esta cuenta y recibir un identificador y timestamp del primer mensaje CTD o un vencimiento autorizado por conversación. Después se podrá agregar y probar un adaptador de esa evidencia para Zernio, o evaluar la integración directa con Meta y sus permisos/webhooks. No es obligatorio cambiar de proveedor; sí es obligatorio disponer de evidencia fiable. No se cambió la conexión ni se solicitaron permisos.

## Comportamiento implementado

1. Después de enviar una cotización formal por Instagram, guarda el mensaje de origen, la descripción de los productos y `due_at = quoted_at + 48 horas`. El cron la procesa en el primer tick posterior al vencimiento; no promete precisión de segundos.
2. Clave única por cuenta/cotización, reclamación atómica `scheduled → sending` antes de enviar, y auditoría de cada transición mediante trigger. Cotizaciones nuevas cancelan tareas anteriores pendientes en el mismo chat; también se revisa si hay una cotización posterior antes de enviar.
3. Al vencer, y otra vez justo antes de llamar al proveedor, consulta respuestas del cliente, mensajes humanos posteriores, asignación, handoff, pausa de IA, cierre de conversación, estado de cotización, negocios del contacto y solicitudes Shopify de la conversación. Un negocio previo cerrado del contacto también bloquea de forma conservadora; revisar manualmente compras repetidas antes de ampliar esa asociación.
4. Si no puede verificar datos o ventana, no envía. Guarda motivo y estado `blocked` o `cancelled`, además de una nota interna visible en el chat. Las cancelaciones por respuesta/intervención/cierre se evalúan al procesar la tarea, no mediante un trigger inmediato en cada evento.
5. Solo permite la excepción CTD con evidencia y una duración confirmada configurada por operaciones, mayor de 24 y de hasta 168 horas. Para referencias repetidas del mismo anuncio usa la primera hora guardada; no renueva la ventana. Un historial de evidencia demasiado grande se bloquea para revisión.
6. El mensaje usa la descripción guardada al cotizar, sin generar precios, fechas, disponibilidad ni promociones. Se registra como `bot`, no pausa flows por falsa intervención humana y jamás usa HUMAN_AGENT.
7. Un timeout o fallo después de iniciar el envío queda `uncertain`, sin reintento automático. Si un worker se interrumpe, a los 15 minutos el siguiente barrido marca su tarea como incierta. El proveedor no ofrece aquí una clave de idempotencia que permita garantizar exactamente una entrega tras un timeout; se prioriza evitar duplicados. Antes de reintentar manualmente hay que comprobar el historial del proveedor.

Ejemplo con producto ilustrativo:

> ¡Hola! Le saluda Julissa, su asesora de Estilo y Confort. Quería saber qué le pareció la cotización de Cama Montessori Tree. 😊
>
> ¡Con gusto le ayudo a resolver sus dudas y dar el siguiente paso con su compra! ¿Qué necesita para decidirse? ✨

## Despliegue y habilitación posteriores, pendientes de autorización

- Aplicar `190_instagram_quote_followups.sql` **antes de activar el seguimiento**. El código puede desplegarse apagado sin la migración: si falta la columna de evidencia, el webhook reintenta únicamente la persistencia del mensaje sin esa columna y deja una advertencia. No convierte la hora de recepción en permiso de envío.
- Mantener `ESTILO_INSTAGRAM_FOLLOWUP_ACCOUNT_ID` vacío para que programación y barrido permanezcan apagados. No se configuró esta variable en ningún entorno.
- Tras autorización y resolución de la evidencia, limitar esa variable al UUID de Estilo y Confort indicado arriba. No activar `ai_configs.followups_enabled` para este propósito.
- `ESTILO_INSTAGRAM_VERIFIED_AD_WINDOW_HOURS=0` por defecto. Solo configurar el número de horas expresamente acreditado para la cuenta; nunca usar 168 por el mero hecho de tener un `ad_id`. La variable no crea evidencia donde falta.
- El cron existente conserva su autenticación `FOLLOWUPS_CRON_SECRET`/`AUTOMATION_CRON_SECRET`. Verificar que continúa ejecutándose en el despliegue autorizado.
- No hay backfill de conversaciones, presupuestos informales ni referencias históricas. Verificar primero el recorrido de una cotización formal en un entorno de pruebas sin clientes.
- Auditoría consultable en `instagram_quote_followups` y `instagram_quote_followup_events`, con lectura aislada por cuenta. Las notas internas explican los bloqueos en la conversación.

Las comprobaciones locales incluyen política de ventanas, webhooks, envío PDF/texto, mensajes bot sin HUMAN_AGENT, barridos concurrentes, respuesta durante preparación, estados de venta, y ejecución real de la migración en PGlite para unicidad, reclamación, auditoría y RLS. La validación no equivale a una prueba de envío en Meta/Zernio ni a autorización para producción.

Validación: suite completa de 3296 pruebas en 272 archivos aprobada; después de añadir las guardas explícitas de registros ausentes, 83 pruebas específicas aprobadas. Typecheck y build aprobados en un worktree limpio; ESLint de los archivos modificados aprobado. `package-lock.json` sin cambios. La carpeta habitual contiene más de 3000 archivos TypeScript temporales incluidos por el glob del compilador; la validación final usa únicamente el commit y sus dependencias bloqueadas. El build usó `NODE_OPTIONS=--max-old-space-size=4096` y pasó al repetirlo después del aviso inicial de seguridad de Next.js.

Incidencias de herramientas: Graphify no pudo ejecutar `query` ni `update` (`uv trampoline failed to canonicalize script path`). Next.js emitió su alerta de seguridad sobre la versión existente 16.4.2; `npm audit` confirmó avisos moderados y propone 16.4.6. La actualización de dependencias queda fuera de este cambio. No se alteró el lockfile ni se ejecutó `npm audit fix`.
