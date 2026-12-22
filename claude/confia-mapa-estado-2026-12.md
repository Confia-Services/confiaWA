# Confía · mapa de estado — qué tenemos y qué falta (21 dic 2026)

Fuentes: repo `Confia-Services/confiaWA` (main = `3afd49d`), base `confia-prod` (ref `mymhxetdaabalragmyso`, consultada en vivo), `CLAUDE.md` §5–§5b, `claude/confia-data-map-v2.md`, `claude/confia-db-README.md`.

## 0. Resumen

- **Base de datos: ~95 % del v0 construido.** 30 tablas, 8 vistas, 20+ funciones con reglas de negocio, RLS, 6 crons activos y sanos. Cubre pro **y** cliente. Es la pieza más avanzada.
- **Bot de la pro: ~15 %.** Registro básico de 6 campos por WhatsApp (servicio, especialidad, precio, nombre, zona, cédula). Nada de verificación, franjas, despacho, relay ni cierre. 1 pro de prueba registrada (27 nov).
- **Lado del cliente: 0 % de código.** La base lo soporta todo (clientes, direcciones, solicitudes, ofertas, tarjeta, veto, relay, rating, propina, disputa), pero no existe ni el número "Confía Clientes" ni una línea de código que lo atienda. La opción 2 del menú responde "próximamente".
- **Ops / staff: 0 % de herramienta.** Las vistas para el equipo existen (`verification_checklist`, `qc_due`, `signals`); la operación se haría desde Supabase Studio.
- **Tres contradicciones de documentación** que hay que cerrar antes de seguir construyendo: stack (n8n vs Next.js), número de líneas (una vs dos) y qué pide el onboarding.

## 1. Inventario por capa

