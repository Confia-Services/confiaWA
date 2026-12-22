# Confía · informe de pruebas y guía para probar (22 dic 2026)

Para Javi y Victor. Responde a tres preguntas: **qué se construyó**, **cómo funciona** y **cómo probarlo como clienta (y como pro) antes de fusionar el PR #2**. Al final están los resultados de las pruebas automáticas y la conversación completa que generan.

---

## 1. Sí se puede probar antes de fusionar

Vercel crea un despliegue de previsualización por cada rama. La de esta rama es estable entre commits:

`https://confia-wa-git-claude-modest-060d01-franciscos-projects-46e7e2b4.vercel.app`

**Hoy esa URL está protegida con inicio de sesión de Vercel** (Deployment Protection): cualquier petición sin sesión recibe un 302 a `vercel.com/sso-api`, así que ni Meta ni un teléfono pueden usarla. Antes de probar en la preview, en el proyecto `confia-wa` de Vercel (cuenta de Franco) → Settings → Deployment Protection → Vercel Authentication: desactivarla para Preview, o crear un *Protection Bypass for Automation* y añadir `?x-vercel-protection-bypass=<token>` a las URLs. Lo primero es más simple y se puede volver a activar al terminar. Ese despliegue usa las mismas variables de entorno que producción si en Vercel están marcadas para *Preview* además de *Production*, y la misma base de datos `confia-prod`, que ya tiene las migraciones 0020–0025 aplicadas.

Hay dos formas de probar:

| Opción | Qué hay que hacer | Para qué sirve |
|---|---|---|
| **A. Páginas del catálogo en la preview** | Abrir `https://<preview>/pros` y `https://<preview>/pro/<slug>` | Probar catálogo y perfil sin tocar Meta. No necesita cambiar nada. |
| **B. Bots en la preview** | Quitar la protección (arriba). En Meta for Developers → WhatsApp → Configuración → Webhook, cambiar la *Callback URL* a `https://<preview>/api/webhook` (mismo verify token) y pulsar *Verificar y guardar*. Al terminar, volver a poner la URL de producción. | Probar los dos bots end-to-end con teléfonos reales sin fusionar. |
| **C. Fusionar y probar en producción** | Fusionar PR #2 | Producción está vacía (0 clientas, 0 citas, 1 pro en onboarding): hoy *es* el entorno de prueba. Es lo más simple. |

Recomendación: **A ahora mismo** para ver las páginas, y **C** para los bots, porque B obliga a cambiar el webhook dos veces y producción no tiene nada que proteger todavía. Si prefieres no fusionar hasta ver los bots en vivo, B funciona igual.

Lo que no se puede probar en ninguna opción hasta que Meta apruebe plantillas: mensajes que salen fuera de la ventana de 24 h (oferta a una pro que no escribió en el día, recordatorio de cita, recordatorio de rating). Mientras no haya plantilla, esos mensajes se mandan como mensaje normal y **solo llegan si la persona escribió en las últimas 24 h**. Para la prueba basta con que la pro y la clienta escriban "hola" ese día.

## 2. Qué se construyó (hitos 1–7)

