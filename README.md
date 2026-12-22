# confiaWA

Confía Services · bot de WhatsApp (Next.js 15 + Supabase).

- `app/api/webhook/route.ts` — webhook de la Cloud API: verificación (GET), firma, deduplicación, y reparto por línea: registro de la pro (números) o bot del cliente (POST).
- `app/api/dispatch/tick/route.ts` — un paso de despacho por minuto (lo llama pg_cron desde Supabase con `Authorization: Bearer $DISPATCH_SECRET`).
- `lib/clientes/` — bot del cliente (spec §2.1–2.12): `bot.ts` máquina de estados con botones y listas, `db.ts` acceso a Supabase detrás de una interfaz, `format.ts` fechas/horas/precios en español, `index.ts` cableado real.
- `lib/despacho/` — despacho (spec §4): `dispatcher.ts` ofertas una a una, temporizadores, alternativas, escalado y confirmación; `db.ts` las funciones SQL de 0022 detrás de una interfaz; `index.ts` cableado real.
- `lib/pros/` — lo que hace una pro registrada en su línea: responder sí/no a una oferta (`bot.ts` → despachador), declarar disponibilidad en texto libre (`availability.ts`), hablar con su clienta por el relay, mandar fotos del trabajo y `listo`, `voy tarde`, y calificar a la clienta al cerrar.
- `lib/recordatorios/` — recordatorios de cita y de rating (hito 7): `reminders.ts` qué se manda y por qué línea, `db.ts` `reminders_due` / `reminder_mark_sent` detrás de una interfaz, `index.ts` cableado real; corre dentro del tick del despacho.
- `lib/relay/` — relay y cierre (spec §2.10–2.12): `relay.ts` reenvío con nombre, bloqueo de teléfonos y llamadas, fotos del trabajo, `listo`, `voy tarde`; `db.ts` mensajes, fotos, `pro_mark_ready` / `pro_delay_job`; `index.ts` cableado real (descarga y re-subida de media entre líneas, fotos a Storage).
- `lib/catalogo/` — páginas públicas (spec §3): `db.ts` lectura de solo campos públicos detrás de una interfaz, `ui.tsx` el markup de `/pros` y `/pro/{slug}` (React puro, probado con `react-dom/server`), `links.ts` el enlace `wa.me` con el texto que el bot reconoce.
- `app/pros/page.tsx` y `app/pro/[slug]/page.tsx` — catálogo y perfil, server components sobre `lib/catalogo`. `app/globals.css` estilos móvil primero; el color de acento es el de la categoría (la C modular).
- `lib/whatsapp.ts` — envío de texto, botones, listas, media y ubicación por línea (`pros` / `clientes`), descarga y subida de media, normalización de mensajes entrantes y verificación de firma.
- `lib/supabase.ts` — sesiones (`bot_sessions`), menús desde `categories` / `zones`, eventos crudos (`channel_events`), alta de pros.
- `lib/env.ts` — variables de entorno con nombres canónicos y fallbacks.
- `tests/` — pruebas del cliente, del despacho, del relay y cierre, y del bot de la pro con base de datos y WhatsApp falsos (`npm test`).
- `supabase/` — migraciones, seed y prueba local del esquema. Ver `claude/confia-db-README.md`.
- `claude/` — CLAUDE.md es la fuente de verdad del producto; `confia-cliente-spec-v1.md` es la especificación del área del cliente.

## Variables de entorno

Las de `.env.example`. Los nombres antiguos del primer despliegue siguen funcionando con aviso en el log; conviene renombrarlos en Vercel:

| Antiguo | Nuevo |
|---|---|
| `SUPABASE_SERVICE_KEY` | `SUPABASE_SERVICE_ROLE_KEY` |
| `WHATSAPP_PHONE_ID` | `WHATSAPP_PHONE_ID_PROS` |
| `WEBHOOK_VERIFY_TOKEN` | `WHATSAPP_VERIFY_TOKEN` |

**Un solo número (modo de arranque, 0026).** Si `WHATSAPP_PHONE_ID_CLIENTES` no está o es igual a `WHATSAPP_PHONE_ID_PROS`, las dos audiencias comparten el número y el webhook enruta por quién escribe (`lib/roles.ts`): un número nuevo recibe la pregunta «¿Qué eres?» con los botones **Soy profesional** / **Quiero un servicio** (también vale 1 / 2 o la palabra); la respuesta se guarda en `wa_roles` y desde ahí cada mensaje va al bot de la pro o al de la clienta. Un número ya registrado en un solo lado se enruta solo. Quien es las dos cosas cambia de chat con *modo cliente* / *modo profesional* (la pro lo ve en *ayuda*); los botones de una oferta van siempre al lado pro. Con dos números distintos vuelve el enrutamiento por número y `wa_roles` se ignora. `WHATSAPP_NUMBER_CLIENTES` es entonces el único número.

`WHATSAPP_APP_SECRET` es nuevo: sin él, el webhook acepta cualquier POST y lo avisa en el log. Se saca de Meta for Developers → App → Configuración básica → App secret.

