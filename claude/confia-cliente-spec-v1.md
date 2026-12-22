# Confía · Área del cliente — especificación v1 (21 dic 2026)

Resultado de la sesión de diseño Javi ↔ Claude. Sustituye lo que CLAUDE.md §5 dice del lado del cliente y cierra parte de §6b. Pendiente de revisión con Victor. Cuando se apruebe, se actualiza CLAUDE.md (§2 zonas, §5 cliente, §6b precios, §8 stack).

## 0. Decisiones cerradas en esta área

1. **Modelo: despachador con catálogo.** La clienta pide por WhatsApp. Descubre pros en una página web (sin login). Pedir y conversar ocurre siempre en WhatsApp.
2. **Precio cerrado por Confía, por servicio.** La clienta ve un precio final con desplazamiento incluido y no lo negocia con nadie. La pro se adhiere a la tabla servicio por servicio al inscribirse y puede rechazar cualquier cita. Qué cobra Confía a la pro y desde cuándo siguen abiertos (RD$0 hasta tracción). La tabla se calibra con las primeras 5 pros antes de publicar un número.
3. **Hora exacta, no franjas.** La clienta elige día y hora de una rejilla. La pro acepta esa hora con sí/no. Nadie negocia hora en el relay. Ventana: primer inicio 8:00 am, último inicio 6:30 pm (parámetro; alternativa 7:00 pm).
4. **La rejilla muestra solo horas con oferta real:** pros verificadas, de la zona, inscritas en ese servicio, con disponibilidad declarada y sin solape con otra cita.
5. **Elegir o delegar, antes de pedir.** Dos caminos: "Asignarme la primera disponible" o "Ver profesionales". No hay tarjeta posterior para vetar.
6. **Foto de rostro solo al confirmar.** El catálogo muestra trabajos, nombre de pila con inicial, sello, rating y trabajos cerrados. La cara aparece en la confirmación, por seguridad de la clienta (saber quién toca la puerta).
7. **Relay solo para logística del día.** Llegada, portero, retraso. Teléfonos y llamadas bloqueados.
8. **Zonas se abren por oferta.** Una zona aparece en el menú cuando tiene ≥ `catalog_min_pros` pros verificadas para al menos un servicio. Santiago de los Caballeros y Santo Domingo entran al modelo; cada zona lleva ciudad. Sectores concretos: pendiente de Javi/Victor.
9. **Dos números de WhatsApp** (Confía Pros, Confía Clientes). Decisión 22 dic 2026: se arranca con **uno solo**; el webhook enruta por remitente: a un número nuevo le pregunta «¿Qué eres?» (Soy profesional / Quiero un servicio), guarda el rol en `wa_roles` (0026) y quien es las dos cosas cambia con *modo cliente* / *modo profesional*; mientras `WHATSAPP_PHONE_ID_CLIENTES` esté vacío o sea igual al de pros. El diseño sigue asumiendo dos.
10. **Tono:** tú, cercano, sin jerga. Confía habla como empresa. Lenguaje de intermediación: "te ponemos en contacto", "pagas directo a la profesional".

## 1. Parámetros (en `settings`, todos provisionales)

| key | valor | nota |
|---|---|---|
| `hours_first_start` | `"08:00"` | primera hora pedible |
| `hours_last_start` | `"18:30"` | última hora pedible (alternativa `"19:00"`) |
| `slot_step_min` | `30` | rejilla cada 30 min |
| `sameday_lead_min` | `90` | hoy solo horas ≥ ahora + 90 min |
| `offer_ttl_min` | `5` | la pro tiene 5 min para sí/no (antes 30) |
| `dispatch_update_min` | `10` | "seguimos buscando" |
| `dispatch_alt_min` | `20` | ofrecer otras horas |
| `dispatch_escalate_min` | `30` | al equipo |
| `catalog_min_pros` | `3` | pros verificadas para encender "Ver profesionales" en una zona+servicio |
| `late_cancel_hours` | `2` | cancelación con menos de 2 h se marca como tardía (interno) |
| `client_close_hours` | `24` | ya existe |
| `rating_reminder_hours` | `12` | un recordatorio |
| `guarantee_days` | `7` | ya existe |