| Capa | Qué existe | Estado | Dónde |
|---|---|---|---|
| Repo | Un solo repo `confiaWA` con historia de `confia` fusionada (PR #1 mergeado). `.gitignore`, `.env.example`. | OK. `main` sin protección (proxy bloqueó la API; hacerlo a mano). Repo `confia` aún existe, pendiente de borrar. | GitHub |
| Base de datos | Esquema v2.1 completo + 0019 (`pro_categories.rate`, `specialty`). Seed: 4 zonas, 10 categorías (6 belleza, 4 hogar apagadas), 17 servicios, 18 settings. 1 staff. | Aplicado en prod. Crons corriendo (último run hoy, `succeeded` los 6). Buckets creados, 0 archivos. | `supabase/` |
| Migraciones | `0000_baseline` + 0011–0018 + 0019. `run_local.sh` reconstruye y verifica. | `schema_migrations` solo registra 0011–0018. **0000 sin `repair`, 0019 aplicada a mano sin registrar** → el próximo `supabase db push` intenta correr 0000 y falla. | `supabase/migrations/` |
| Bot pro | Next.js 15, ruta `app/api/webhook/route.ts` (~450 líneas) + `lib/whatsapp.ts` + `lib/supabase.ts`. Un número, `line='pros'` fijo. Estado en `bot_sessions`. | Desplegado (commits "Manual Redeploy" → Vercel). Flujo: menú → registro → confirmar/corregir → `pros` + `pro_categories`. | `app/`, `lib/` |
| Bot cliente | Nada. | — | — |
| WhatsApp / Meta | 1 phone ID, token, verify token. | Sin plantillas aprobadas (necesarias para escribir fuera de la ventana de 24 h: despacho a la pro, avisos al cliente). Sin segundo número. Sin verificación de firma del webhook. | Meta Business |
| Docs | `CLAUDE.md`, data map v2, DB README, PDF de investigación, certificado ONAPI. | Faltan en el repo los assets que `CLAUDE.md §11` cita: `index.html`, `confia-prototipo.pdf`, `confia-hub.html`, `confia-pro-whatsapp-demo.html`, `confia-pro-data-map.md`, `confia-pro-erd.pdf`, `confia-pro-journey.pdf`. `README.md` raíz es una línea. | `claude/` |

## 2. Mapa por flujo (CLAUDE.md §5 y §5b)

Leyenda: ✅ hecho · 🟡 parcial · ❌ nada. "DB" = reglas y tablas; "Código" = bot o script que lo ejecuta.

### Lado de la pro

| Paso §5b | DB | Código | Nota |
|---|---|---|---|
| Entrada al chat, menú | — | ✅ | Menú 1/2 en español formal ("usted"). Copy de CLAUDE.md pide tono dominicano, empresa, intermediación. |
| Categoría y servicios que ofrece | ✅ `pro_categories`, `pro_services`, check categoría | 🟡 | Guarda **1 categoría**, no servicios (`pro_services` vacía). El menú lista Masaje y Depilación, que en seed tienen `legal_hold=true` y `active=false`. |
| Especialidad y precio | 🟡 0019 añadido a `pro_categories` | ✅ | Precio por **categoría**; el modelo lo tiene por **servicio** (`pro_services.price`). §6b sigue abierta: provisional. |
| Nombre y zona | ✅ | ✅ | Menú ofrece Gazcue y Bella Vista, que están `active=false`. |
| Cédula (texto) | ✅ check 11 dígitos, unique | ✅ | Solo el número. No foto, no selfie. |
| Foto de cédula + selfie → KYC (Didit/Verifik vs JCE) | ✅ `identity_checks` | ❌ | El bot rechaza cualquier mensaje que no sea texto. Sin proveedor contratado. |
| PDF de la PGR → extraer código → confirmar en portal | ✅ `background_checks`, `valid_until`, cron `expire-pgr` | ❌ | Bucket `pgr` vacío. |
| 2 referencias → llamada del equipo | ✅ `references` | ❌ | |
| Portafolio (mín. N fotos, rostro/consentimiento) | ✅ `portfolio_items`, check rostro⇒consentimiento, bucket `portfolio` | ❌ | `portfolio_min=3` provisional. |
| Redes sociales (interno) | ✅ `social_handles` | ❌ | |
| INFOTEP opcional | ✅ `pros.infotep_verified_at` | ❌ | |
| Consentimiento 172-13 (relay, datos) | ❌ sin columna | ❌ | El abogado lo pidió; no hay dónde guardar fecha/versión aceptada. |
| Estado `pendiente` + checklist | ✅ `trg_pro_status_gate`, vista `verification_checklist` | ❌ | El bot deja a la pro en `onboarding` y dice "le contactaremos". |
| Franjas libres (cada mañana / al pedido) | ✅ `availability_slots`, cron 7:00 previsto | ❌ | Cron de "¿franjas de hoy?" no programado (requiere plantilla). |
| Recibir solicitud (plantilla) y responder sí/no | ✅ `dispatch_offers`, `answer_offer()`, `parse_offer_reply`, cron `expire-offers` | ❌ | |
| Relay con el cliente (texto, audio, foto, ubicación; bloqueo de teléfonos/llamadas) | ✅ `messages`, `resolve_job_for_message()`, `relay_block_reason()` | ❌ | |
| Cola secuencial (máx. 2), `voy tarde, hora` | ✅ índice parcial + `trg_job_status_after`, `job_events` | ❌ | |
| Cierre: fotos → `listo` | ✅ `job_photos`, `trg_job_status` exige ≥1 foto, bucket `job-photos` | ❌ | |
| `perfil` (sello, rating, trabajos, respuesta) | ✅ `pro_stats`, `pro_public_profile` | ❌ | |
| Después de `DONE` | — | ❌ | Cualquier mensaje responde "su registro ya fue recibido". Fin del camino. |

### Lado del cliente

| Paso §5 | DB | Código | Nota |
|---|---|---|---|
| Número "Confía Clientes" | ✅ `wa_line = 'clientes'`, `bot_sessions` por línea | ❌ | No existe el número. El bot tiene un solo `WHATSAPP_PHONE_ID`. |
| Registro obligatorio (nombre, teléfono, dirección) | ✅ `clients`, `client_addresses` (+ `label`), `client_identities` por trigger | ❌ | |
| Pedir servicio + franja (hoy tarde, mañana, fecha) | ✅ `requests`, `request_is_sameday()`, cutoffs en `settings` | ❌ | |
| Pedir por nombre ("con Ana") | ✅ `requests.preferred_pro_id` | ❌ | |
| Despacho uno a uno por ranking | ✅ `dispatch_candidates()`, olas `libre`/`con_cola`/`manual` | ❌ | Es el orquestador central: no hay script que inserte ofertas ni avance el rank. |
| Esperas ("seguimos buscando", alternativas, escalar al equipo) | ✅ `settings.dispatch_*`, `alternative_slots()` | ❌ | |
| Tarjeta de la pro y veto del cliente | ✅ vista `pro_card`, `answer_offer_client()`, `trg_job_insert` exige ambos síes | ❌ | |
| Confirmar hora exacta por relay | ✅ `jobs.scheduled_at` | ❌ | |
| Relay (mismo que arriba) | ✅ | ❌ | |
| Calificar 1–5 + comentario, propina, pedir cuenta | ✅ `ratings`, `tips`, `trg_rating_closes`, cron `close-waiting-jobs` (24 h) | ❌ | |
| Garantía 7 días, disputa | ✅ `guarantee_until`, `disputes`, `trg_dispute` | ❌ | |
| Rating de la pro al cliente + registro de pago | ✅ `ratings pro_a_cliente`, `payment_records`, `client_stats` | ❌ | |
| Bloqueo de cliente | ✅ `clients.status`, `blocked_reason` | ❌ | |
| App/PWA del cliente | — | ❌ | `CLAUDE.md §5` dice app/PWA, `§8` y el data map dicen WhatsApp en v0. Contradicción a cerrar; el modelo soporta ambos (`channel = 'app'`). |

### Equipo / operación

| Pieza | DB | Código | Nota |
|---|---|---|---|
| Marcar referencias llamadas, PGR confirmado, portafolio aprobado | ✅ columnas `*_by`, `*_at`, `verification_events` | ❌ | Hoy: Supabase Studio a mano. Aceptable el primer mes. |
| Llamadas de QC a clientes nuevos | ✅ vista `qc_due` | ❌ | |
| Señales del gate (fríos, repetidos, pagarían) | ✅ vista `signals` | ❌ | `requests.origin` lo marca el equipo; nadie lo marca hoy. |
| Suspensión por calidad | ✅ cron `quality-suspend` | n/a | Automático. |
| Retención y borrado (172-13) | ✅ crons `scrub-messages` (180 d), `purge-deleted-pros` (30 d) | n/a | Plazo de 180 días pendiente del abogado. |

## 3. Hallazgos en el código actual (riesgos concretos)

1. **Registro duplicado silencioso.** Si el teléfono o la cédula ya existen, `insertPro` solo hace `console.error`, pero la sesión pasa a `DONE` y la pro recibe "Registro confirmado". La pro cree que está registrada y no lo está.
2. **Sin idempotencia.** No se escribe `channel_events`. Meta reintenta webhooks; un reintento se procesa dos veces (dos mensajes, dos inserts).
3. **Sin verificación de firma** (`X-Hub-Signature-256`). Cualquiera que conozca la URL puede inyectar mensajes.
4. **Solo texto.** Fotos, audios y ubicación se rechazan. Cédula, PGR, portafolio, cierre y relay dependen de medios.
5. **Menú desalineado con la configuración.** Las categorías y zonas están hardcodeadas en el código, no se leen de `categories.active` / `zones.active`. Viola la regla "categoría = configuración, no código" (§4) y lista dos categorías con `legal_hold`.
6. **Precio en el lugar equivocado.** `pro_categories.rate` (0019) vs `pro_services.price` del modelo. Hay que decidir §6b antes de que haya datos reales que migrar.
7. **Variables de entorno con dos nombres.** Código: `SUPABASE_SERVICE_KEY`, `WHATSAPP_PHONE_ID`, `WEBHOOK_VERIFY_TOKEN`. `.env.example`: `SUPABASE_SERVICE_ROLE_KEY`, `WHATSAPP_PHONE_ID_PROS/_CLIENTES`, `WHATSAPP_VERIFY_TOKEN`.
8. **Copy.** "Usted", "Le contactaremos en los próximos días": no es el tono de §5b (empresa, dominicano, intermediación). Falta consentimiento explícito antes de pedir cédula.
9. **Advisor de Supabase:** `is_staff()` es `SECURITY DEFINER` ejecutable por `authenticated`. Es intencional (lo usan las policies de staff), pero vale revisarlo cuando entre el primer staff real.

## 4. Contradicciones de documentación a cerrar primero

| Tema | CLAUDE.md dice | Realidad | Decidir |
|---|---|---|---|
| Stack del bot | §5b/§8: WhatsApp Cloud API + **n8n**; DB README: **Edge Functions** en `functions/` | **Next.js en Vercel**, código de Franco | Elegir uno y escribirlo en §8. Recomendación: quedarse con Next.js (ya desplegado, TypeScript, mismo repo). |
| Líneas de WhatsApp | §5: dos números (Pros y Clientes) | Un número; el bot mezcla pro y cliente en el mismo menú | El relay está diseñado para dos. Con uno, hace falta distinguir rol por `bot_sessions.party_type` y plantillas distintas. |
| Lado del cliente | §5: app/PWA; §8 y data map: WhatsApp en v0 | Nada | Confirmar WhatsApp en v0 (es lo que la DB asume). |
| Onboarding | §5b: cédula+selfie → KYC → categorías → PGR → referencias → portafolio → redes → INFOTEP → zona | Bot: servicio → especialidad → precio → nombre → zona → cédula texto | Decidir si el bot actual es un "pre-registro" (captura de leads) o el onboarding real. Si es pre-registro, nombrarlo así en el copy y en `pros.status`. |

## 5. Lo que falta, en el orden que desbloquea el primer trabajo real

**Bloque A — decisiones (sin código, 1 sesión con Victor)**
1. Stack: Next.js. Una o dos líneas. Cliente por WhatsApp en v0.
2. Qué pide el onboarding v0 de verdad y en qué orden (puede ser más corto que §5b si el equipo hace KYC manual el primer mes).
3. §6b: quién fija precio y dónde se guarda (`pro_services.price` o `services.reference_price`).
4. Lista de categorías del menú (sin `legal_hold`) y zonas activas (solo Naco–Piantini).

**Bloque B — saneamiento (medio día)**
5. `supabase migration repair --status applied 0000` y registrar 0019 (`repair --status applied 20261126000000`).
6. Alinear nombres de variables de entorno (código ↔ `.env.example`).
7. Firma del webhook + escribir `channel_events` y deduplicar.
8. Arreglar el duplicado silencioso (teléfono/cédula ya registrados → mensaje claro).
9. Menú desde `categories`/`zones` activas, no hardcodeado.
10. Proteger `main`; borrar repo `confia`; recuperar los assets de §11 al repo.

**Bloque C — pro, completar onboarding (la mitad del trabajo pendiente del lado pro)**
11. Recibir medios (imagen, documento): descargar de Meta, subir a buckets `kyc`/`pgr`/`portfolio`.
12. Cédula + selfie → `identity_checks` (manual del equipo el primer mes; Didit/Verifik después).
13. PGR: PDF → código → `background_checks` pendiente → equipo confirma en Studio.
14. Referencias (2) → `references`. Portafolio (≥3 fotos, pregunta de rostro/consentimiento) → `portfolio_items`.
15. Redes, INFOTEP, consentimiento 172-13 (nueva columna/tabla).
16. Mensaje de checklist desde `verification_checklist`; estado `pendiente`; aviso al obtener el sello.

**Bloque D — cliente + despacho (el flujo completo que hoy no existe)**
17. Segundo número (o rol por sesión). Plantillas aprobadas en Meta: oferta a la pro, tarjeta al cliente, "seguimos buscando", franjas de hoy, recordatorio de cierre.
18. Registro de cliente: nombre, dirección (zona, línea, notas) → `clients`, `client_addresses`.
19. Solicitud: categoría → servicio → fecha/franja → dirección → `requests`.
20. Orquestador de despacho: `dispatch_candidates()` → insertar oferta → plantilla a la pro → `answer_offer()` → `pro_card` al cliente → `answer_offer_client()` → `jobs`. Esperas con `settings.dispatch_*` y `alternative_slots()`. Escalar al equipo.
21. Franjas: pregunta diaria 7:00 y al recibir oferta → `availability_slots`.
22. Relay bidireccional: `resolve_job_for_message()`, prefijo de nombre, medios, `relay_block_reason()`, cola (`en_cola` bloqueado, `voy tarde`).
23. Cierre: fotos → `listo` → cliente califica/propina/pide cuenta → `cerrado`. Rating pro→cliente + `payment_records`. Disputa en garantía.
24. `perfil` para la pro.

**Bloque E — operación mínima**
25. Procedimiento escrito para el equipo en Studio: confirmar PGR, marcar referencias, aprobar fotos, marcar `requests.origin`, llamadas QC (`qc_due`).
26. Rehacer `smoke.sql` (ciclo onboarding → cierre → disputa) para que las reglas de la DB queden probadas.

## 6. Decisiones abiertas de CLAUDE.md §10 que bloquean código

- §6b precios → bloquea dónde guardar precio (B6/C) y la plantilla de oferta (D20).
- Lista definitiva de categorías → bloquea el menú (B9).
- Mínimo de portafolio y regla de rostro → bloquea C14 (hoy 3 y check en DB).
- Depilación/estética y masaje → fuera del menú hasta el abogado (hoy están dentro).
- Relay y retención (abogado) → no bloquea construir, bloquea lanzar.