| Hito | Qué hace | Dónde vive |
|---|---|---|
| 1. Saneamiento | Variables canónicas, firma del webhook, deduplicación de eventos, menús desde la base. | `lib/env.ts`, `app/api/webhook/route.ts` |
| 2. Modelo de citas (0020) | Hora exacta por solicitud, bloques de disponibilidad de la pro, una cita a la vez por pro, slug y nombre público, consentimiento de la clienta, zonas con ciudad. | `supabase/migrations/…0020` |
| 3. Bot de la clienta (0021) | Registro (nombre + consentimiento) y pedido con botones y listas: servicio → sector → dirección → camino → día y hora → notas → resumen. Deep link del catálogo. | `lib/clientes/` |
| 4. Despacho + bot de la pro (0022) | Ofertas una a una por ranking, sí/no, expiración a los 5 min, "seguimos buscando", alternativas de hora, confirmación con foto de la pro. Tick por minuto desde Supabase. La pro declara disponibilidad en texto libre. | `lib/despacho/`, `lib/pros/` |
| 5. Relay y cierre (0023) | Pro y clienta hablan sin verse el número (texto, audio, video, documentos, ubicación), teléfonos y pedidos de llamada bloqueados. Fotos → `listo` → rating → comentario → propina; la pro califica a la clienta y marca el pago. Garantía de 7 días y `problema`. | `lib/relay/` |
| 6. Catálogo y perfil (0024) | `/pros?servicio=&zona=` con tarjetas y botón "Pedir con Ana" que abre WhatsApp; `/pro/{slug}` con galería, servicios, semana y reseñas aprobadas. | `lib/catalogo/`, `app/pros`, `app/pro/[slug]` |
| 7. Clienta conocida y recordatorios (0025) | "Lo mismo de antes"; `en camino` / `llegué`; recordatorio de cita 2 h antes a las dos líneas y recordatorio de rating 12 h tras `listo`. | `lib/recordatorios/`, `lib/clientes/bot.ts`, `lib/pros/bot.ts` |

Todo el detalle por hito está en `claude/confia-resumen-hitos-2026-12.md`; la spec con los ajustes marcados, en `claude/confia-cliente-spec-v1.md` §7; la base de datos, en `claude/confia-db-README.md`.

## 3. Cómo funciona

**Un webhook, uno o dos números.** Meta manda cada mensaje a `POST /api/webhook`. Con dos números, el código sabe de cuál vino por el `phone_number_id` y lo entrega al bot que corresponde. Con uno solo (como ahora), decide por quién escribe: a un número nuevo le pregunta si es profesional o quiere un servicio y guarda la respuesta en `wa_roles`; después cada mensaje va al bot de ese lado. Quien es las dos cosas cambia con *modo cliente* / *modo profesional*.

**Supabase es la única fuente de verdad.** Los bots no guardan nada en memoria: el estado de cada conversación está en `bot_sessions` (estado + contexto), cada mensaje relevante en `messages`, y las reglas de negocio (quién puede ver qué, transiciones de la cita, quién encaja con una solicitud) son funciones SQL que el código llama. Por eso Vercel puede reiniciarse sin perder nada y por eso las mismas reglas se prueban en SQL y en Node.

**El tick.** Cada minuto, pg_cron (en Supabase) llama con pg_net a `POST /api/dispatch/tick` con el secreto guardado en Vault. Ese tick hace dos cosas: avanza el despacho (manda la siguiente oferta, expira las que nadie respondió, avisa "seguimos buscando", ofrece alternativas, escala al equipo) y manda los recordatorios que toquen. Sin los dos secretos en Vault el cron no hace nada, y sin `DISPATCH_SECRET` en Vercel la ruta responde 503.

**El viaje de la clienta, estado por estado.**

