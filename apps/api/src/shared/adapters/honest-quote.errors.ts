/**
 * Errores honestos del COTIZADOR FUSE (regla viva «cero datos inventados»).
 *
 * Antes los adaptadores caían en tarifas y medidas de relleno (Olva S/ 8.50 ·
 * S/ 16.00, Shalom S/ 12.00, caja 0.30 × 0.10 × 0.35): precios y dimensiones
 * que NINGUNA courier devolvió y que el equipo leía como si fueran oficiales.
 *
 * Hoy, cuando la fuente real de cotización no está disponible:
 *   · falta la medida real del bulto → `400` (BadRequestException) — no se
 *     cotiza con medidas inventadas;
 *   · la courier no devuelve tarifa → `502` (BadGatewayException) con el texto
 *     VERBATIM «La courier no devolvió tarifa: cotiza manualmente o reintenta».
 *
 * Se usan las excepciones de Nest para que cualquier controlador que las
 * propague responda 400/502 sin mapeo adicional.
 */
import { BadGatewayException, BadRequestException, HttpException } from '@nestjs/common';

/** Texto VERBATIM que el equipo ve cuando no hay tarifa real. */
export const QUOTE_UNAVAILABLE_TEXT =
  'La courier no devolvió tarifa: cotiza manualmente o reintenta.';

/** 502 honesto: la courier no devolvió tarifa (nunca un precio inventado). */
export function quoteUnavailableError(code: string, detail?: string): BadGatewayException {
  return new BadGatewayException(
    `${code}: ${QUOTE_UNAVAILABLE_TEXT}${detail ? ` (${detail})` : ''}`,
  );
}

/** 400 honesto: faltan las medidas REALES del bulto (nunca medidas de relleno). */
export function quoteMissingDimensionsError(
  carrier: 'Olva' | 'Shalom',
  missing: string[],
): BadRequestException {
  return new BadRequestException(
    `${carrier.toUpperCase()}_QUOTE_DIMENSIONS_MISSING: faltan dimensiones reales del bulto ` +
      `(${missing.join(', ')}): no se cotiza con medidas inventadas.`,
  );
}

/**
 * Campos de dimensión ausentes o no positivos en la entrada del cotizador.
 * Se exigen SIEMPRE: sin medidas reales la courier calcula otro volumétrico.
 */
export function missingQuoteDimensions(input: {
  widthM?: number;
  heightM?: number;
  lengthM?: number;
}): string[] {
  return (['widthM', 'heightM', 'lengthM'] as const).filter((key) => {
    const value = Number(input?.[key]);
    return !(Number.isFinite(value) && value > 0);
  });
}

/** ¿Es ya un error honesto del cotizador? (no se reenvuelve en 502 genérico) */
export function isHonestQuoteError(err: unknown): err is HttpException {
  return err instanceof BadRequestException || err instanceof BadGatewayException;
}
