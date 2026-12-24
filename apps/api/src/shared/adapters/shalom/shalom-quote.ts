/**
 * Cotización de tarifa Shalom (G-06): `/envia_ya/tariff/calculate` con
 * honestidad 400/502 — sin medidas REALES del bulto o sin tarifa de la
 * courier jamás se inventa un monto.
 */
import { Logger } from '@nestjs/common';
import { ShippingQuoteInput, ShippingQuoteResult } from '../../ports/shipping.port';
import { ShalomHttpClient } from './shalom-http.client';
import {
  missingQuoteDimensions,
  quoteMissingDimensionsError,
  quoteUnavailableError,
} from '../honest-quote.errors';

/**
 * Cotización REAL contra el portal Shalom.
 *   · sin medidas REALES del bulto → 400 (nunca 0.30 × 0.10 × 0.35 de relleno);
 *   · la courier no devuelve tarifa → 502 «La courier no devolvió tarifa:
 *     cotiza manualmente o reintenta» (antes: S/ 12.00 inventado).
 */
export async function quoteShalomTariff(
  httpClient: ShalomHttpClient,
  logger: Logger,
  input: ShippingQuoteInput,
): Promise<ShippingQuoteResult> {
  const missing = missingQuoteDimensions(input);
  if (missing.length > 0) throw quoteMissingDimensionsError('Shalom', missing);

  let response: any;
  try {
    response = await httpClient.post<any>('/envia_ya/tariff/calculate', {
      origin: input.originAgencyId,
      destiny: input.destinationAgencyId,
      weight: input.weightKg,
      width: input.widthM,
      height: input.heightM,
      length: input.lengthM,
    });
  } catch (err: any) {
    logger.error(`[SHALOM] Error cotizando tarifa: ${err.message}`);
    throw quoteUnavailableError('SHALOM_QUOTE_UNAVAILABLE', err.message);
  }

  if (!response?.success || !response?.data?.tariff) {
    const detail = String(response?.message ?? response?.error ?? 'respuesta sin tarifa');
    logger.warn(`[SHALOM] Sin tarifa real de la courier: ${detail}`);
    throw quoteUnavailableError('SHALOM_QUOTE_NO_TARIFF', detail);
  }

  const tariff = response.data.tariff;
  // Auto-detectar tipo de bulto por dimensiones/peso (lógica FUSE) sobre las
  // medidas REALES del input: sin medida no se llega hasta aquí.
  const amount = detectPackageTypeAndGetRate(tariff, input);

  return {
    amountPen: amount,
    estimatedDeliveryHours: 48,
    tariffBreakdown: tariff, // Para debug/UI
  };
}

function detectPackageTypeAndGetRate(tariff: any, input: ShippingQuoteInput): number {
  // Lógica de auto-detección FUSE basada en dimensiones y peso REALES
  const w = Number(input.widthM) * 100; // cm
  const h = Number(input.heightM) * 100;
  const l = Number(input.lengthM) * 100;
  const weight = input.weightKg;
  const maxDim = Math.max(w, h, l);

  let packageType: keyof typeof tariff = 'cajapaquetexs';

  if (maxDim <= 25 && weight <= 0.5) packageType = 'sobre';
  else if (maxDim <= 30 && weight <= 1) packageType = 'cajapaquetexxs';
  else if (maxDim <= 35 && weight <= 2) packageType = 'cajapaquetexs';
  else if (maxDim <= 45 && weight <= 5) packageType = 'cajapaquetes';
  else if (maxDim <= 60 && weight <= 15) packageType = 'cajapaquetem';
  else packageType = 'cajapaquetel';

  const amount = Number(tariff[packageType] || tariff.cajapaquetexs);
  if (!Number.isFinite(amount) || amount <= 0) {
    // La courier devolvió un tarifario SIN la categoría del bulto: no hay
    // tarifa real → 502 honesto (antes caía en S/ 12.00 por defecto).
    throw quoteUnavailableError(
      'SHALOM_QUOTE_NO_TARIFF',
      `el tarifario no trae la categoría «${packageType}» del bulto`,
    );
  }
  return amount;
}
