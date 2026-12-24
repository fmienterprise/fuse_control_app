import { Injectable, Logger } from '@nestjs/common';
import {
  IShippingPort,
  PickupCodeContext,
  ShalomCustomerIdentity,
  ShippingAgency,
  ShippingQuoteInput,
  ShippingQuoteResult,
  CreateShipmentInput,
  CreateShipmentResult,
} from '../../ports/shipping.port';
import { ShalomHttpClient } from './shalom-http.client';
import {
  emitShalomShipment,
  emitShalomShipmentBulk,
  getShalomAgencyRestrictions,
  getShalomProductCatalog,
} from './shalom-emission';
import { quoteShalomTariff } from './shalom-quote';
import { fetchAuthenticatedRastreaEstados, trackShalomByOse } from './shalom-rastrea';
import {
  changeShalomDestination,
  holdShalomShipment,
  releaseShalomShipment,
  updateShalomPickupCode,
} from './shalom-self-management';

export { ShalomHttpClient, ShalomApiResponse, ShalomSession } from './shalom-http.client';
export {
  SHALOM_DEFAULT_SWORN_DECLARATION,
  generateShalomPin,
  isValidShalomPin,
  normalizePeruMobilePhone,
  resolveShalomSwornDeclaration,
} from './shalom-portal-rules';
export { describeShape, findFieldBy, unwrapData } from './shalom-response';
export {
  decryptShalomRastreaPayload,
  fetchAuthenticatedRastreaEstados,
  unwrapRastreaResponse,
} from './shalom-rastrea';
export {
  SHALOM_PACKAGE,
  ShalomCatalogProduct,
  ShalomCategoryLimits,
  ShalomPackage,
  ShalomProductSelection,
  ShalomSelectionContext,
  allowedCategoryIds,
  checkAgencyPackageRestriction,
  containsPackage,
  extractProductList,
  formatLimits,
  orientPackageToLimits,
  parseShalomMeasurements,
  selectShalomProduct,
} from './shalom-category';

@Injectable()
export class ShalomShippingAdapter implements IShippingPort {
  private readonly logger = new Logger(ShalomShippingAdapter.name);

  constructor(private readonly httpClient: ShalomHttpClient) {}

  async searchPerson(
    documentType: string,
    documentNumber: string,
  ): Promise<ShalomCustomerIdentity | null> {
    try {
      const response = await this.httpClient.post<any>('/person/search', {
        type_document: documentType.toUpperCase(),
        document: documentNumber.trim(),
      });

      if (!response.success || !response.data) {
        this.logger.warn(`[SHALOM] Persona no encontrada: ${documentNumber}`);
        return null;
      }

      const d = response.data;
      return {
        id: Number(d.id),
        documentType: d.type_document,
        documentNumber: d.document,
        fullName: d.full_name || `${d.name} ${d.lastname} ${d.surname}`.trim(),
        name: d.name,
        lastName: d.lastname,
        surname: d.surname,
        phone: String(d.phone || ''),
      };
    } catch (err: any) {
      this.logger.error(`[SHALOM] Error buscando persona ${documentNumber}: ${err.message}`);
      return null;
    }
  }

  async listAgencies(department?: string): Promise<ShippingAgency[]> {
    try {
      const response = await this.httpClient.get<any[]>('/agencies');
      
      if (!response.success || !Array.isArray(response.data)) {
        this.logger.warn('[SHALOM] Respuesta inválida al listar agencias');
        return [];
      }

      let agencies: ShippingAgency[] = response.data.map((a: any) => ({
        id: Number(a.ter_id),
        name: a.ter_nombre || a.zona || 'Agencia Shalom',
        code: a.ter_abrebiatura || '',
        department: a.departamento || '',
        province: a.provincia || '',
        district: a.distrito || '',
        address: a.direccion || '',
        ubigeo: String(a.ubi_id || ''),
      }));

      if (department) {
        const depNorm = department.toUpperCase().trim();
        agencies = agencies.filter((a) => a.department.toUpperCase().includes(depNorm));
      }

      return agencies;
    } catch (err: any) {
      this.logger.error(`[SHALOM] Error listando agencias: ${err.message}`);
      return [];
    }
  }

  async listAgenciesNear(lat: number, lng: number, radiusKm: number = 50): Promise<ShippingAgency[]> {
    try {
      const response = await this.httpClient.get<any[]>(`/agencies/near?lat=${lat}&lng=${lng}&radius_km=${radiusKm}`);
      
      if (!response.success || !Array.isArray(response.data)) {
        return [];
      }

      return response.data.map((a: any) => ({
        id: Number(a.ter_id),
        name: a.ter_nombre || 'Agencia Shalom',
        code: '',
        department: a.departamento || '',
        province: '',
        district: '',
        address: a.direccion || '',
        ubigeo: '',
      }));
    } catch (err: any) {
      this.logger.error(`[SHALOM] Error buscando agencias cercanas: ${err.message}`);
      return [];
    }
  }

  async getUbigeos(): Promise<Array<{ ubi_id: string; departamento: string; provincia: string; distrito: string }>> {
    try {
      const response = await this.httpClient.get<any[]>('/ubigeos');
      if (!response.success || !Array.isArray(response.data)) return [];
      return response.data.map((u: any) => ({
        ubi_id: String(u.ubi_id),
        departamento: u.departamento,
        provincia: u.provincia,
        distrito: u.distrito,
      }));
    } catch (err: any) {
      this.logger.error(`[SHALOM] Error obteniendo ubigeos: ${err.message}`);
      return [];
    }
  }