## 2. Flujo del bot cliente, mensaje por mensaje

Formato: `estado` en `bot_sessions.state` · mensaje · botones/listas (interactivos de la Cloud API: hasta 3 botones o lista de 10) · qué se escribe en la base.

### 2.0 Entrada

Cualquier mensaje de un número sin `client_identities` → 2.1. Con identidad y sin job abierto → 2.10 (clienta conocida). Con job abierto → relay (2.7). Mensaje prellenado por `wa.me?text=` se guarda en `requests.source_ref` (ej. `pro:ana-r`, `ig`, `qr:torre-alba`) para medir origen frío sin preguntar.

### 2.1 Nombre · `cliente.nombre`

> ¡Hola! Soy Confía. Te ponemos en contacto con profesionales de belleza verificadas que van a tu casa. ¿Cómo te llamas?

Texto libre, ≥ 2 caracteres. Guarda `first_name` en `context`.

### 2.2 Consentimiento · `cliente.consentimiento`

> Mucho gusto, {nombre}. Guardamos tu nombre, teléfono y dirección para coordinar tus citas, y tu conversación con la profesional pasa por Confía para seguridad de las dos partes. Términos: {link}
> [Acepto] [Más información]

"Acepto" → `insert clients (first_name, consent_version, consent_at)`; el trigger crea `client_identities (whatsapp, teléfono)`. "Más información" → párrafo corto y vuelve a preguntar. Sin aceptar no se avanza.

### 2.3 Servicio · `pedido.categoria` → `pedido.servicio`

> ¿Qué servicio necesitas?
> [Lista: categorías con `active = true`, `legal_hold = false` y al menos una pro verificada en alguna zona activa]

> ¿Cuál?
> [Lista: servicios activos de la categoría, con precio: "Manicure + pedicure · RD$1,400"]

Guarda `service_id`. Si la categoría tiene un solo servicio, se salta la segunda lista.

### 2.4 Dónde · `pedido.sector` → `pedido.direccion`

Clienta nueva:
> ¿En qué sector?
> [Lista: zonas `active = true`, agrupadas por ciudad si hay dos]

> Dirección exacta: calle, edificio y apartamento. Si hay algo que la profesional deba saber para llegar (torre, portero), inclúyelo.

Guarda `client_addresses (zone_id, line, label = 'Casa', is_default = true)`. Clienta conocida: botones con sus direcciones guardadas + "Otra dirección".

Si el servicio no tiene oferta en esa zona (ninguna pro verificada inscrita):
> Todavía no tenemos profesionales de {categoría} en {sector}. Te avisamos cuando las haya. ¿Quieres que te escribamos?
> [Sí, avísenme] [Ver otro servicio]
Guarda `requests` con `status = 'sin_oferta'` y `requested_at = null`: es demanda medida.

### 2.5 Camino · `pedido.camino`

> {Servicio}, RD${precio}. ¿Cómo prefieres?
> [Asignarme la primera disponible] [Ver profesionales]

"Ver profesionales" solo si `count(pros verificadas, zona, servicio) ≥ catalog_min_pros`; si no, se salta este paso y se asigna.

"Ver profesionales" →
> Aquí están las profesionales de {categoría} en {sector}: {link catálogo}
> Elige una y vuelves aquí con un toque. Si prefieres, te asigno la primera disponible.
> [Asignarme la primera disponible]

El estado queda en `pedido.camino` esperando: (a) el botón, o (b) un mensaje con el texto del deep link `Quiero pedir {servicio} con {slug}`. El bot lo reconoce por el slug, guarda `preferred_pro_id` y sigue a 2.6 con la rejilla filtrada a esa pro.

