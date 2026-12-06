# Evidencia de tiempos (medida 2026-11-24)

> Todas las cifras de esta tabla son **medidas observadas**, no estimadas.
> Nada de lo que no se pudo medir se inventa: lo que falta queda como **plan de
> medición** al final del documento.

## Tabla

| Qué se midió | Cómo | n | Resultado |
| --- | --- | --- | --- |
| `GET /api/sales/orders` (lista completa de pedidos) | `curl -w '%{time_total}'` contra `http://localhost:3010` con sesión local, 1 calentamiento + 15 mediciones | 15 | **mediana 11,6 ms** · promedio 12,4 ms · mín 10,2 ms · máx 21,0 ms |
| `GET /api/sales/orders` (peso de la respuesta) | misma llamada: HTTP 200 · `size_download` | 1 | 145.785 bytes · 110 pedidos (`received 1`, `completed 109`) · 10,4 ms en esa muestra |
| `GET /api/health` | `curl -w '%{time_total}'` | 1 | 6,0 ms (HTTP 200) |
| Arranque del API (Nest) | `/tmp/fuse_api.log` — `[NestApplication] Nest application successfully started +138ms` (24/11/2026, 18:57:38) | 1 | **138 ms** de inicialización |
| Ciclo de fondo de stock (cron 5 min) | `/tmp/fuse_api_t20.log` (23/11/2026) — `[STOCK CRON] Ciclo completado en …ms. Evaluadas: 220` | 5 | 3578 · 3594 · 3830 · 3836 · 4030 ms → **mediana 3830 ms** |
| Emisión de un documento en BSale | — | — | **No medido**: medirlo exige un POST real a `POST /v1/documents.json` (ver plan) |

### Cómo reproducir la medida de `GET /api/sales/orders`

```bash
# 1) sesión local (credenciales de prueba del repo, nunca secretos de entorno)
COOKIE=$(curl -s -D - -o /dev/null -X POST http://localhost:3010/api/auth/login \
  -H 'Content-Type: application/json' \
  -d '{"email":"<usuario de prueba>","password":"<clave de prueba>"}' \
  | tr -d '\r' | awk 'BEGIN{IGNORECASE=1} /^set-cookie:/{sub(/^set-cookie: /,"");print}' \
  | cut -d';' -f1 | head -1)
# 2) 15 muestras de latencia (calentamiento previo recomendado)
for i in $(seq 1 15); do
  curl -s -o /dev/null -H "Cookie: $COOKIE" -w '%{time_total}\n' \
    http://localhost:3010/api/sales/orders
done
# 3) mediana = valor central de las 15 muestras (en ms = tiempo × 1000)
```

## Plan de medición de UNA emisión en BSale (pendiente — 10 líneas)

1. **Objetivo**: duración de `processOrder` (fase 1 → POST → `COMPLETED`) de un pedido real.
2. **Entorno**: solo la instancia DEMO (`BSALE_ACCESS_TOKEN` de sandbox, doc 88); nunca producción.
3. **Requisito previo**: exactamente un pedido emisible en el journal (sin `bsaleDocumentId`).
4. **Instrumentación**: añadir marca de inicio junto al `[EMIT]` existente (el fin ya se loguea: `[EMIT] ✓ … emitida en BSale`).
5. **Ejecución**: disparar `POST /api/sales/emit-pending` en ventana controlada y anotar hora inicial/final.
6. **Repetición**: n ≥ 5 corridas con pedidos distintos para obtener mediana, mín y máx.
7. **Desglose** a reportar por fase: descubrimiento de perfil, lookup/alta de cliente, `POST /documents.json`.
8. **Extracción**: `grep '\[EMIT\]' /tmp/fuse_api.log` y parseo de las horas (segundos de precisión).
9. **Nunca** medir contra producción con pedidos reales pendientes (crearía documentos reales).
10. **Publicar** los resultados en esta misma tabla cuando exista la primera medición.
