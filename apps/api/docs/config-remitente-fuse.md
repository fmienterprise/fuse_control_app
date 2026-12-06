# Config del REMITENTE real de FUSE (`FUSE_SENDER_*`)

> Regla FUSE: **cero datos inventados**. La identidad del remitente que aparece
> en los documentos de las couriers (bloque `ENVIA` de la etiqueta Olva y los
> campos `remitente_*` del save de Shalom) sale **SOLO** de estas variables de
> entorno del runtime del servidor. Si falta alguna obligatoria, la emisión se
> aborta **antes** de la primera llamada a la courier con
> `FUSE_SENDER_CONFIG_MISSING` — jamás se completa con un default.

## Claves (valores PLACEHOLDER vacíos: nunca dummies con forma real)

```bash
# Obligatorias — sin ellas NO se emite ninguna guía
FUSE_SENDER_NAME=
FUSE_SENDER_DOCUMENT=
FUSE_SENDER_PHONE=

# Opcionales — si faltan se envían vacías (nunca inventadas)
FUSE_SENDER_LAST_NAME=
FUSE_SENDER_MIDDLE_NAME=
```

| Variable | Obligatoria | Quién la recibe |
| --- | --- | --- |
| `FUSE_SENDER_NAME` | SÍ | Olva `person.first_names` · Shalom `remitente_nombre` |
| `FUSE_SENDER_DOCUMENT` | SÍ | Olva `person.document_number` (+ `document_type` derivado: 8 dígitos → DNI, si no → RUC) · Shalom `remitente_documento` |
| `FUSE_SENDER_PHONE` | SÍ | Olva `person.phone` · Shalom `remitente_telefono` |
| `FUSE_SENDER_LAST_NAME` | no | Olva `person.last_name` · Shalom `remitente_apellido_paterno` |
| `FUSE_SENDER_MIDDLE_NAME` | no | Shalom `remitente_apellido_materno` |

**No existe `FUSE_SENDER_ADDRESS`**: ninguno de los dos endpoints envía
dirección del remitente. El origen de Olva (`PUT /v1/cart/{id}/origin`) es la
**sede real del catálogo** de Olva (Sede Lurín, flete prepagado), que no es
identidad del remitente.

## Comportamiento

- Config completa → el payload de la courier lleva **exactamente** estos
  valores (los adaptadores leen el ENV directamente, no el input del caller).
- Falta alguna obligatoria (o está vacía/solo espacios) → error honesto que
  nombra las variables faltantes:
  `FUSE_SENDER_CONFIG_MISSING: Falta configurar el remitente real de FUSE (FUSE_SENDER_*): no se emiten guías con datos inventados. Faltan: …`
  - flujo `emit-guide` → HTTP 400 (`BadRequestException`), patrón de los guards
    `SHALOM_CATEGORY_NOT_ALLOWED`;
  - adaptadores Olva/Shalom → `success:false` con el mismo mensaje y
    **cero** llamadas a la courier.

Guard central: `apps/api/src/shared/config/fuse-sender-identity.ts`.

## Incidente que motivó la regla

Guía real Olva **46003610-26** (2026-11-24): los defaults de desarrollo
impresos en el documento de la courier — `ENVIA: FUSE APPAREL · RUC/DNI:
20601234567 · TELÉFONO: 969165044`. Fuentes eliminadas:
`emit-guide.flow-action.ts` (`|| '20601234567'`, `|| '969165044'`),
`shalom-shipping.adapter.ts` (`|| 'FUSE APPAREL'`),
`olva-shipping.adapter.ts` (`firstNames: 'FUSE APPAREL'`). Detalle completo en
`apps/api/docs/olva-endpoints-evidencia.json` → llave `senderIdentity`.

> Pendiente operativo: estas líneas deben reflejarse en `apps/api/.env.example`
> con los mismos valores vacíos (el agente no pudo editar ese archivo: política
> de seguridad del entorno bloquea su lectura/escritura).
>
> **Decisión del usuario (2026-11-24)** — sobre `FUSE_SENDER_*` en `.env`:
> verbatim **«CORRECTO.»** → la configuración queda **confirmada y pendiente de
> operación** (llenar las claves reales en el `.env` del servidor). Es el
> **único bloqueador humano** que queda en el proyecto (ver
> `analisis/decisiones.md` §9, entrada L9-01).
