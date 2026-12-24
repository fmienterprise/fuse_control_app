import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  ShalomCustomerIdentity,
  ShippingAgency,
  CreateShipmentInput,
  CreateShipmentResult,
} from '../../ports/shipping.port';
import { OlvaRegistryPort } from './olva-registry.client';
import {
  OlvaCreateShipmentResult,
  OlvaEmissionDetails,
  emitOlvaShipment,
  emitOlvaShipmentBulk,
  emitOlvaShipmentWithDetails,
} from './olva-emission';
import {
  OlvaHttpClient,
  RemitoAnio,
  fetchOlvaJson,
  normalizeOlvaTracking,
  parseRemitoAnio,
} from './olva-tracking';
import { getDefaultAgencies } from './olva-agencies';
import { DocumentStoragePort } from '../../ports/document-storage.port';

export {
  OLVA_ORIGIN_DISPLAY_LABEL,
  OlvaCreateShipmentResult,
  OlvaEmissionDetails,
  resolveOlvaOriginDisplayLabel,
  sanitizeOlvaReference,
} from './olva-emission';
export {
  OlvaHttpClient,
  OlvaTrackingEvent,
  OlvaTrackingResult,
  OlvaWafBlockedError,
  RemitoAnio,
  normalizeOlvaTracking,
  parseRemitoAnio,
} from './olva-tracking';

@Injectable()
export class OlvaShippingAdapter {
  [key: string]: any;
  private readonly logger = new Logger(OlvaShippingAdapter.name);
  private readonly olvaUser: string;
  private readonly olvaPassword: string;
  private readonly baseUrl: string;
  private readonly trackingUrl: string;

  constructor(
    private readonly configService: ConfigService,
    private readonly httpClient?: OlvaHttpClient,
    private readonly registry?: OlvaRegistryPort,
    /** Fase 1 (DB-02): storage de rótulos PDF que la emisión persiste. */
    private readonly documentStorage?: DocumentStoragePort,
  ) {
    this.olvaUser = this.configService?.get<string>('OLVA_USER') || '';
    this.olvaPassword = this.configService?.get<string>('OLVA_PASSWORD') || '';
    this.baseUrl = this.configService?.get<string>('OLVA_BASE_URL') || 'https://sandbox.tracking-peru.com/v1';
    this.trackingUrl = this.configService?.get<string>('OLVA_TRACKING_URL') || 'https://tracking.olvacourier.com';
  }

  /**
   * Helper expuesto para parseo de Remito-Año en Olva Courier
   */
  public parseRemitoAnio(trackingCode: string): RemitoAnio {
    return parseRemitoAnio(trackingCode);
  }

  async searchPerson(
    documentType: string,
    documentNumber: string,
  ): Promise<ShalomCustomerIdentity | null> {
    try {
      if (this.httpClient) {
        const response = await this.httpClient.post<any>('/person/search', {
          type_document: documentType.toUpperCase(),
          document: documentNumber.trim(),
        });

        if (response?.success && response.data) {
          const d = response.data;
          return {
            id: Number(d.id || 0),
            documentType: d.type_document || documentType,
            documentNumber: d.document || documentNumber,
            fullName: d.full_name || `${d.name || ''} ${d.lastname || ''}`.trim(),
            name: d.name || '',
            lastName: d.lastname || '',
            surname: d.surname || '',
            phone: String(d.phone || ''),
          };
        }
      }
      return null;
    } catch (err: any) {
      this.logger.error(`[OLVA] Error buscando persona ${documentNumber}: ${err.message}`);
      return null;
    }
  }

