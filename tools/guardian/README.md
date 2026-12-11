# Guardián de arquitectura (copia del pipeline)

Esta carpeta contiene la copia del guardián de arquitectura que usa la integración
continua de `fuse_app_web`. **No se edita aquí**: la fuente canónica vive en el
repositorio de documentación del stack.

| Archivo | Origen canónico |
|---|---|
| `guardian.py` | `.claude/skills/guardian-arquitectura/scripts/guardian.py` |
| `baseline.json` | `.claude/skills/guardian-arquitectura/baseline.json` |
| `guardian.sha256` | Huella generada al sincronizar; el pipeline la verifica |

## Sincronización

Desde la raíz del repositorio de documentación del stack:

```bash
scripts/sync-guardian.sh          # copia canónico -> pipeline y regenera la huella
scripts/sync-guardian.sh --check  # solo compara; devuelve 1 si hay diferencias
```

## Ejecución local

```bash
python3 tools/guardian/guardian.py \
  --src apps/api/src \
  --baseline tools/guardian/baseline.json \
  --fail-on error
```

Códigos de salida: `0` sin hallazgos nuevos, `1` con hallazgos nuevos y `2` con
error de uso.

## Qué bloquea y qué no

| Situación | Resultado |
|---|---|
| Hallazgo nuevo (no está en la línea base) | La integración continua falla |
| Hallazgo heredado (está en la línea base) | Se informa, no bloquea |
| Línea base sin motivo escrito | Error de uso: el guardián avisa y sale con código 2 |

La línea base congela la deuda heredada para no bloquear la entrega en curso. Cada
entrada de la línea base lleva su motivo; **subir la línea base para ocultar un
hallazgo está prohibido**: la deuda solo desaparece cuando el hallazgo se corrige.
