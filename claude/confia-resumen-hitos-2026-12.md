# Confía · resumen de construcción (22 dic 2026)

Estado del plan de siete hitos de `confia-cliente-spec-v1.md` §7 al cerrar el hito 4. Para compartir con Victor y Franco.

## 1. Qué se ha hecho, hito por hito

| Hito | Estado | Qué quedó |
|---|---|---|
| 1. Saneamiento | Hecho | Migraciones 0000 y 0019 registradas en prod. Variables de entorno con nombres canónicos (`SUPABASE_SERVICE_ROLE_KEY`, `WHATSAPP_PHONE_ID_PROS`, `WHATSAPP_VERIFY_TOKEN`), las antiguas siguen funcionando con aviso. Firma del webhook (`WHATSAPP_APP_SECRET`). Deduplicación de eventos en `channel_events`. Menús del bot de la pro leídos de `categories` y `zones`. Repos `confia` y `confiaWA` fusionados (PR #1). |
| 2. Migración 0020 | Hecho y en prod | Hora exacta por solicitud (`requests.requested_at`), bloques de disponibilidad de la pro, un trabajo a la vez sin cola ni veto, slug y nombre público de la pro, consentimiento del cliente, cuenta de la pro para propinas, zonas con ciudad, `available_starts`, `catalog_pros`, vistas `pro_stats` / `pro_card`. |
| 3. Bot de la clienta: pedido | Hecho y en prod (0021) | Registro (nombre + consentimiento) y pedido completo con botones y listas: servicio → sector → dirección → camino → día y hora → notas → resumen → `requests`. Deep link del catálogo, etiquetas de origen, demanda sin oferta, cancelación, cambios en el resumen, clienta conocida (forma mínima). |
| 4. Despacho + bot de la pro | Hecho y en prod (0022) | Ofertas una a una por ranking, sí/no de la pro, expiración, temporizadores (10/20/30 min), alternativas de hora, pregunta a la clienta si su preferida dice no, confirmación en las dos líneas con foto, cancelación de la cita por la clienta con aviso a la pro. Tick por minuto desde Supabase (pg_cron + pg_net + Vault). La pro declara disponibilidad en texto libre. |
| 5. Relay y cierre | Hecho y en prod (0023) | Mensajes, audios, videos, documentos y ubicación reenviados entre pro y clienta con el nombre delante; teléfonos y pedidos de llamada bloqueados en ambos sentidos; fotos del trabajo guardadas en Storage; `listo` (exige foto) → la clienta recibe las fotos y califica 1–5 + comentario; 1–2 estrellas avisan al equipo; `cuenta` (datos de la pro para propina, monto anotado); `problema` (disputa dentro de la garantía de 7 días, aviso al equipo); `voy tarde, 3:30`; la pro califica a la clienta y marca Pagó / Tardó / No pagó. Sin plantillas nuevas: todo ocurre dentro de la ventana de 24 h. |
| 6. Catálogo y perfil | Hecho y en prod (0024) | `/pros?servicio=&zona=&dia=` con tarjetas (nombre público, sello, rating, 3 fotos, próximas horas, «Pedir con Ana» → WhatsApp con el deep link) y selector de día; `/pro/{slug}` con galería, servicios con precio, disponibilidad de la semana y reseñas aprobadas; selector de servicio y sector sin parámetros; "Pronto" sin pros. Sin foto de rostro ni datos privados. Reseñas solo cuando el equipo aprueba el comentario. |
| 7. Clienta conocida y recordatorios | Hecho, migración 0025 pendiente de aplicar en prod | Saludo con *Lo mismo de antes* / *Otro servicio* (servicio, dirección y la pro bien calificada prellenados; salta a día y hora); la pro escribe `en camino` y `llegué` y la clienta lo recibe en palabras (puntualidad medida, sin mapa); recordatorio de cita a las dos líneas 2 h antes (víspera 7:30 pm si cae temprano) y recordatorio de rating 12 h tras `listo`, dentro del tick del despacho y con plantilla cuando esté aprobada. `zona_abierta` queda para después del lanzamiento. |

Commits en `claude/modest-goldberg-6r16k9` (PR #2, abierto contra `main`): `210d984` hito 1 · `bb7d81d` hito 2 · `5c22fc6` hito 3 · `24e7f5f` hito 4. Vercel despliega desde `main`: hasta fusionar el PR, producción sigue con el bot de registro de la pro solo.

## 2. Pruebas

Tres capas, todas en verde al cerrar el hito 7.

**Pruebas de Node** (`npm test`): 65 casos que recorren conversaciones completas contra una base de datos y un WhatsApp falsos (`tests/fakes.ts`). Un solo objeto falso implementa las cuatro interfaces de datos (clienta, despacho, pro, relay), así que una prueba puede hacer el pedido como clienta, responder como pro y ver lo que recibe cada lado.

| Archivo | Casos | Qué cubre |
|---|---|---|
| `tests/clientes.test.ts` | 19 | Registro completo, deep link, etiquetas de origen, sin oferta, día sin horas, servicios con antelación, catálogo, clienta conocida (direcciones guardadas; *Lo mismo de antes* con y sin pro, *Otro servicio*), cambios en el resumen, cancelar, hora ocupada entre lista y toque, categoría de un solo servicio. |
| `tests/despacho.test.ts` | 17 | Primera oferta con botones y con plantilla, sí → cita + confirmaciones, no → siguiente pro, texto libre rebotado, expiración a los 5 min, temporizadores 10/20/30, elegir otra hora, mantener o cancelar, preferida dice no (otra, catálogo, cancelar), sin candidatas desde el inicio, carrera de solape, respuesta tardía, cita (info, ayuda, cancelar con aviso a la pro), cancelación tardía, clienta que vuelve con cita confirmada. |
| `tests/relay.test.ts` | 13 | Bloqueo de teléfonos y llamadas (texto y captions), parser de `voy tarde`, `en camino` / `llegué` con aviso a la clienta y marcas en el job, mensajes en ambos sentidos con nombre y activación del job, media y ubicación reenviadas con re-subida, `cita` / `ayuda` en las dos líneas, `voy tarde` con aviso y solape, fotos + `listo` + rating + comentario + `cuenta` + propina + cierre de la pro (rating de clienta, pago), rating bajo con alerta y `problema` → disputa, garantía vencida, rating tras el cierre automático y sesión perdida, pro sin cita. |
| `tests/catalogo.test.tsx` | 6 | Enlaces (texto del botón que el bot reconoce, `wa.me` solo con número, rutas por slug, día), etiquetas de rating y disponibilidad, markup de `/pros` (orden, sellos, fotos, botón, selector de días, nada privado), "Pronto" y sin botón sin número, selector de servicio y sector, markup de `/pro/{slug}` (galería, servicios con precio y botón, semana, reseñas, estados vacíos). |
| `tests/recordatorios.test.ts` | 4 | Recordatorio de cita 2 h antes a las dos líneas y una sola vez; cita temprana → víspera 7:30 pm; reserva tardía sin recordatorio; plantillas con sus variables; recordatorio de rating a las 12 h como lista o plantilla, nunca pasada la ventana de cierre, y la calificación después del aviso. |
| `tests/pros.test.ts` | 4 | Parser de disponibilidad (días, horas, rangos, am/pm, fechas), número desconocido no se maneja, declarar / ver / fusionar / borrar bloques, ayuda y pro pendiente. |
| `tests/whatsapp.test.ts` | 2 | Normalización de mensajes entrantes (texto, botón, lista, plantilla, media) y verificación de firma. |

**Smoke SQL** (`supabase/tests/run_local.sh`): reconstruye toda la base en un Postgres local (0000 → 0011–0025 → seed) y ejecuta `smoke.sql` con 149 aserciones: rejilla de horas, catálogo, candidatas y ofertas, sí/no, carrera de solape, solicitud cerrada, re-hora pregunta a las mismas pros, disponibilidad fusionada y borrada, cancelación de la clienta normal y tardía, solape de jobs, relay (bloqueo, activación del job), `voy tarde`, `listo` con y sin foto, rating que cierra con garantía, propina, disputa y resolución, garantía vencida, perfil público (portafolio, servicios, semana, reseñas solo aprobadas, pro suspendida fuera), próximas horas, zonas y servicios del catálogo, última orden de la clienta (con y sin pro, pro suspendida), en camino / llegué, regla horaria y cola de recordatorios, demanda sin oferta, identidades. Se revierte al final.

**Compilación**: `npx tsc --noEmit` y `npx next build` sin errores (rutas `/pros`, `/pro/[slug]`, `/api/webhook` y `/api/dispatch/tick`).

Lo que **no** está probado todavía: nada contra WhatsApp real ni contra `confia-prod` con datos (prod tiene 0 clientas, 0 solicitudes y 0 pros verificadas). Las pruebas demuestran la lógica; la primera pro verificada con bloques y una clienta de la red serán la prueba de verdad.

## 3. Pendiente de tu lado (Javi)

- Vercel: `DISPATCH_SECRET`, `CATALOG_BASE_URL` (la URL del propio despliegue, p. ej. `https://confiawa.vercel.app`) y `WHATSAPP_NUMBER_CLIENTES` (dígitos del número Clientes); fusionar PR #2 para que despliegue.
- Supabase: aplicar la migración 0025 en `confia-prod` (clienta conocida y recordatorios).
- Meta: enviar las plantillas `recordatorio_cita` y `recordatorio_rating` (`claude/confia-plantillas-meta.md`); al aprobarse, `WHATSAPP_TEMPLATE_RECORDATORIO_CITA` y `WHATSAPP_TEMPLATE_RECORDATORIO_RATING` en Vercel.
- Portafolios: las fotos de trabajos se publican solo con `portfolio_items.status = 'aprobada'`; los comentarios de clientas con `ratings.comment_status = 'aprobada'`. Hoy ambos se marcan a mano en Supabase.
- Meta: las fotos del trabajo y la media reenviada usan `GET /{media-id}` y `POST /{phone-id}/media` con el mismo token; comprobar que el token del sistema tiene `whatsapp_business_messaging` (ya lo necesita para enviar).
- Supabase Vault: `dispatch_tick_url` y `dispatch_secret` (README, sección Despacho).
- Meta: enviar la plantilla `oferta_pro` (`claude/confia-plantillas-meta.md`); al aprobarse, `WHATSAPP_TEMPLATE_OFERTA_PRO=oferta_pro`.
- Pros: al menos dos verificadas en una zona activa que declaren disponibilidad. Sin bloques no hay ofertas.
- Decisiones de la spec §8: sectores de arranque en Santiago, último inicio (6:30 o 7:00 pm), texto de consentimiento y términos (abogado), tabla de precios con las 5 primeras pros.

## 4. Onboarding de la clienta (cómo lo vive ella)

Todo ocurre en el número "Confía Clientes". No hay app ni formulario: la clienta escribe cualquier cosa y el bot la lleva paso a paso. Cada paso pregunta solo lo que falta; si ya se sabe (por ejemplo viene de un deep link con la pro y el servicio) se salta.

**Primera vez**

1. **Saludo y nombre.** "¡Hola! Soy Confía. Te ponemos en contacto con profesionales de belleza verificadas que van a tu casa. ¿Cómo te llamas?" Con que escriba su nombre basta.
2. **Consentimiento (Ley 172-13).** "Mucho gusto, Laura. Guardamos tu nombre, teléfono y dirección para coordinar tus citas, y tu conversación con la profesional pasa por Confía para seguridad de las dos partes." Botones **Acepto** y **Más información** (explica que la pro recibe nombre y dirección al confirmar, nunca el teléfono; que los mensajes se conservan un tiempo limitado; que puede pedir borrado). Sin aceptar no sigue. Se guarda la versión del texto aceptado (`consent_version`).
3. **Servicio.** Lista de categorías con pros verificadas ("¿Qué servicio necesitas?") y luego el servicio dentro de la categoría. Si la categoría tiene un solo servicio se salta.
4. **Sector.** Lista de zonas activas (Santo Domingo y Santiago). Si no hay pros de ese servicio en ese sector, se registra la demanda como `sin_oferta` y se le ofrece **Sí, avísenme** / **Ver otro servicio**.
5. **Dirección.** Texto libre: calle, edificio, apartamento y señas para llegar. Queda guardada como "Casa" para la próxima vez.
6. **Camino.** "Manicure, RD$700. ¿Cómo prefieres?" **Primera disponible** o, si hay al menos 3 pros y existe la página, **Ver profesionales** (link al catálogo; vuelve con un toque en "Pedir con…"). El precio se muestra aquí y es el final, con desplazamiento incluido: nada de negociar con la pro.
7. **Día y hora.** **Hoy** / **Mañana** / **Otra fecha** (servicios como maquillaje de novia nunca ofrecen Hoy). Luego lista de horas realmente libres (9 por página, "Más horas"), calculadas con los bloques de las pros y la duración del servicio. Si el día no tiene horas, el bot dice qué días sí.
8. **Notas.** Opcional ("es para una boda", "tengo las uñas muy cortas") o **Omitir**.
9. **Resumen.** Servicio · día y hora · sector · precio, "Precio final, desplazamiento incluido. Pagas directo a la profesional al terminar." Botones **Pedir** y **Cambiar algo** (Servicio / Día y hora / Dirección).

Al tocar **Pedir** se crea la solicitud y arranca el despacho. La clienta ve "Pedido. Buscamos tu profesional y te avisamos en unos minutos." y, según cómo vaya: a los 10 min "Seguimos buscando"; si hace falta, una lista de otras horas; o, al confirmar una pro, su foto con "✔ Confirmado. Ana R. · Verificada · ★ 4.8 (12 trabajos) · Mañana 10:00 am · Manicure · RD$700". Nunca ve el teléfono de la pro ni la pro el suyo.

**Clienta que vuelve**

- Saludo por nombre y directo al servicio; las direcciones guardadas se ofrecen como botones.
- Si tiene un pedido en proceso, el bot le dice el estado y le ofrece `cancelar`.
- Si tiene una cita confirmada, le recuerda con quién y cuándo; `cancelar` (con confirmación; la pro recibe el aviso), `ayuda` (avisa al equipo) o `pedir` otra cita.

**Entradas especiales en el primer mensaje**

- `Quiero pedir manicure con ana-r`: viene del catálogo; fija la pro y el servicio y limita las horas a las de ella. Si la pro no atiende ese sector o no ofrece ese servicio, el bot lo explica y sigue con otra.
- `ref:ig`, `ref:qr-torre-alba`: etiqueta de origen para medir trabajos fríos; no pregunta nada.

**Principios que se respetan en el texto**: Confía habla como empresa ("te ponemos en contacto", "te asigno"), nunca nombra a alguien del equipo, nunca instruye cómo hacer el trabajo, y el único punto de fricción eliminado a propósito es el precio: se fija antes de pedir y no se confirma con la pro. El registro de la pro todavía habla de "usted"; el resto del producto habla de "tú".
