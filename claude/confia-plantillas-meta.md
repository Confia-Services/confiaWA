# Plantillas de WhatsApp — Confía

Las plantillas se crean en Meta Business Manager → WhatsApp Manager → Plantillas de mensajes, categoría **Utilidad**, idioma **Español (es)**. Hacen falta para escribirle a una pro o a una clienta fuera de la ventana de 24 h desde su último mensaje. Dentro de la ventana el bot manda mensajes normales (texto, botones, listas).

Regla de Meta que afecta al código: los parámetros del cuerpo no pueden llevar saltos de línea ni más de cuatro espacios seguidos; `sendTemplate` en `lib/whatsapp.ts` ya los limpia.

## Hito 4 — necesaria ahora

### `oferta_pro` · línea Pros

La solicitud que recibe la pro. Mientras no esté aprobada, el bot manda la misma oferta como mensaje interactivo con botones, que solo llega si la pro escribió en las últimas 24 h (por eso declarar disponibilidad cada mañana también mantiene la ventana abierta).

**Cuerpo**

```
Nueva solicitud: {{1}} · {{2}} {{3}} · {{4}} · {{5}}. Clienta: {{6}}. ¿Puedes tomarla? Responde en los próximos minutos: si no, pasa a otra profesional.
```

| Variable | Ejemplo |
|---|---|
| {{1}} servicio | Manicure |
| {{2}} día | mañana · mié 24 dic |
| {{3}} hora | 10:00 am |
| {{4}} sector | Naco |
| {{5}} precio | RD$700 |
| {{6}} nombre de la clienta | Laura |

**Botones** (respuesta rápida): `Sí` · `No`. El código manda los payloads `si` y `no`; `parseIncoming` los entrega como `replyId` y el despachador los pasa a `pro_offer_reply`, que también entiende texto libre (sí, ok, voy, dale / no, no puedo).

**Configuración**: al aprobarse, poner en Vercel `WHATSAPP_TEMPLATE_OFERTA_PRO=oferta_pro` (y `WHATSAPP_TEMPLATE_LANG=es` si el código de idioma aprobado es otro, por ejemplo `es_MX`).

## Pendientes (spec §6) — se piden al llegar su hito

| Plantilla | Línea | Hito | Variables |
|---|---|---|---|
| `confirmacion_pro` | Pros | 5 → no necesaria | servicio, día, hora, dirección, notas. La pro acaba de responder la oferta: está en ventana y la confirmación va como mensaje normal. |
| `cancelacion_pro` | Pros | 5 | día, hora. Hoy el aviso de cancelación va como texto normal (la pro acaba de responder la oferta, así que suele estar en ventana). |
| `franjas_hoy` | Pros | 5 | — · botones Mañana / Tarde / Hoy no |
| `confirmacion_cliente` | Clientes | 5 | nombre pro, rating, día, hora, servicio, precio · con imagen. En el hito 4 la confirmación va como mensaje normal: la clienta acaba de pedir, está en ventana. |
| `seguimos_buscando` | Clientes | 5 | — |
| `alternativas` | Clientes | 5 | hasta 3 horas |
| `recordatorio_cita` | Clientes | 7 | nombre pro, hora, servicio |
| `trabajo_terminado` | Clientes | 5 → respaldo | nombre pro · con imagen · botones 1–5. En el hito 5 el aviso va como mensaje normal (fotos + lista 1–5): la clienta está en ventana porque la pro acaba de estar en su casa. Solo haría falta si el `listo` llega más de 24 h después del último mensaje de la clienta. |
| `recordatorio_rating` | Clientes | 7 | nombre pro |
| `zona_abierta` | Clientes | 7 | sector, categoría |