1. **Registro.** Escribe cualquier cosa → (con un solo número, la pregunta de rol: pulsa **Quiero un servicio**) → el bot pide el nombre → pide consentimiento (Acepto / Más información). Con eso existe en `clients`.
2. **Pedido.** Lista de categorías → lista de servicios → lista de sectores → dirección en texto → (si hay ≥ 3 pros para ese servicio y sector y `CATALOG_BASE_URL` está puesta) "Primera disponible" o "Ver profesionales" → Hoy / Mañana / Otra fecha → lista de horas libres (según la disponibilidad real de las pros) → notas u Omitir → resumen → **Pedir**. Se crea un `request` con hora exacta.
3. **Despacho.** El tick ofrece la solicitud a la mejor pro disponible a esa hora (rating, tiempo de respuesta, nuevas intercaladas). La pro tiene 5 minutos para decir sí o no. Si dice no o no responde, pasa a la siguiente. A los 10 min la clienta recibe "seguimos buscando"; a los 20, otras horas; a los 30, escala al equipo. Si la clienta pidió una pro concreta (deep link del catálogo o "Lo mismo de antes") y esa pro dice no, se le pregunta si acepta otra.
4. **Confirmación.** Las dos líneas reciben la cita. La clienta ve el nombre público, sello, rating y la foto de la pro; la pro ve la dirección y el nombre de la clienta. Ninguna ve el teléfono de la otra.
5. **Antes de la cita.** 2 h antes, recordatorio a las dos. Lo que escriban se reenvía con el nombre delante. La pro puede escribir `en camino` y `llegué`; la clienta lo recibe en palabras. Teléfonos y "llámame" se bloquean.
6. **Cierre.** La pro manda al menos una foto y escribe `listo`. La clienta recibe las fotos y califica 1–5, deja comentario (o lo omite), puede pedir `cuenta` para la propina. La pro califica a la clienta y marca Pagó / Tardó / No pagó. Si la clienta no califica, a las 12 h recibe un recordatorio y a las 24 h la cita se cierra sola. Garantía de 7 días: `problema` abre una disputa y avisa al equipo.
7. **Segunda vez.** "Lo mismo de antes" rellena servicio, dirección y la pro (si la calificó con 4 o 5) y salta a día y hora.

**Lo que ve el equipo.** Cada pedido, confirmación, cancelación tardía, rating de 1–2, `ayuda` y `problema` llega como mensaje al número de `TEAM_ALERT_PHONE` por la línea Pros. Reseñas y fotos de portafolio se publican solo cuando alguien del equipo las marca como aprobadas en Supabase (`ratings.comment_status`, `portfolio_items.status`).

**Catálogo.** `/pros?servicio=manicure&zona=naco` lee de la base solo campos públicos (nombre público, sello, rating, fotos aprobadas, próximas horas). El botón abre WhatsApp con "Quiero pedir Manicure con ana-r"; el bot reconoce ese texto y arranca el pedido con esa pro fijada.

## 4. Cómo probar como clienta

### 4.1 Antes de empezar (una sola vez)

En Vercel, variables de entorno (marcadas para Production y Preview):

| Variable | Valor |
|---|---|
| `DISPATCH_SECRET` | cualquier cadena larga aleatoria |
| `CATALOG_BASE_URL` | la URL del despliegue, sin barra final (p. ej. `https://confiawa.vercel.app`) |
| `WHATSAPP_NUMBER_CLIENTES` | el número de Confía solo con dígitos, p. ej. `18091234567` (con un solo número, ese mismo) |
| `TEAM_ALERT_PHONE` | tu número, solo dígitos, para recibir los avisos internos |
| `WHATSAPP_PHONE_ID_CLIENTES` | **dejar vacío** mientras haya un solo número (decisión 22 dic). Si se pone igual al de pros, el código lo trata igual que vacío. Con un segundo número, su phone number id |

**Un solo número:** pro y clienta escriben al mismo número. A un teléfono nuevo el bot le pregunta "¿Qué eres?" con dos botones, **Soy profesional** / **Quiero un servicio**, guarda la respuesta y desde ahí todo lo que escriba va al bot de ese lado. Una pro ya registrada entra directo al bot de la pro. Un mismo teléfono puede ser las dos cosas: cambia de chat escribiendo *modo cliente* o *modo profesional* (la pro lo ve en *ayuda*). Los botones Sí / No de una oferta llegan siempre al lado pro, esté en el modo que esté.

En Supabase (SQL Editor, proyecto `confia-prod`), activar el tick:

```sql
select vault.create_secret('https://<dominio-vercel>/api/dispatch/tick', 'dispatch_tick_url');
select vault.create_secret('<el mismo valor que DISPATCH_SECRET>', 'dispatch_secret');
```

Comprobación: un minuto después, `select * from net._http_response order by id desc limit 3;` debe mostrar respuestas 200 con `{"ok":true,…}`.