Opcionales: `CATALOG_BASE_URL` (la URL pública de este mismo despliegue; sin ella el bot nunca ofrece "Ver profesionales"), `WHATSAPP_NUMBER_CLIENTES` (dígitos del número Clientes para los botones «Pedir con…» del catálogo; sin él las páginas salen sin botón) y `TEAM_ALERT_PHONE` (número que recibe por la línea de pros los avisos internos: pedido nuevo, cita confirmada, sin profesional, ayuda, cancelación tardía).

Despacho: `DISPATCH_SECRET` (obligatorio para que el tick funcione; cualquier cadena larga aleatoria, la misma que se guarda en Vault), `WHATSAPP_TEMPLATE_OFERTA_PRO` (nombre de la plantilla aprobada; sin ella la oferta va con botones y solo llega a pros que escribieron en las últimas 24 h), `WHATSAPP_TEMPLATE_RECORDATORIO_CITA` y `WHATSAPP_TEMPLATE_RECORDATORIO_RATING` (recordatorios, hito 7; sin ellas van como mensaje normal) y `WHATSAPP_TEMPLATE_LANG` (`es` por defecto). Ver `claude/confia-plantillas-meta.md`.

## Bot del cliente (hito 3)

Línea `clientes`. Registro (nombre + consentimiento), pedido (servicio → sector → dirección → camino → día y hora → notas → resumen) y escritura de `requests`; al pedir arranca el despacho (abajo). Entradas reconocidas en el primer mensaje: `Quiero pedir {servicio} con {slug}` (deep link del catálogo: fija la pro y el servicio, `source_ref = pro:{slug}`) y `ref:{etiqueta}` (origen: `ref:ig`, `ref:qr-torre-alba`). `cancelar` abandona el pedido en curso o, con pedido abierto, pide confirmación y lo cancela.

## Despacho (hito 4)

Al pedir, el despachador (`lib/despacho`) ofrece la solicitud a una pro a la vez (`dispatch_next_offer`: preferida primero, luego por rating y respuesta, solo pros verificadas con bloque de disponibilidad libre y sin otra oferta pendiente). La pro responde **sí** o **no** en su línea; cualquier otra cosa se rebota. Con **sí** se crea el `job`, la pro recibe la dirección y la clienta la confirmación con foto de la pro; la sesión de la clienta pasa a `cita` (`cancelar`, `ayuda`, `pedir`). Con **no** o sin respuesta en `offer_ttl_min` (5 min) se pasa a la siguiente. Temporizadores (`settings`): a los 10 min "seguimos buscando"; a los 20 min, o antes si se acaban las candidatas, lista de otras horas (la clienta elige una, mantiene la suya o cancela); a los 30 min, o antes si tampoco hay otras horas, `sin_oferta` y aviso al equipo. Si la pro **preferida** dice no, se le pregunta a la clienta antes de seguir con otra.

Los temporizadores necesitan un tick por minuto: `POST /api/dispatch/tick` con `Authorization: Bearer $DISPATCH_SECRET`. La migración 0022 programa en pg_cron `cron_dispatch_tick()`, que llama a esa URL con pg_net leyendo dos secretos de Vault; sin ellos no hace nada. Para activarlo en `confia-prod`:

```sql
select vault.create_secret('https://<dominio-vercel>/api/dispatch/tick', 'dispatch_tick_url');
select vault.create_secret('<el mismo valor que DISPATCH_SECRET en Vercel>', 'dispatch_secret');
```

Disponibilidad de la pro, en su línea y en texto libre: `disponible mañana 9 a 1`, `disponible lunes de 2 a 6 y de 7 a 8`, `no disponible mañana`, `disponibilidad`. Sin bloques declarados no recibe ofertas.

## Relay y cierre (hito 5)

Con la cita confirmada, lo que la clienta escribe en su línea llega a la pro en la suya con su nombre delante (`Laura: …`) y al revés (`Ana: …`); ninguna ve el número de la otra. Viajan texto, audios, videos, documentos, stickers y ubicación: la media se descarga de una línea y se sube a la otra (los ids de media son por número). Un mensaje con teléfono dominicano, una tira de 10+ dígitos o un pedido de llamada (`llámame`, `tu número`, `whatsapp`) se bloquea en ambos sentidos con un aviso al que lo escribió y queda registrado con `blocked_reason`. Todo mensaje queda en `messages` (se borra el contenido a los `message_retention_days`). El primer mensaje reenviado pasa el job de `aceptado` a `activo`.

Comandos en la cita — clienta: `cita` (datos), `cancelar`, `ayuda`, `pedir`. Pro: `cita`, `ayuda`, `en camino`, `llegué` (hito 7), `voy tarde, 3:30` (mueve la hora y se lo dice a la clienta; si solapa otra cita se le avisa), fotos del trabajo (se guardan en el bucket privado `job-photos/<job>/<msg>.jpg`, no se reenvían en vivo) y `listo`.