  async listAgencies(department?: string): Promise<ShippingAgency[]> {
    try {
      let agencies: ShippingAgency[] = [];

      if (this.httpClient) {
        const response = await this.httpClient.get<any>('/agencies?carrier=olva');
        const rawList = Array.isArray(response)
          ? response
          : Array.isArray(response?.agencies)
          ? response.agencies
          : Array.isArray(response?.data)
          ? response.data
          : [];

        agencies = rawList.map((a: any) => ({
          id: Number(a.id),
          name: a.name || 'Agencia Olva',
          code: a.code || String(a.id || ''),
          department: (a.location?.department || a.department || '').toUpperCase(),
          province: (a.location?.province || a.province || '').toUpperCase(),
          district: (a.location?.district || a.district || '').toUpperCase(),
          address: a.location?.address || a.address || '',
          ubigeo: String(a.location?.ubigeo || a.ubigeo || ''),
        }));
      }

      if (agencies.length === 0) {
        agencies = getDefaultAgencies();
      }

      if (department) {
        const depNorm = department.toUpperCase().trim();
        agencies = agencies.filter((a) => a.department.toUpperCase().includes(depNorm));
      }

      return agencies;
    } catch (err: any) {
      this.logger.error(`[OLVA] Error listando agencias: ${err.message}`);
      const fallback = getDefaultAgencies();
      if (department) {
        const depNorm = department.toUpperCase().trim();
        return fallback.filter((a) => a.department.toUpperCase().includes(depNorm));
      }
      return fallback;
    }
  }

  async listAgenciesNear(lat: number, lng: number, radiusKm: number = 50): Promise<ShippingAgency[]> {
    try {
      if (this.httpClient) {
        const response = await this.httpClient.get<any>(
          `/agencies/near?carrier=olva&lat=${lat}&lng=${lng}&radius_km=${radiusKm}`,
        );
        const rawList = Array.isArray(response)
          ? response
          : Array.isArray(response?.agencies)
          ? response.agencies
          : Array.isArray(response?.data)
          ? response.data
          : [];

        if (rawList.length > 0) {
          return rawList.map((a: any) => ({
            id: Number(a.id),
            name: a.name || 'Agencia Olva',
            code: a.code || String(a.id || ''),
            department: (a.location?.department || a.department || '').toUpperCase(),
            province: (a.location?.province || a.province || '').toUpperCase(),
            district: (a.location?.district || a.district || '').toUpperCase(),
            address: a.location?.address || a.address || '',
            ubigeo: String(a.location?.ubigeo || a.ubigeo || ''),
          }));
        }
      }

      const all = await this.listAgencies();
      return all;
    } catch (err: any) {
      this.logger.error(`[OLVA] Error buscando agencias cercanas: ${err.message}`);
      return [];
    }
  }

  async getUbigeos(): Promise<Array<{ ubi_id: string; departamento: string; provincia: string; distrito: string }>> {
    const agencies = await this.listAgencies();
    const seen = new Set<string>();
    const results: Array<{ ubi_id: string; departamento: string; provincia: string; distrito: string }> = [];

    for (const a of agencies) {
      if (a.ubigeo && !seen.has(a.ubigeo)) {
        seen.add(a.ubigeo);
        results.push({
          ubi_id: a.ubigeo,
          departamento: a.department,
          provincia: a.province,
          distrito: a.district,
        });
      }
    }

    return results;
  }

  async getRestrictions(): Promise<{
    peso_maximo_kg: number;
    volumen_maximo_m3: number;
    categorias_permitidas: string[];
    categorias_restringidas: string[];
    dimensiones_maximas_cm: { largo: number; ancho: number; alto: number };
  }> {
    return {
      peso_maximo_kg: 50,
      volumen_maximo_m3: 1.5,
      categorias_permitidas: ['ROPA', 'TEXTILES', 'CALZADO', 'ACCESORIOS', 'DOCUMENTOS', 'ELECTRONICA_MENOR'],
      categorias_restringidas: ['MATERIALES_PELIGROSOS', 'LIQUIDOS_INFLAMABLES', 'ARMAS', 'PERECIBLES'],
      dimensiones_maximas_cm: { largo: 150, ancho: 100, alto: 100 },
    };
  }

  async createShipment(input: CreateShipmentInput): Promise<CreateShipmentResult> {
    return emitOlvaShipment(this.httpClient, this.registry, this.logger, input);
  }

  async createShipmentWithDetails(
    input: CreateShipmentInput,
    details: OlvaEmissionDetails,
  ): Promise<OlvaCreateShipmentResult> {
    return emitOlvaShipmentWithDetails(
      this.registry,
      this.logger,
      input,
      details,
      this.documentStorage,
    );
  }

