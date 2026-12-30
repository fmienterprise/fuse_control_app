# tests/adversarial — batería del modo `atacar`

`DIR_ADVERSARIAL` de `.adversarial/config.env`. Aquí viven los tests que deja
cada pase adversarial (modo `atacar` o `ci`).

## Cómo se ejecutan

```bash
bash .adversarial/gate.sh adversarial     # = node --test 'tests/adversarial/**/*.test.ts'
```

En CI el job `veredicto` los corre sobre una copia limpia: **un solo test
fallando bloquea el merge**. Por eso aquí solo se dejan rojos fallos reales de
gravedad alta o media; las sospechas, preguntas y dudas de baja van únicamente
en `adversarial-report.md` (raíz del repo), nunca como test rojo.

## Reglas

- Deterministas: cero red, cero servicios reales, cero dependencias de estado
  fuera de este directorio.
- Reproducción obligatoria: un fallo necesita un test que falla (ejecutado dos
  veces) o pasos ejecutados; lo demás es sospecha.
- Nunca se toca el código de la aplicación para «arreglar» un fallo: atacar no
  arregla.

## Estado (pase inicial sobre bdb6abf)

Primer pase ejecutado: ver `adversarial-report.md` en la raíz (Veredicto /
Casos probados / Fallos reproducidos / Sospechas / Sabotaje / Lo que no se
probó). Los tests de este pase están pendientes de aprobación de superficie de
escritura por el orquestador.