**Una pro verificada con disponibilidad.** Hace falta un segundo teléfono (el de Victor, por ejemplo) que haga de pro. Hoy la verificación completa (KYC, PGR, referencias, portafolio) es trabajo del equipo y no está automatizada, así que para la prueba se marca a mano. Primero el teléfono de la pro escribe a la línea Pros y se registra con el flujo del 1 (así queda en `pros` con su teléfono). Luego, en SQL, sustituyendo el teléfono:

```sql
-- la pro de prueba: Uñas en Naco, ofrece Manicure
with p as (select id from pros where phone = '+1809XXXXXXX')
insert into pro_categories (pro_id, category_id, status, verified_at)
select p.id, c.id, 'verificada', now() from p, categories c where c.slug = 'unas';

with p as (select id from pros where phone = '+1809XXXXXXX')
insert into pro_services (pro_id, service_id)
select p.id, s.id from p, services s where s.slug in ('manicure', 'manicure_pedicure');

with p as (select id from pros where phone = '+1809XXXXXXX')
insert into identity_checks (pro_id, provider, provider_session_id, cedula_match, face_match, liveness, result)
select id, 'didit', 'prueba-interna', true, true, true, 'aprobado' from p;   -- el enum solo admite didit / verifik

with p as (select id from pros where phone = '+1809XXXXXXX')
insert into background_checks (pro_id, pgr_code, issued_at, result, verified_at)
select id, 'PRUEBA', current_date, 'sin_antecedentes', now() from p;

with p as (select id from pros where phone = '+1809XXXXXXX')
insert into "references" (pro_id, name, phone, status, recommends)
select id, 'Referencia ' || n, '+1809000000' || n, 'verificada', true from p, generate_series(1, 2) n;

-- tres fotos de portafolio aprobadas (URLs públicas cualesquiera para la prueba)
with p as (select id from pros where phone = '+1809XXXXXXX')
insert into portfolio_items (pro_id, category_id, url, status)
select p.id, c.id, 'https://picsum.photos/seed/confia' || n || '/600', 'aprobada' from p, categories c, generate_series(1, 3) n where c.slug = 'unas';

update pros set display_name = 'Ana Rodríguez', zone_id = (select id from zones where slug = 'naco'), status = 'verificada'
 where phone = '+1809XXXXXXX';

select slug, status, verified_at from pros where phone = '+1809XXXXXXX';   -- debe decir verificada y tener slug
```

Si el `update` falla, el error dice qué falta (`kyc`, `pgr`, `referencias`, `portafolio`, `categoria`, `perfil`).

Después, desde el teléfono de la pro, en la línea Pros: `disponible mañana 9 a 5`. El bot responde "Anotado: mañana 9:00 am – 5:00 pm." Con eso ya hay horas en el catálogo y en el bot de la clienta.

### 4.2 Guion de prueba (línea Clientes, desde tu teléfono)

Escribe exactamente lo de la columna izquierda y comprueba lo de la derecha.