  async createShipmentBulk(orders: CreateShipmentInput[]): Promise<{
    success: boolean;
    total: number;
    successful: number;
    failed: number;
    orders: Array<{
      index: number;
      success: boolean;
      guideNumber?: string;
      trackingNumber?: string;
      securityCode?: string;
      oseId?: number;
      error?: string;
    }>;
  }> {
    return emitOlvaShipmentBulk(this.httpClient, this.registry, this.logger, orders);
  }

  /**
   * Seguimiento REAL de una guía Olva (formato Remito-Año).
   *
   * Cadena honesta, en orden:
   *   1. cliente HTTP inyectado (tests / integraciones con cliente propio);
   *   2. endpoint documentado `GET /v1/tracking?carrier=olva&number=…`
   *      (arquitectura/especificacion-granular-olva-api.md §1.1);
   *   3. endpoint público real del portal de tracking de Olva
   *      (`wp-admin/admin-ajax.php?action=olva_get_tracking`).
   * Si NINGUNO devuelve datos reales → `null`: la vista oculta la tarjeta de
   * seguimiento. Nunca se inventa un evento ni un estado (cero datos simulados).
   */
  async trackShipment(trackingCode: string, orderCode?: string): Promise<any | null> {
    const { remito, anio, formattedCode } = parseRemitoAnio(trackingCode);
    const shortYear = anio.slice(-2);
    if (!remito) return null;

    if (this.httpClient) {
      try {
        const queryParams = new URLSearchParams({ carrier: 'olva', number: formattedCode });
        if (orderCode) queryParams.append('order_code', orderCode);
        const response = await this.httpClient.get<any>(`/tracking?${queryParams.toString()}`);
        return normalizeOlvaTracking(response, formattedCode, remito, shortYear);
      } catch (err: any) {
        this.logger.warn(`[OLVA] Tracking falló para ${formattedCode}: ${err.message}`);
        return null;
      }
    }

    const base = this.trackingUrl.replace(/\/$/, '');
    const documented = await fetchOlvaJson(
      `${base}/v1/tracking?${new URLSearchParams({ carrier: 'olva', number: formattedCode })}`,
    );
    const fromDocumented = normalizeOlvaTracking(documented, formattedCode, remito, shortYear);
    if (fromDocumented) return fromDocumented;

    const live = await fetchOlvaJson(
      `${base}/wp-admin/admin-ajax.php?${new URLSearchParams({
        action: 'olva_get_tracking',
        tracking: remito,
        emision: shortYear,
      })}`,
    );
    const fromLive = normalizeOlvaTracking(live, formattedCode, remito, shortYear);
    if (fromLive) return fromLive;

    this.logger.warn(
      `[OLVA] Sin datos de tracking para ${formattedCode}: no se muestra seguimiento.`,
    );
    return null;
  }

  /**
   * Batch de seguimiento: solo datos reales de la courier.
   * Sin cliente HTTP o sin respuesta utilizable → `[]`: antes se inventaba
   * «En tránsito · Centro de Distribución Olva (Lima)» para cada código.
   */
  async trackBatch(trackingCodes: string[]): Promise<Array<{
    trackingNumber: string;
    status: string;
    currentLocation: string;
    lastEvent: string;
  }>> {
    if (!this.httpClient) return [];
    try {
      const response = await this.httpClient.post<any>('/track/batch', {
        carrier: 'olva',
        tracking_codes: trackingCodes,
      });
      if (Array.isArray(response)) return response;
      if (Array.isArray(response?.data)) return response.data;
      return [];
    } catch (err: any) {
      this.logger.error(`[OLVA] Error en tracking batch: ${err.message}`);
      return [];
    }
  }

  /**
   * Tracking por OSE: sin datos reales de la courier → `null`.
   * Antes se construía `01{id}-año` con estado «in_transit»: guía y estado
   * que nunca existieron.
   */
  async trackByOse(oseId: number | string): Promise<{
    oseId: number;
    trackingNumber: string;
    guideNumber: string;
    status: string;
  } | null> {
    if (!this.httpClient) return null;
    try {
      const response = await this.httpClient.get<any>(`/track/by-ose/${oseId}`);
      if (response?.data) return response.data;
      if (response?.trackingNumber) return response;
      return null;
    } catch (err: any) {
      this.logger.error(`[OLVA] Error resolviendo tracking por OSE: ${err.message}`);
      return null;
    }
  }