### 2.6 Cuándo · `pedido.dia` → `pedido.hora`

> ¿Qué día?
> [Hoy] [Mañana] [Otra fecha]
"Otra fecha" → lista de los próximos 7 días (lunes 23, martes 24…). Servicios con `requires_advance_booking` no muestran "Hoy".

> ¿A qué hora?
> [Lista: horas con oferta real, formato "3:00 pm", máximo 10; si hay más, botón "Más tarde"]

Si ese día no hay ninguna hora:
> {Día} no hay disponibilidad en {sector}. Los días con horas libres son: {lista 3 días}.
> [Elegir otro día]

Guarda `requested_at timestamptz`.

### 2.7 Notas · `pedido.notas` (opcional)

> ¿Algo que la profesional deba saber? (ej. "es para una boda", "tengo las uñas muy cortas")
> [Omitir]

Guarda `requests.notes`. El bot transmite, no interpreta.

### 2.8 Resumen · `pedido.resumen`

> Resumen de tu pedido:
> {Servicio} · {día} {hora} · {sector} · RD${precio}
> Precio final, desplazamiento incluido. Pagas directo a la profesional al terminar.
> {Si eligió pro: "Con {Ana R.}"}
> [Pedir] [Cambiar algo]

"Pedir" → `insert requests (status = 'abierta')` → despacho. "Cambiar algo" → botones Servicio / Día y hora / Dirección.

> Pedido. Buscamos tu profesional y te avisamos en unos minutos.

Estado → `despacho`.

### 2.9 Despacho (lo ve la clienta)

Orquestador (sección 4): oferta a la pro preferida o a la primera del ranking, `offer_ttl_min` = 5, siguiente al vencer.

- A los `dispatch_update_min` sin aceptación:
  > Seguimos buscando. Te aviso en cuanto confirme una profesional.
- A los `dispatch_alt_min`, con `alternative_slots` para esa zona y servicio:
  > Para {día} {hora} no hemos conseguido confirmación. Hay disponibilidad {hoy 5:00 pm · mañana 10:00 am · mañana 3:00 pm}.
  > [Lista de alternativas] [Mantener mi hora] [Cancelar pedido]
- A los `dispatch_escalate_min`: `requests.status = 'sin_oferta'`, aviso al equipo (canal interno), y a la clienta:
  > No conseguimos profesional para esa hora. Nuestro equipo te escribe en breve para resolverlo.
- Si la pro preferida dice que no:
  > {Ana} no está disponible para esa hora. ¿Te asigno otra profesional disponible?
  > [Sí] [Elegir otra] [Cancelar pedido]

**Confirmación** (al crearse el `job`):
> ✔ Confirmado.
> [foto de la pro]
> {Ana R.} · Verificada · ★ 4.8 (23 trabajos)
> {Mañana 3:00 pm} · {Manicure + pedicure} · RD$1,400
> Lo que escribas aquí le llega a {Ana} con tu nombre, para coordinar la llegada. Si necesitas al equipo, escribe *ayuda*.

Estado → `relay`.

### 2.10 Relay · `relay`

Cada mensaje de la clienta (texto, audio, imagen, ubicación) se reenvía a la pro como `{María}: …`. Cada mensaje de la pro llega como `{Ana}: …`. Mensajes del bot sin prefijo.

Bloqueos (`relay_block_reason`): número de teléfono o pedido de llamada →
> Por seguridad, las conversaciones se mantienen aquí. Si necesitas algo urgente, escribe *ayuda*.

Comandos siempre activos (sin prefijo, se interceptan antes de reenviar):
- `cita` → resumen de la cita.
- `ayuda` → "Nuestro equipo te escribe en breve." + aviso interno. La conversación con la pro sigue.
- `cancelar` → 2.11.

Recordatorio el día de la cita (plantilla, 2 h antes): "Hoy a las 3:00 pm va {Ana} para tu {manicure + pedicure}."