`listo` exige al menos una foto (`pro_mark_ready`). Entonces la clienta recibe las fotos (URLs firmadas de 1 h) y la lista 1–5; la pro recibe la lista 1–5 sobre la clienta y después los botones Pagó / Tardó / No pagó (`ratings` dirección `pro_a_cliente`, `payment_records`; uso interno). La calificación de la clienta cierra el job (`cerrado`, garantía de `guarantee_days`); con 1 o 2 estrellas se avisa al equipo al momento. Luego comentario opcional (u Omitir). Si no califica en `client_close_hours` el cron cierra igual y la calificación se acepta después. Con el job cerrado y dentro de la garantía: `cuenta` da los datos de `pro_payout_accounts` de la pro y anota el monto que diga la clienta en `tips`; `problema` pide el motivo, abre la disputa (`open_dispute`, job `en_disputa`) y avisa al equipo. Pasada la garantía ninguna de las dos encuentra cita y el bot lo dice.

## Clienta conocida, en camino y recordatorios (hito 7)

**Segunda vez.** Si la clienta ya cerró una cita y escribe sin nada prellenado, el saludo trae dos botones: *Lo mismo de antes* y *Otro servicio*. "Lo mismo" rellena servicio, sector, dirección y la pro de la última vez (solo si la calificó con 4 o 5 y sigue verificada; `client_last_order`) y salta a día y hora, con las horas filtradas a esa pro. El pedido queda con `source_ref = repeat`. "Mis citas" no hace falta en v0: con una cita abierta el bot ya entra en ella (`cita`), y solo hay una cita a la vez por clienta.

**En camino / llegué.** En la cita, la pro escribe `en camino` (o `voy en camino`, `saliendo`) y `llegué` (o `estoy aquí`, `estoy abajo`): la clienta recibe "Ana va en camino a tu cita de las 3:00 pm." / "Ana llegó." y `jobs.on_way_at` / `arrived_at` quedan marcados (`pro_job_progress`; puntualidad, uso interno). `cita` del lado de la clienta muestra el estado. No hay mapa ni ubicación en vivo: la pro no tiene app y seguir su ruta sería supervisar el trabajo (CLAUDE.md §7).

**Recordatorios.** Van en el mismo tick que el despacho (`/api/dispatch/tick`, cada minuto; `reminders_due` / `reminder_mark_sent`):
- Cita: `cita_reminder_hours` (2) antes de la hora, a las dos líneas ("Recordatorio: hoy 10:00 am tienes Manicure con Ana." / a la pro con la clienta y la dirección). Si cae antes de las 7:30 am, se manda la víspera a las 7:30 pm. Una cita reservada después de esa hora no recibe recordatorio.
- Rating: `rating_reminder_hours` (12) después de `listo` si la clienta no calificó, con la lista 1–5; nunca pasadas las `client_close_hours`.

Las dos salen casi siempre fuera de la ventana de 24 h, así que usan plantilla cuando está configurada: `WHATSAPP_TEMPLATE_RECORDATORIO_CITA` (misma plantilla en las dos líneas, variables con quién · cuándo · servicio) y `WHATSAPP_TEMPLATE_RECORDATORIO_RATING` (nombre de la pro). Sin plantilla van como mensaje normal, que Meta solo entrega dentro de la ventana. Ver `claude/confia-plantillas-meta.md`.

## Catálogo y perfil (hito 6)

`/pros?servicio={slug}&zona={slug}&dia={YYYY-MM-DD}` muestra las profesionales verificadas de un servicio en un sector, ordenadas por la regla del catálogo (`catalog_pros`: disponibles ese día primero, nuevas intercaladas una de cada tres, rating, tiempo de respuesta). Cada tarjeta: nombre público, sello Verificada (+ Certificada INFOTEP), ★ rating y trabajos, tres fotos de trabajos, "Disponible hoy 3:00 pm · mañana 10:00 am" (`catalog_next_starts`) y el botón **Pedir con {Ana}**, que abre WhatsApp con `Quiero pedir {servicio} con {slug}`: el bot lo reconoce, fija la pro preferida y sigue con la rejilla de horas filtrada a ella. Sin parámetros válidos la página ofrece elegir servicio y sector; sin pros dice "Pronto". Días con un selector de 7 días.

`/pro/{slug}` es el perfil que la pro comparte en Instagram: galería, servicios con precio de tabla y un botón por servicio, disponibilidad de la semana, reseñas aprobadas. Sin foto de rostro, sin teléfono, sin nombre legal (`catalog_profile`). Los pedidos que llegan por ese enlace quedan con `source_ref = pro:{slug}`.

Reseñas: el comentario de una clienta solo se publica cuando el equipo lo aprueba (`ratings.comment_status = 'aprobada'`, migración 0024). Hasta entonces el perfil dice "Todavía sin reseñas publicadas".

## Desarrollo

```bash
npm install
npm run dev
npm run typecheck
npm test
```