| Paso | Tú escribes / pulsas | Debe pasar |
|---|---|---|
| 1 | `Hola` | "¡Hola! Soy Confía… ¿Qué eres?" con botones **Soy profesional** / **Quiero un servicio** (solo con un número; con dos, directo al paso 2) |
| 1b | **Quiero un servicio** | "¡Hola! Soy Confía… ¿Cómo te llamas?" |
| 2 | tu nombre | Texto de consentimiento con botones **Acepto** / **Más información** |
| 3 | **Acepto** | "¡Listo!" y la lista de servicios (Uñas, Peluquería, Barbería, Maquillaje) |
| 4 | Uñas → Manicure | Lista de sectores (Naco, Piantini) |
| 5 | Naco | Pide la dirección exacta |
| 6 | una dirección | Si solo hay 1–2 pros: pasa directo a "¿Qué día?". Con ≥ 3 pros aparece **Primera disponible** / **Ver profesionales** |
| 7 | **Mañana** | Lista con las horas libres de la pro (9:00 am … según lo que declaró) |
| 8 | una hora | "¿Algo que la profesional deba saber?" con **Omitir** |
| 9 | **Omitir** | Resumen: Manicure · mañana 10:00 am · Naco · RD$700, botones **Pedir** / **Cambiar algo** |
| 10 | **Pedir** | "Pedido. Buscamos tu profesional…". **En el teléfono de la pro** llega la solicitud con botones Sí / No. En `TEAM_ALERT_PHONE` llega "Nuevo pedido: …" |
| 11 | (pro pulsa **Sí**) | Tú recibes "✔ Confirmado. Ana R. · Verificada…" con su foto si tiene; la pro recibe la dirección |
| 12 | `Hola Ana, el portero te abre` | La pro lo recibe como "Laura: Hola Ana, el portero te abre" (con tu nombre) |
| 13 | `mi número es 809-555-1234` | Bloqueado: "Por seguridad, las conversaciones se mantienen aquí…". La pro no recibe nada |
| 14 | (pro escribe `en camino`) | Tú recibes "Ana va en camino a tu cita de las 10:00 am." |
| 15 | (pro escribe `llegué`) | "Ana llegó." |
| 16 | `cita` | Datos de la cita + "Ana R. ya llegó." |
| 17 | (pro manda una foto y escribe `listo`) | Recibes la foto y la lista 1–5 |
| 18 | ★★★★★ 5 | Pide comentario con **Omitir** |
| 19 | un comentario | "Listo. Si quieres dejarle propina… escribe *cuenta*… 7 días de garantía… *problema*" |
| 20 | `cuenta` | Datos bancarios de la pro si los registró; si no, "Puedes dársela en efectivo" |
| 21 | (pro responde 5 y pulsa **Sí, pagó**) | La pro recibe "Gracias. Quedas libre para la próxima solicitud." |
| 22 | `hola` | "¡Hola de nuevo, Laura! La última vez pediste Manicure con Ana R. en Naco" con **Lo mismo de antes** / **Otro servicio** |
| 23 | **Lo mismo de antes** | "Perfecto: Ana R. otra vez, misma dirección. Solo falta el día y la hora." y "¿Qué día?" |

Variantes que vale la pena probar:

- **Cancelar durante el pedido:** en cualquier paso 4–9 escribe `cancelar` → "Listo, lo dejamos aquí. Cuando quieras pedir, escríbeme."
- **Cancelar la cita:** tras la confirmación escribe `cancelar` → pregunta de confirmación → la pro recibe el aviso; si faltan menos de 2 h el equipo recibe "Cancelación tardía".
- **La pro dice no:** pulsa **No** en la oferta → a los 10 min "seguimos buscando", a los 20 alternativas de hora, a los 30 "No conseguimos profesional para esa hora. Nuestro equipo te escribe en breve…" y aviso a `TEAM_ALERT_PHONE`. Con una sola pro verificada, esto es lo que pasa.
- **Voy tarde:** la pro escribe `voy tarde, 10:30` → tú recibes "Ana: voy tarde, llego a las 10:30 am."
- **Problema:** tras calificar, escribe `problema` → pide el motivo → "Nuestro equipo lo revisa y te escribe hoy." y aviso al equipo.
- **Deep link:** abre `https://<dominio>/pros?servicio=manicure&zona=naco`, pulsa **Pedir con Ana** → WhatsApp se abre con "Quiero pedir Manicure con ana-r"; al enviarlo el bot arranca el pedido con esa pro y la lista de horas es solo la suya.

### 4.3 Recordatorios sin esperar

El recordatorio de cita sale 2 h antes. Para verlo en minutos: pide una cita para **hoy** a una hora que esté entre 2 h y 2 h 10 min en el futuro (el pedido tiene que entrar antes de la hora del recordatorio) y espera al siguiente minuto. O baja el ajuste temporalmente: `update settings set value = '1' where key = 'cita_reminder_hours';` (y vuelve a ponerlo en `'2'`). Recuerda la regla de la ventana de 24 h: sin plantilla aprobada, el recordatorio solo llega si esa persona escribió hoy.