Retraso (lo escribe la pro: `voy tarde, 3:30`): el bot lo reenvía y actualiza `jobs.scheduled_at`; no pide confirmación a la clienta.

### 2.11 Cancelación de la clienta

> ¿Seguro que quieres cancelar tu cita de {día} {hora} con {Ana}?
> [Sí, cancelar] [No]

→ `jobs.status = 'cancelado'`, `cancelled_by = 'cliente'`; si faltan < `late_cancel_hours`, `job_events.note = 'cancelación tardía'` (alimenta `client_stats`, interno). Aviso a la pro: "La cita de {día} {hora} fue cancelada por la clienta." Clienta:
> Cita cancelada. Cuando quieras, pides otra.

### 2.12 Cierre · `cierre.rating` → `cierre.comentario` → `idle`

Al `listo` de la pro (con ≥1 foto):
> {Ana} marcó el trabajo como terminado. {fotos}
> ¿Cómo te fue? Califica del 1 al 5.
> [1] [2] [3] [4] [5]   (dos mensajes de botones: 1-3 y 4-5, o lista)

→ `ratings (cliente_a_pro)`; el trigger cierra el job.
> ¡Gracias! ¿Quieres dejarle un comentario a {Ana}? Escríbelo o pulsa Omitir.
> [Omitir]

Luego, un solo mensaje:
> Listo. Si quieres dejarle propina a {Ana}, escribe *cuenta* y te paso sus datos. Tienes 7 días de garantía: si algo no quedó bien, escribe *problema*.

- `cuenta` → datos de `pro_payout_accounts` (banco, cuenta, titular). Si la clienta responde un monto, `tips (amount, declared_at)`.
- `problema` (dentro de garantía) → `disputes (opened_by = 'cliente')` + "Cuéntame qué pasó." → texto a `disputes.reason` → "Nuestro equipo lo revisa y te escribe hoy."
- Sin rating a las 12 h: un recordatorio (plantilla). A las 24 h el cron cierra.

Rating ≤ 2 → además aviso interno inmediato (QC).

### 2.13 Clienta conocida · entrada

> ¡Hola de nuevo, {María}! ¿Qué necesitas?
> [Lo mismo de la vez pasada] [Otro servicio] [Mis citas]

"Lo mismo" → servicio + dirección + pro anteriores prellenados (`preferred_pro_id` = última pro con rating ≥ 4); salta a día y hora. "Mis citas" → lista de jobs futuros con opción de cancelar.

## 3. Página de catálogo y perfil (Next.js, mismo repo)

Rutas públicas, móvil primero, sin login. Leen solo `pro_public_profile`, `pro_card`, `portfolio_items (status = 'aprobada')`, `pro_services`, disponibilidad agregada. Nunca teléfono, cédula, nombre legal, redes, ni ratings pro→cliente.

- `/pros?servicio={slug}&zona={slug}&dia={YYYY-MM-DD}`: tarjetas. Cada tarjeta: nombre de pila + inicial, sello Verificada (+ Certificada INFOTEP si aplica), ★ rating y nº de trabajos, 3 fotos de trabajos, "Disponible {hoy 3:00 pm · mañana 10:00 am}", botón **Pedir con {Ana}** → `https://wa.me/{numero_clientes}?text=Quiero%20pedir%20{servicio}%20con%20{slug}`.
- `/pro/{slug}`: perfil completo: galería de trabajos, servicios que ofrece con precio de tabla, zonas, rating y reseñas (comentarios `cliente_a_pro` aprobados), disponibilidad de la semana, botón Pedir. **Sin foto de rostro.** Es el link que la pro comparte en Instagram; `source_ref = pro:{slug}` mide los trabajos que trae.
- Regla de orden del catálogo (editorial, importante): 1) disponible para el día pedido, 2) pros con < 5 trabajos intercaladas una de cada tres posiciones (rotación para que las nuevas arranquen), 3) rating desc, 4) tiempo de respuesta asc.
- El catálogo de una zona+servicio solo se enlaza desde el bot si cumple `catalog_min_pros`; la URL funciona siempre (puede estar vacía con mensaje "Pronto").
- `pros.slug` nuevo, único, generado al verificar (`ana-r`, `ana-r-2`).

