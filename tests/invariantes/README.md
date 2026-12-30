# tests/invariantes — pruebas de las invariantes de INVARIANTES.md

Cada archivo de este directorio prueba una promesa de la tabla de `INVARIANTES.md`
(la lista PROPUESTA pendiente de corrección del usuario).

## Cómo se ejecutan

```bash
bash .adversarial/gate.sh invariantes     # = node --test 'tests/invariantes/**/*.test.ts'
```

Son tests `node:test` (`node --test`) sin dependencias de npm: o leen el fuente
con `readFileSync` (misma técnica que `apps/web/.../hooks-order.test.ts` y
`naysha-invariants.test.ts`) o ejercitan lógica pura. Así corren en cualquier
máquina, sin `node_modules`, sin Docker y sin red.

## Convenciones

- Un test que reproduce un fallo real queda **fallando** hasta que el arreglo
  llegue: no se debilita nunca (sin `skip`, sin borrar aserciones, sin cambiar
  valores esperados).
- Sabotaje: cada regla crítica se verifica metiendo la violación a propósito en
  una **copia scratch del archivo, fuera del worktree** (nunca en la aplicación)
  y comprobando que el test la detecta; después se descarta la copia.
- Prohibido tocar código de la aplicación desde este directorio (modo atacar:
  atacar no arregla).

## Estado (pase inicial sobre bdb6abf)

Los archivos concretos de esta tabla están **pendientes de aprobación de
superficie de escritura** por el orquestador; el análisis y la evidencia de
cada regla viven en `adversarial-report.md` (raíz del repo).