El recordatorio de rating sale 12 h después de `listo`. Para probarlo: `update settings set value = '0' where key = 'rating_reminder_hours';`, hacer `listo` sin calificar y esperar un minuto; luego devolverlo a `'12'`.

### 4.4 Qué mirar en Supabase mientras pruebas

```sql
select state, context from bot_sessions order by updated_at desc limit 5;          -- en qué paso está cada conversación
select status, requested_at, source_ref from requests order by created_at desc;    -- el pedido
select status, scheduled_at, on_way_at, arrived_at, completed_at, closed_at from jobs order by created_at desc;
select direction, type, left(body, 60), blocked_reason from messages order by created_at desc limit 20;
select kind, job_id from reminders_due();                                         -- qué recordatorio toca ahora
select * from net._http_response order by id desc limit 3;                        -- que el tick está llegando
```

### 4.5 Limitaciones conocidas de esta versión

- Una cita abierta a la vez por clienta: mientras tiene una, no puede pedir otra (el bot la atiende en la cita). Es deliberado en v0.
- La verificación de la pro se marca a mano en Supabase; el onboarding automático de la pro (KYC, PGR, referencias por chat) no está en estos hitos.
- Sin plantillas aprobadas, ofertas y recordatorios solo llegan dentro de la ventana de 24 h.
- El catálogo solo se ofrece dentro del bot cuando hay ≥ 3 pros verificadas para ese servicio y sector (`catalog_min_pros`); las páginas se pueden abrir por URL igual.

## 5. Resultados de las pruebas automáticas

Todo corre en local sin tocar Meta ni Supabase: la base se reconstruye desde cero en un Postgres local y los bots se prueban con dobles de WhatsApp.

| Capa | Comando | Resultado |
|---|---|---|
| Base de datos: 0000 → 0011–0026 → seed + `smoke.sql` | `supabase/tests/run_local.sh` | **151 aserciones, todas pasan** (`smoke 0020/…/0026: all assertions passed`) |
| Bots y páginas (Node) | `npm test` | **69 pruebas, 69 pasan**: clientes 19 · despacho 17 · relay 13 · catálogo 6 · recordatorios 4 · pros 4 · roles 3 · whatsapp 3 |
| Tipos y build de Next | `npx tsc --noEmit`, `npx next build` | Sin errores. Rutas `/pros`, `/pro/[slug]`, `/api/webhook`, `/api/dispatch/tick` |
| Migraciones en `confia-prod` | aplicadas 0020–0026 | Registradas en `supabase_migrations.schema_migrations`; funciones y columnas verificadas tras cada una |
| Claves | escaneo del repo | Ninguna clave real en el código ni en `.env.example` |

**Capturas de las páginas** (render de prueba con datos ficticios, ancho de teléfono): `claude/capturas/catalogo.png` y `claude/capturas/perfil.png`.

### Conversación completa generada por la demo

`npm run demo` recorre el journey entero con los dobles de prueba e imprime lo que ve cada lado. Es la referencia de lo que debe pasar en el guion de 4.2:

```
══ 1. Registro y pedido (línea Clientes) ══

  CLIENTA ▶ Hola
  CLIENTA ◀ ¡Hola! Soy Confía. Te ponemos en contacto con profesionales de belleza verificadas que van a tu casa. ¿Cómo te llamas?

  CLIENTA ▶ Laura
  CLIENTA ◀ Mucho gusto, Laura. Guardamos tu nombre, teléfono y dirección para coordinar tus citas, y tu conversación con la profesional pasa por Confía para seguridad de las dos partes.
      [Acepto] [Más información]

  CLIENTA ▶ [Acepto]
  CLIENTA ◀ ¡Listo!
  CLIENTA ◀ ¿Qué servicio necesitas?
      ▾ Ver servicios: Uñas · Maquillaje

  CLIENTA ▶ [Uñas]
  CLIENTA ◀ Uñas: ¿cuál?
      ▾ Ver opciones: Manicure · Manicure + pedicure

  CLIENTA ▶ [Manicure]
  CLIENTA ◀ ¿En qué sector?
      ▾ Ver sectores: Naco · Piantini · Los Jardines

  CLIENTA ▶ [Naco]
  CLIENTA ◀ Dirección exacta: calle, edificio y apartamento. Si hay algo que la profesional deba saber para llegar (torre, portero), inclúyelo.

  CLIENTA ▶ Av. Lope de Vega 29, apto 3A
  CLIENTA ◀ Manicure, RD$700. ¿Cómo prefieres?
      [Primera disponible] [Ver profesionales]

  CLIENTA ▶ [Primera disponible]
  CLIENTA ◀ ¿Qué día?
      [Hoy] [Mañana] [Otra fecha]

  CLIENTA ▶ [Mañana]
  CLIENTA ◀ ¿A qué hora mañana?
      ▾ Ver horas: 9:00 am · 9:30 am · 10:00 am · 10:30 am · 11:00 am · 11:30 am · 12:00 pm · 12:30 pm · 1:00 pm · Más horas

  CLIENTA ▶ [10:00 am]
  CLIENTA ◀ ¿Algo que la profesional deba saber? (ej. "es para una boda", "tengo las uñas muy cortas")
      [Omitir]

  CLIENTA ▶ [Omitir]
  CLIENTA ◀ Resumen de tu pedido:
      Manicure · mañana 10:00 am · Naco · RD$700
      Precio final, desplazamiento incluido. Pagas directo a la profesional al terminar.
      [Pedir] [Cambiar algo]

  CLIENTA ▶ [Pedir]
  CLIENTA ◀ Pedido. Buscamos tu profesional y te avisamos en unos minutos.
  PRO ◀ Nueva solicitud: Manicure · mañana 10:00 am · Naco · RD$700.
      Clienta: Laura.
      ¿Puedes tomarla? Responde *sí* o *no* en los próximos 5 minutos.
      [Sí] [No]
  EQUIPO ◀ Nuevo pedido: Manicure · mañana 10:00 am · Naco · Laura · Av. Lope de Vega 29, apto 3A · request req-2

══ 2. Despacho: la oferta llega a Ana (línea Pros) y ella acepta ══

  PRO ▶ sí
  PRO ◀ Confirmado: Manicure · mañana 10:00 am · Naco.
      Clienta: Laura.
      Dirección: Av. Lope de Vega 29, apto 3A.
      Precio acordado: RD$700, te lo paga la clienta al terminar.
      Ella te escribe por aquí y tú le respondes por este chat; ninguna ve el número de la otra. Si vas tarde: *voy tarde, 3:30*.
      Al terminar, manda al menos una foto del trabajo y escribe *listo*. Si surge algo, *ayuda*.
  CLIENTA ◀ ✔ Confirmado.
      Ana R. · Verificada · Nueva en Confía
      Mañana 10:00 am · Manicure · RD$700
      Puedes escribirle a Ana R. por aquí: lo que mandes (texto, fotos, audios, ubicación) se lo pasamos con tu nombre. Para cancelar, escribe *cancelar*; para nuestro equipo, *ayuda*.
      🖼 https://x/ana.jpg
  EQUIPO ◀ Confirmada: Manicure · mañana 10:00 am · Naco · Ana R. → Laura · job job-4

—— mañana 8:01 am · tick del minuto: recordatorios ——
  (tick → {"cita":1,"rating":0,"errors":0})
  CLIENTA ◀ Recordatorio: hoy 10:00 am tienes Manicure con Ana. Si necesitas cambiar algo, escribe aquí.
  PRO ◀ Recordatorio: hoy 10:00 am tienes Manicure con Laura en Av. Lope de Vega 29, apto 3A. Escribe *cita* para ver los datos; *en camino* y *llegué* cuando toque.

══ 3. Relay: hablan sin verse el número ══

—— mañana 9:30 am ——

  CLIENTA ▶ Hola Ana, el portero te abre, apto 3A
  PRO ◀ Laura: Hola Ana, el portero te abre, apto 3A

  PRO ▶ Perfecto, salgo ahora
  CLIENTA ◀ Ana: Perfecto, salgo ahora

  PRO ▶ en camino
  PRO ◀ Anotado. Le avisamos a Laura que vas en camino.
  CLIENTA ◀ Ana va en camino a tu cita de las 10:00 am.

  CLIENTA ▶ mi número es 809-555-1234 por si acaso
  CLIENTA ◀ Por seguridad, las conversaciones se mantienen aquí. Si necesitas algo urgente, escribe *ayuda*.

  PRO ▶ llegué
  PRO ◀ Anotado. Le avisamos a Laura que llegaste.
  CLIENTA ◀ Ana llegó.

  CLIENTA ▶ cita
  CLIENTA ◀ Tu cita con Ana R. es hoy 10:00 am. Para cancelarla escribe *cancelar*; para hablar con nuestro equipo, *ayuda*; para pedir otra cita, *pedir*. Ana R. ya llegó.

══ 4. Cierre: fotos, listo, rating, propina; la pro califica y marca el pago ══

—— mañana 11:05 am ——

  PRO ▶ 📷 foto
  PRO ◀ Foto guardada (1). Cuando termines, escribe *listo*.

  PRO ▶ listo
  PRO ◀ Listo. Le avisamos a Laura para que califique.
      ¿Cómo te fue con ella? Califica del 1 al 5.
      ▾ Calificar: ★★★★★ 5 · ★★★★ 4 · ★★★ 3 · ★★ 2 · ★ 1
  CLIENTA ◀ 
      🖼 https://signed/job-4/wamid.p5.jpg
  CLIENTA ◀ Ana R. marcó el trabajo como terminado.
      ¿Cómo te fue? Califica del 1 al 5.
      ▾ Calificar: ★★★★★ 5 · ★★★★ 4 · ★★★ 3 · ★★ 2 · ★ 1

  CLIENTA ▶ [★★★★★ 5]
  CLIENTA ◀ ¡Gracias! ¿Quieres dejarle un comentario a Ana R.? Escríbelo o pulsa Omitir.
      [Omitir]

  CLIENTA ▶ Quedó perfecto, muy puntual
  CLIENTA ◀ Listo. Si quieres dejarle propina a Ana R., escribe *cuenta* y te paso sus datos. Tienes 7 días de garantía: si algo no quedó bien, escribe *problema*.

  CLIENTA ▶ cuenta
  CLIENTA ◀ Datos de Ana R. para la propina:
      Banreservas · ahorros · 9600000000
      Titular: Ana Rodríguez
      Si le dejas propina, dime el monto para anotarlo.

  CLIENTA ▶ 200
  CLIENTA ◀ ¡Gracias! Anotado: RD$200 para Ana R.

  PRO ▶ 5
  PRO ◀ ¿Te pagó Laura?
      [Sí, pagó] [Tardó] [No pagó]

  PRO ▶ [Sí, pagó]
  PRO ◀ Gracias. Quedas libre para la próxima solicitud.

══ 5. Segunda vez: clienta conocida ══

—— 30 dic · la clienta vuelve ——

  CLIENTA ▶ hola
  CLIENTA ◀ ¡Hola de nuevo, Laura! La última vez pediste Manicure con Ana R. en Naco. ¿Qué necesitas?
      [Lo mismo de antes] [Otro servicio]

  CLIENTA ▶ [Lo mismo de antes]
  CLIENTA ◀ Perfecto: Ana R. otra vez, misma dirección. Solo falta el día y la hora.
  CLIENTA ◀ ¿Qué día?
      [Hoy] [Mañana] [Otra fecha]
```