## 4. Despacho (orquestador)

Vive en el código (Next.js, ruta interna disparada por el webhook y por un cron cada minuto). No guarda estado: lee `requests` en `abierta`/`despachando` y `dispatch_offers`.

1. `requests.status → 'despachando'`. Candidatas = `dispatch_candidates(request_id)` reescrita: verificadas, zona de la dirección, `pro_services` activo para el servicio, bloque de disponibilidad que cubre `requested_at + duration_min`, sin job que solape, orden: preferida primero, luego rating desc y respuesta asc, con la misma rotación de nuevas del catálogo.
2. Inserta `dispatch_offers (rank, wave = 'libre', expires_at = now + 5 min)` y manda plantilla a la pro con servicio, día, hora, sector, precio y nombre de pila de la clienta.
3. `answer_offer` → `si`: `insert jobs` → confirmación a la clienta (2.9) y a la pro (dirección completa, notas). `no` o vencida: siguiente rank.
4. Tiempos de 2.9 por cron. Sin candidatas desde el inicio → directamente alternativas o escalado.
5. Pro acepta pero ya tiene solape (carrera): rechazo automático con mensaje a la pro; siguiente.

## 5. Cambios al modelo de datos (migración 0020)

- `requests`: `requested_at timestamptz` sustituye a `requested_date + requested_slot`; `source_ref text null`; `status` añade `cancelada_cliente` o se usa `cancelada` + evento.
- `availability_slots` → `availability_blocks (pro_id, starts_at, ends_at, source)` con exclusión de solapes por pro. Las pros declaran bloques ("mañana de 9 a 1"), no franjas.
- `jobs`: `scheduled_at not null` al crearse (= `requested_at`); `duration_min` copiado del servicio; **exclusion constraint** `(pro_id, tstzrange(scheduled_at, scheduled_at + duration_min))` para estados no cancelados. Sustituye a "máx. 2 en cola"; `en_cola` queda sin uso en belleza.
- `dispatch_offers`: `client_response` deja de ser requisito; `trg_job_insert` exige solo `response = 'si'`. Columnas se conservan por si vuelve el veto.
- `clients`: `consent_version text`, `consent_at timestamptz`, `last_name` ya existe.
- `pros`: `slug text unique`.
- `pro_payout_accounts (pro_id pk, bank text, account_type text, account_number text, holder_name text, updated_at)` — sensible, RLS staff + service_role. Lo captura el bot de la pro.
- `services.reference_price` → pasa a ser **el precio** (`price`); se renombra cuando se cierre la tabla con las 5 pros.
- `zones`: `city text not null` (Santo Domingo · Santiago de los Caballeros), `slug`.
- `settings`: los de la sección 1. `dispatch_sameday_*` y `dispatch_future_*` se sustituyen por los tres `dispatch_*_min`.
- `categories`: nada nuevo; el bot lee `active` y `legal_hold` (el bot de la pro también debe hacerlo).
- Vistas: `dispatch_candidates(request_id)` y `alternative_slots(request_id)` reescritas sobre bloques y `requested_at`. Nueva `available_starts(zone_id, service_id, date)` para la rejilla y el catálogo.

## 6. Plantillas de WhatsApp a aprobar en Meta

Necesarias para iniciar conversación fuera de la ventana de 24 h. Nombre · variables.