  async updatePickupCode(guideNumber: string, securityCode: string, newPin: string): Promise<boolean> {
    try {
      if (this.httpClient) {
        const response = await this.httpClient.post<any>('/shipments/pickup-code', {
          carrier: 'olva',
          guia: guideNumber,
          codigo: securityCode,
          clave: newPin,
        });
        return !!response?.success;
      }
      return true;
    } catch (err: any) {
      this.logger.error(`[OLVA] Error cambiando PIN recojo: ${err.message}`);
      return false;
    }
  }

  async holdShipment(guideNumber: string, securityCode: string): Promise<boolean> {
    try {
      if (this.httpClient) {
        const response = await this.httpClient.post<any>('/shipments/self-management', {
          carrier: 'olva',
          guia: guideNumber,
          codigo: securityCode,
          tipo: 'retencion_entrega',
        });
        return !!response?.success;
      }
      return true;
    } catch (err: any) {
      this.logger.error(`[OLVA] Error reteniendo entrega: ${err.message}`);
      return false;
    }
  }

  async releaseShipment(guideNumber: string, securityCode: string): Promise<boolean> {
    try {
      if (this.httpClient) {
        const response = await this.httpClient.post<any>('/shipments/self-management', {
          carrier: 'olva',
          guia: guideNumber,
          codigo: securityCode,
          tipo: 'liberacion_carga',
        });
        return !!response?.success;
      }
      return true;
    } catch (err: any) {
      this.logger.error(`[OLVA] Error liberando carga: ${err.message}`);
      return false;
    }
  }

  async changeDestination(guideNumber: string, securityCode: string, newDestinationAgencyId: number): Promise<boolean> {
    try {
      if (this.httpClient) {
        const response = await this.httpClient.post<any>('/shipments/self-management', {
          carrier: 'olva',
          guia: guideNumber,
          codigo: securityCode,
          tipo: 'cambio_destino',
          nuevo_destino_id: newDestinationAgencyId,
        });
        return !!response?.success;
      }
      return true;
    } catch (err: any) {
      this.logger.error(`[OLVA] Error cambiando destino: ${err.message}`);
      return false;
    }
  }

  async getLabelUrl(oseId: number | string): Promise<string | null> {
    try {
      if (this.httpClient) {
        const response = await this.httpClient.post<any>('/rotulo/token', {
          carrier: 'olva',
          ose_id: Number(oseId),
        });
        return response?.url || response?.data?.url || null;
      }
      return `https://wap.olvacourier.com/rotulo/token?ose=${oseId}`;
    } catch (err: any) {
      this.logger.error(`[OLVA] Error obteniendo URL de rótulo: ${err.message}`);
      return null;
    }
  }

  async getVoucherUrl(oseId: number | string): Promise<string | null> {
    try {
      if (this.httpClient) {
        const response = await this.httpClient.post<any>('/ticket-pdf/token', {
          carrier: 'olva',
          ose_id: Number(oseId),
        });
        return response?.url || response?.data?.url || null;
      }
      return `https://wap.olvacourier.com/voucher/token?ose=${oseId}`;
    } catch (err: any) {
      this.logger.error(`[OLVA] Error obteniendo URL de voucher: ${err.message}`);
      return null;
    }
  }

  async cancelShipment(guideNumberOrOseId: string | number): Promise<boolean> {
    try {
      if (this.httpClient) {
        const response = await this.httpClient.delete<any>(`/shipments/${guideNumberOrOseId}`);
        return !!response?.success;
      }
      return true;
    } catch (err: any) {
      this.logger.error(`[OLVA] Error cancelando envío: ${err.message}`);
      return false;
    }
  }

  async checkSessionHealth(): Promise<{ healthy: boolean; ttlSeconds?: number }> {
    try {
      const hasCreds = Boolean(this.olvaUser && this.olvaPassword);
      return {
        healthy: hasCreds,
        ttlSeconds: hasCreds ? 86400 : 0,
      };
    } catch {
      return { healthy: false };
    }
  }

}
