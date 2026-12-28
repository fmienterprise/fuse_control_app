import { Injectable, Logger } from '@nestjs/common';
import {
  ShalomHttpClient,
  ShalomApiResponse,
} from '../../../shared/adapters/shalom/shalom-http.client';
import {
  describeShape,
  fetchAuthenticatedRastreaEstados,
  unwrapData,
} from '../../../shared/adapters/shalom/shalom-shipping.adapter';
import { findOseIdForGuide } from '../domain/shalom-portal-normalize';

/**
 * Consultas de LECTURA al portal Shalom para los datos que FUSE necesita
 * guardar o mostrar de una guía YA emitida:
 *
 *   · `findOseIdByGuide` → el OSE id real de una guía (para pedir el rótulo
 *     con un token fresco en `POST /rotulo/token` y descargar el PDF en
 *     `GET /rotulo/pdf/{ose_id}?token=…`);
 *   · `fetchInTransitTracking` → la lista real de envíos en tránsito
 *     (`GET /service-orders/shipments/tracking`, flujo 07 del catálogo).
 *
 * Nada de esto inventa datos: si el portal no devuelve la guía, se responde
 * `null` y la llamante lo traduce en un estado honesto. Los logs de
 * diagnóstico solo registran la FORMA de la respuesta (claves + tipos), nunca
 * valores personales, cookies ni tokens.
 *
 * La normalización pura de las respuestas vive en
 * `../domain/shalom-portal-normalize` (G-01/G-02); aquí se re-exporta para
 * que los consumidores existentes no cambien.
 */
export type {
  ShalomTrackingEvent,
  ShalomTrackingResult,
} from '../domain/shalom-portal-normalize';
export {
  findOseIdForGuide,
  normalizeShalomRastreaEstados,
  normalizeShalomTracking,
} from '../domain/shalom-portal-normalize';

/** Ventana de fechas real del portal (YYYY-MM-DD): 180 días atrás → +7. */
export function portalDateWindow(now: Date = new Date()): { from: string; to: string } {
  const fmt = (d: Date): string => d.toISOString().slice(0, 10);
  return {
    from: fmt(new Date(now.getTime() - 180 * 86_400_000)),
    to: fmt(new Date(now.getTime() + 7 * 86_400_000)),
  };
}

@Injectable()
export class ShalomPortalQueryService {
  private readonly logger = new Logger(ShalomPortalQueryService.name);

  constructor(private readonly http: ShalomHttpClient) {}

  /**
   * Lista de envíos en tránsito del portal (la misma que usa el panel del
   * portal en «Tracking»). Devuelve la respuesta cruda parseada o null.
   */
  async fetchInTransitTracking(): Promise<ShalomApiResponse<any> | null> {
    try {
      const res = await this.http.get<any>(
        '/service-orders/shipments/tracking?page=1&order_by=desc&per_page=100',
      );
      this.dbg('service-orders/shipments/tracking', res);
      return res;
    } catch (err: any) {
      this.logger.warn(`[SHALOM] Tracking no disponible: ${err.message}`);
      return null;
    }
  }

  /**
   * Historial de envíos ENTREGADOS del portal (misma forma {items, meta}).
   * Segunda fuente real del seguimiento: las guías ya entregadas no aparecen
   * en la lista «en tránsito» pero sí aquí. El portal filtra por fechas
   * (`from_date`/`to_date`, YYYY-MM-DD): se manda la ventana real del propio
   * portal (180 días) porque sin fechas devuelve la de «hoy» y sale vacía.
   */
  async fetchShipmentsHistory(): Promise<ShalomApiResponse<any> | null> {
    try {
      const { from, to } = portalDateWindow();
      const res = await this.http.get<any>(
        `/service-orders/shipments/history?page=1&per_page=100&from_date=${from}&to_date=${to}`,
      );
      this.dbg('service-orders/shipments/history', res);
      return res;
    } catch (err: any) {
      this.logger.warn(`[SHALOM] Historial no disponible: ${err.message}`);
      return null;
    }
  }

  /**
   * T26 (S22) — Estados reales por `ose_id` vía
   * `POST https://shalom.com.pe/api/v1/web/rastrea/estados` con credenciales
   * de sesión y descifrado automático de `{ encrypted: true, data }`.
   */
  async fetchRastreaEstados(oseId: number | string): Promise<any | null> {
    const res = await fetchAuthenticatedRastreaEstados(oseId, {
      httpClient: this.http,
      logger: this.logger,
    });
    if (res) {
      this.dbg('web/rastrea/estados', res);
    }
    return res;
  }

  /**
   * OSE id de una guía ya emitida, buscándola en las listas documentadas del
   * portal. Devuelve null cuando ninguna lista la contiene (nunca un id
   * aproximado: el rótulo se pide siempre con el OSE real).
   */
  async findOseIdByGuide(guideNumber: string): Promise<number | null> {
    const guide = String(guideNumber || '').trim();
    if (!guide) return null;

    const candidates: Array<{ label: string; call: () => Promise<ShalomApiResponse<any>> }> = [
      {
        label: 'voucher',
        call: () => {
          const { from, to } = portalDateWindow();
          return this.http.post<any>('/voucher', {
            page: 1,
            per_page: 100,
            date_start: from,
            date_end: to,
          });
        },
      },
      {
        label: 'tracking',
        call: () =>
          this.http.get<any>('/service-orders/shipments/tracking?page=1&order_by=desc&per_page=100'),
      },
      {
        label: 'history',
        call: () => {
          const { from, to } = portalDateWindow();
          return this.http.get<any>(
            `/service-orders/shipments/history?page=1&per_page=100&from_date=${from}&to_date=${to}`,
          );
        },
      },
      {
        label: 'tracking-shipment',
        call: () => {
          const { from, to } = portalDateWindow();
          // Histórico «legacy» del portal (POST con filtros de fecha)
          return this.http.post<any>('/tracking-shipment', {
            page: 1,
            from_date: from,
            to_date: to,
          });
        },
      },
      {
        label: 'account/orders',
        call: () => this.http.get<any>('/account/orders?page=1&per_page=100'),
      },
    ];

    for (const candidate of candidates) {
      try {
        const res = await candidate.call();
        this.dbg(candidate.label, res);
        const found = findOseIdForGuide(res?.data ?? res, guide);
        if (found !== null) {
          this.logger.log(
            `[SHALOM] OSE id ${found} resuelto para la guía ${guide} desde ${candidate.label}`,
          );
          return found;
        }
      } catch (err: any) {
        this.logger.warn(`[SHALOM] ${candidate.label} no respondió: ${err.message}`);
      }
    }
    return null;
  }

  /** Forma de la respuesta (claves + tipos) sin volcar datos personales. */
  private dbg(where: string, res: ShalomApiResponse<any> | null): void {
    this.logger.debug(
      `[SHALOM][diag] ${where} → success=${Boolean(res?.success)} data=${JSON.stringify(
        describeShape(res?.data ?? null),
      )}`,
    );
  }
}