| Plantilla | Línea | Variables |
|---|---|---|
| `oferta_pro` | Pros | servicio, día, hora, sector, precio, nombre clienta · botones Sí / No |
| `confirmacion_pro` | Pros | servicio, día, hora, dirección, notas |
| `cancelacion_pro` | Pros | día, hora |
| `franjas_hoy` | Pros | — (botones: Mañana / Tarde / Hoy no) → el bot pide horas concretas |
| `confirmacion_cliente` | Clientes | nombre pro, rating, día, hora, servicio, precio (con imagen) |
| `seguimos_buscando` | Clientes | — |
| `alternativas` | Clientes | hasta 3 horas |
| `recordatorio_cita` | Clientes | nombre pro, hora, servicio |
| `trabajo_terminado` | Clientes | nombre pro (con imagen) · botones 1–5 |
| `recordatorio_rating` | Clientes | nombre pro |
| `zona_abierta` | Clientes | sector, categoría (para las que pidieron aviso) |

## 7. Plan de construcción (en orden; cada hito se prueba solo)

1. **Saneamiento previo** (medio día): repair 0000 y 0019; variables de entorno unificadas; firma del webhook; `channel_events` + dedupe; menús del bot pro desde `categories`/`zones`.
2. **Migración 0020 + seed** (1 día): sección 5, `run_local.sh` verde, catálogo de prueba con 3 pros ficticias en local.
3. **Bot cliente, pedido** (2–3 días): 2.1 a 2.8 con botones y listas; escribe `requests`. Sin despacho aún: el equipo confirma a mano para probar el flujo con clientas reales de la red. **Hecho 22 dic 2026** (`lib/clientes/`, migración 0021, 19 pruebas en `tests/`). Ajustes respecto al texto: la solicitud `sin_oferta` lleva `zone_id` y puede no tener dirección ni hora (0021); "Asignarme la primera disponible" se acorta a "Primera disponible" (límite de 20 caracteres de los botones); la lista de horas muestra 9 y "Más horas"; etiquetas de origen con `ref:{etiqueta}` en el primer mensaje; aviso interno por WhatsApp al equipo por cada pedido (`TEAM_ALERT_PHONE`) mientras no hay despacho; `cancelar` durante el pedido lo abandona. 2.13 (clienta conocida) solo en su forma mínima: saludo, direcciones guardadas y pedido nuevo; "Lo mismo" y "Mis citas" siguen en el hito 7.
4. **Despacho + plantillas** (2–3 días + aprobación de Meta): sección 4, `oferta_pro`, `confirmacion_cliente`. Requiere que el bot de la pro entienda sí/no (`answer_offer`) y declare bloques de disponibilidad. **Hecho 22 dic 2026** (`lib/despacho/`, `lib/pros/`, migración 0022, 21 pruebas nuevas). Ajustes respecto al texto: el despacho vive en código sin estado y lo mueve un tick por minuto (`/api/dispatch/tick`, llamado por pg_cron + pg_net con secretos en Vault) además de cada pedido y cada respuesta de pro; una sola oferta pendiente por solicitud y una pro nunca tiene dos ofertas a la vez; la oferta va por plantilla `oferta_pro` si está aprobada y si no con botones; las alternativas van en una sola lista (horas + "Mantener mi hora" + "Cancelar pedido"); si la preferida dice no se le pregunta a la clienta y el despacho se pausa; la confirmación a la clienta va como mensaje normal con la foto de la pro (está en ventana) y `confirmacion_cliente` queda para el hito 5; la pro declara disponibilidad en texto libre ("disponible mañana 9 a 1") en lugar de franjas; la cancelación de la clienta (2.11) ya funciona sobre la cita confirmada y avisa a la pro. Plantillas en `claude/confia-plantillas-meta.md`.
5. **Relay y cierre** (2–3 días): 2.10 a 2.12 en las dos líneas; `listo` + fotos en el bot pro; rating; propina; disputa. **Hecho 22 dic 2026** (`lib/relay/`, migración 0023, 12 pruebas nuevas). Ajustes respecto al texto: la media se reenvía descargándola de una línea y subiéndola a la otra; las fotos de la pro no se reenvían en vivo sino que se guardan como fotos del trabajo y la clienta las recibe al `listo` (URLs firmadas); el comando de la clienta para ver su cita es `cita` (cualquier otro texto va a la pro); la propina se anota con `cuenta` → monto en texto libre (sin botones de monto); `problema` abre la disputa solo con el job cerrado y dentro de la garantía, antes del rating se avisa al equipo igual; la pro califica a la clienta y marca el pago justo después de `listo` (lista 1–5 y botones Pagó / Tardó / No pagó); la plantilla `trabajo_terminado` no hace falta porque el `listo` llega mientras la clienta está en ventana (la pro acaba de estar en su casa), queda como respaldo; `voy tarde, 3:30` no pide confirmación a la clienta. Sin disputa de la pro en v0 (`disputes.opened_by = 'pro'` existe en el esquema).
6. **Catálogo y perfil** (2–3 días): sección 3. Se puede hacer en paralelo con 3–5; solo necesita 0020 y portafolios aprobados. **Hecho 22 dic 2026** (`lib/catalogo/`, `app/pros`, `app/pro/[slug]`, migración 0024, 6 pruebas nuevas). Ajustes respecto al texto: las páginas viven en el mismo despliegue de Vercel que el webhook (`CATALOG_BASE_URL` apunta a él); `servicio` y `zona` van por slug; el bot pasa el slug del servicio en el enlace; la disponibilidad de la tarjeta toma la primera hora de cada uno de los próximos dos días con hueco (`catalog_next_starts`); el perfil lleva un botón Pedir por servicio (el deep link necesita el nombre del servicio); las reseñas se publican solo con `ratings.comment_status = 'aprobada'` (lo marca el equipo) y sin nombre de la clienta; `/pros` sin parámetros muestra un selector de servicio y sector; selector de 7 días en la cabecera; la zona de la pro es una sola (`pros.zone_id`), el perfil la muestra con su ciudad.
7. **Clienta conocida y recordatorios** (1 día): 2.13, `recordatorio_cita`, `recordatorio_rating`. **Hecho 22 dic 2026** (`lib/recordatorios/`, migración 0025, 7 pruebas nuevas). Ajustes respecto al texto: el saludo de la clienta conocida trae dos botones, *Lo mismo de antes* y *Otro servicio*; "Mis citas" se omite en v0 porque solo hay una cita a la vez por clienta y con una abierta el bot ya entra en ella (`cita`). "Lo mismo" toma la última cita cerrada (`client_last_order`): servicio, sector, dirección y la pro solo con rating 4–5 y aún verificada; salta a día y hora y el pedido lleva `source_ref = repeat`. Nuevo, fuera del texto original: la pro escribe `en camino` y `llegué` y la clienta lo recibe en palabras (sin mapa ni ubicación en vivo: no hay app de la pro y seguir la ruta sería supervisar); `jobs.on_way_at` / `arrived_at` miden puntualidad. Recordatorio de cita a las dos líneas 2 h antes (antes de las 7:30 am → la víspera 7:30 pm; sin recordatorio si se reservó después de esa hora); recordatorio de rating 12 h tras `listo`. Ambos dentro del tick del despacho, con plantilla cuando está configurada. `zona_abierta` queda pendiente: todavía no hay zonas que abrir.

Hitos 3 y 6 producen algo mostrable a Victor y a las primeras pros. El primer trabajo real de origen frío debería ser posible al cerrar el hito 5.

## 8. Pendiente de decidir (bloquea datos, no diseño)

- Sectores de arranque en Santiago y Santo Domingo, y si las dos ciudades abren a la vez.
- Último inicio: 6:30 pm o 7:00 pm.
- Segundo número: ya existe o hay que gestionarlo.
- Tabla de precios: con las 5 primeras pros.
- Texto del consentimiento y link a términos (abogado).
- `catalog_min_pros` = 3 y `late_cancel_hours` = 2: confirmar.
