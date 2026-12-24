/**
 * Autogestión de guías Shalom (G-06): clave de recojo (flujo real
 * `self-management/actualiza-clave`), retención, liberación y cambio de
 * destino. El PIN generado por FUSE jamás incumple la regla de 4 dígitos.
 */
import { Logger } from '@nestjs/common';
import { PickupCodeContext } from '../../ports/shipping.port';
import { ShalomHttpClient } from './shalom-http.client';
import { isValidShalomPin } from './shalom-portal-rules';

/**
 * Cambia la clave de recojo de 4 dígitos de una guía Shalom.
 *
 * El endpoint que existía antes (`POST /shipments/pickup-code`) ya no está
 * en el portal (devolvía 404 y el botón «Registrar clave» fallaba siempre).
 * El flujo REAL documentado en el bundle del portal es
 * `self-management/actualiza-clave`:
 *
 *   1. `orden/validar` — con un destino deliberadamente inválido el portal
 *      responde «Datos inválidos» PERO trae en `data.data` los datos
 *      canónicos de la orden (`idos`, remitente, agencias, teléfonos y fecha
 *      de emisión). Esa respuesta es la única fuente fiable de esos valores.
 *   2. `orden/validar` otra vez con los canónicos → devuelve el OSE id.
 *   3. `clave/actualizar` → guarda la clave en Shalom.
 *
 * Sin OTP ni reCAPTCHA: esos pasos solo existen en el flujo público
 * (`/actualizaclave/validar` de shalom.com.pe) para clientes externos.
 * Cualquier fallo devuelve `false` sin tocar nada (la llamante decide).
 */
export async function updateShalomPickupCode(
  httpClient: ShalomHttpClient,
  logger: Logger,
  guideNumber: string,
  securityCode: string,
  newPin: string,
  context?: PickupCodeContext,
): Promise<boolean> {
  // Regla de PIN: jamás se envía al portal un PIN que la incumple
  if (!isValidShalomPin(newPin)) {
    logger.error(
      '[SHALOM] PIN de recojo rechazado (no cumple la regla: 4 dígitos, no todos iguales, no consecutivos, no año 1900-2100).',
    );
    return false;
  }

  const base = '/self-management/actualiza-clave';
  const digits = (value?: string | null): string => String(value ?? '').replace(/\D/g, '');

  try {
    const probe = {
      guia: guideNumber,
      codigo: securityCode,
      remitente: digits(context?.remitenteDocument),
      remitente_telefono: digits(context?.remitentePhone),
      destinatario: digits(context?.destinatarioDocument),
      destinatario_telefono: digits(context?.destinatarioPhone),
      fecha:
        String(context?.emissionDate ?? '').trim() ||
        // Sin fecha conocida se manda la de hoy SOLO para que el portal
        // responda con el eco canónico (una fecha vacía corta el flujo en
        // «Ingrese una fecha» sin devolver datos). El valor canónico que
        // llega después reemplaza a este.
        new Date().toISOString().slice(0, 10),
      origen: 0,
      // Destino inexistente a propósito: obliga al portal a devolver el eco
      // canónico en lugar de un error de campo sin datos.
      destino: 999999,
    };

    const first = await httpClient.post<any>(`${base}/orden/validar`, probe);
    const inner = first?.data?.data;

    let payload = probe;
    let idose: number | null = null;

    if (typeof inner === 'number' && inner > 0) {
      idose = inner;
    } else if (inner && typeof inner === 'object' && Number(inner.idos) > 0) {
      payload = {
        guia: guideNumber,
        codigo: securityCode,
        remitente: String(inner.remitente ?? ''),
        remitente_telefono: String(inner.telefono_remitente ?? ''),
        destinatario: String(inner.destinatario ?? ''),
        destinatario_telefono: String(inner.telefono_destinatario ?? ''),
        fecha: String(inner.fecha ?? '').slice(0, 10),
        origen: Number(inner.origen),
        destino: Number(inner.destino),
      };
      const second = await httpClient.post<any>(`${base}/orden/validar`, payload);
      const secondInner = second?.data?.data;
      idose =
        typeof secondInner === 'number' && secondInner > 0
          ? Number(secondInner)
          : Number(inner.idos);
    }

    if (!idose || !Number.isFinite(idose)) {
      logger.error(
        `[SHALOM] Actualización de clave cancelada: el portal no devolvió el OSE id de la guía ${guideNumber} (${String(first?.message || 'sin datos canónicos')}).`,
      );
      return false;
    }

    const saved = await httpClient.post<any>(`${base}/clave/actualizar`, {
      idose,
      ...payload,
      clave: newPin,
    });

    if (saved?.success !== true) {
      logger.error(
        `[SHALOM] El portal rechazó la nueva clave de la guía ${guideNumber}: ${String(saved?.message || saved?.error || 'respuesta sin success')}.`,
      );
      return false;
    }

    logger.log(`[SHALOM] Clave de recojo actualizada en Shalom para la guía ${guideNumber}.`);
    return true;
  } catch (err: any) {
    logger.error(`[SHALOM] Error cambiando PIN recojo: ${err.message}`);
    return false;
  }
}

export async function holdShalomShipment(
  httpClient: ShalomHttpClient,
  logger: Logger,
  guideNumber: string,
  securityCode: string,
): Promise<boolean> {
  try {
    const response = await httpClient.post<any>('/shipments/self-management', {
      guia: guideNumber,
      codigo: securityCode,
      tipo: 'retencion_entrega',
    });
    return !!response?.success;
  } catch (err: any) {
    logger.error(`[SHALOM] Error reteniendo entrega: ${err.message}`);
    return false;
  }
}

export async function releaseShalomShipment(
  httpClient: ShalomHttpClient,
  logger: Logger,
  guideNumber: string,
  securityCode: string,
): Promise<boolean> {
  try {
    const response = await httpClient.post<any>('/shipments/self-management', {
      guia: guideNumber,
      codigo: securityCode,
      tipo: 'liberacion_carga',
    });
    return !!response?.success;
  } catch (err: any) {
    logger.error(`[SHALOM] Error liberando carga: ${err.message}`);
    return false;
  }
}

export async function changeShalomDestination(
  httpClient: ShalomHttpClient,
  logger: Logger,
  guideNumber: string,
  securityCode: string,
  newDestinationAgencyId: number,
): Promise<boolean> {
  try {
    const response = await httpClient.post<any>('/shipments/self-management', {
      guia: guideNumber,
      codigo: securityCode,
      tipo: 'cambio_destino',
      nuevo_destino_id: newDestinationAgencyId,
    });
    return !!response?.success;
  } catch (err: any) {
    logger.error(`[SHALOM] Error cambiando destino: ${err.message}`);
    return false;
  }
}