  /**
   * Restricciones de categorías REALES del portal Shalom.
   * Sin catálogo utilizable → `null` (estado «no disponible» honesto):
   * antes se devolvía un catálogo inventado (500 kg / 2 m³ / categorías
   * propias) que parecía oficial y condicionaba decisiones de bulto.
   */
  async getRestrictions(): Promise<{
    peso_maximo_kg: number;
    volumen_maximo_m3: number;
    categorias_permitidas: string[];
    categorias_restringidas: string[];
    dimensiones_maximas_cm: { largo: number; ancho: number; alto: number };
  } | null> {
    try {
      const response = await this.httpClient.get<any>('/restricciones-categorias');
      if (!response?.success || !response?.data) return null;
      return response.data;
    } catch (err: any) {
      this.logger.error(`[SHALOM] Error obteniendo restricciones: ${err.message}`);
      return null;
    }
  }

  async getProductCatalog(): Promise<{ success: boolean; products: any[]; message?: string }> {
    return getShalomProductCatalog(this.httpClient, this.logger);
  }

  async createShipment(input: CreateShipmentInput): Promise<CreateShipmentResult> {
    return emitShalomShipment(this.httpClient, this.logger, input);
  }

  async getAgencyRestrictions(): Promise<Record<string, any> | null> {
    return getShalomAgencyRestrictions(this.httpClient, this.logger);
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
    return emitShalomShipmentBulk(this.httpClient, this.logger, orders);
  }

  async trackShipment(trackingCode: string, orderCode?: string): Promise<any> {
    try {
      const response = await this.httpClient.post<any>('/tracking-shipment', {
        tracking_code: trackingCode.trim(),
        order_code: orderCode || '',
      });
      return response.data || response;
    } catch (err: any) {
      this.logger.error(`[SHALOM] Error en tracking: ${err.message}`);
      return null;
    }
  }

  async trackBatch(trackingCodes: string[]): Promise<Array<{
    trackingNumber: string;
    status: string;
    currentLocation: string;
    lastEvent: string;
  }>> {
    try {
      const response = await this.httpClient.post<any>('/track/batch', {
        tracking_codes: trackingCodes,
      });
      return response.data || [];
    } catch (err: any) {
      this.logger.error(`[SHALOM] Error en tracking batch: ${err.message}`);
      return [];
    }
  }

  async fetchRastreaEstados(oseId: number | string): Promise<any | null> {
    return fetchAuthenticatedRastreaEstados(oseId, {
      httpClient: this.httpClient,
      logger: this.logger,
    });
  }

  async trackByOse(oseId: number | string): Promise<{
    oseId: number;
    trackingNumber: string;
    guideNumber: string;
    status: string;
  } | null> {
    return trackShalomByOse(this.httpClient, this.logger, oseId);
  }

  async quoteTariff(input: ShippingQuoteInput): Promise<ShippingQuoteResult> {
    return quoteShalomTariff(this.httpClient, this.logger, input);
  }

  async updatePickupCode(
    guideNumber: string,
    securityCode: string,
    newPin: string,
    context?: PickupCodeContext,
  ): Promise<boolean> {
    return updateShalomPickupCode(
      this.httpClient,
      this.logger,
      guideNumber,
      securityCode,
      newPin,
      context,
    );
  }

  async holdShipment(guideNumber: string, securityCode: string): Promise<boolean> {
    return holdShalomShipment(this.httpClient, this.logger, guideNumber, securityCode);
  }

  async releaseShipment(guideNumber: string, securityCode: string): Promise<boolean> {
    return releaseShalomShipment(this.httpClient, this.logger, guideNumber, securityCode);
  }

  async changeDestination(guideNumber: string, securityCode: string, newDestinationAgencyId: number): Promise<boolean> {
    return changeShalomDestination(this.httpClient, this.logger, guideNumber, securityCode, newDestinationAgencyId);
  }

  async getLabelUrl(oseId: number | string): Promise<string | null> {
    try {
      const response = await this.httpClient.post<any>('/rotulo/token', {
        ose_id: Number(oseId),
      });
      return response.data?.url || response.url || null;
    } catch (err: any) {
      this.logger.error(`[SHALOM] Error obteniendo URL de rótulo: ${err.message}`);
      return null;
    }
  }

  async getVoucherUrl(oseId: number | string): Promise<string | null> {
    try {
      const response = await this.httpClient.post<any>('/ticket-pdf/token', {
        ose_id: Number(oseId),
      });
      return response.data?.url || response.url || null;
    } catch (err: any) {
      this.logger.error(`[SHALOM] Error obteniendo URL de voucher: ${err.message}`);
      return null;
    }
  }

  async cancelShipment(guideNumberOrOseId: string | number): Promise<boolean> {
    try {
      const response = await this.httpClient.delete<any>(`/account/orders/${guideNumberOrOseId}`);
      return !!response?.success;
    } catch (err: any) {
      this.logger.error(`[SHALOM] Error anulando guía: ${err.message}`);
      return false;
    }
  }

  async checkSessionHealth(): Promise<{ healthy: boolean; ttlSeconds?: number }> {
    try {
      const response = await this.httpClient.checkSessionStatus();
      return { healthy: response.success, ttlSeconds: response.data?.ttlRemainingSeconds };
    } catch {
      return { healthy: false };
    }
  }
}