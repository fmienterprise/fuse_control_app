import { BadRequestException, HttpException, Inject, Injectable } from '@nestjs/common';
import {
  FUSE_OLVA_ORIGIN_UBIGEO,
  quoteOlvaOfficial,
} from '../../../shared/adapters/olva/olva-official-quote';
import { resolveUbigeoFromCatalog } from '../../../shared/adapters/olva/olva-registry.client';
import { quoteCarrierNotExposedMessage } from '../domain/carrier-switch';
import { OLVA_REGISTRY_PORT, OlvaRegistryPort } from './ports/courier-clients.port';

export interface QuoteRequestBody {
  carrier?: string;
  originUbigeo?: string;
  destinationUbigeo?: string;
  addressCard?: string;
  city?: string;
  province?: string;
  weightKg?: number;
  lengthCm?: number;
  widthCm?: number;
  heightCm?: number;
  deliveryType?: 'D' | 'O';
  officeId?: string;
  shipmentType?: '1' | '2';
  partnerRate?: boolean;
}

/**
 * T28 — cotizador REAL de Olva en la superficie que el cliente web ya
 * tiene (`shippingApi.quoteTariff` → POST /api/shipping/quote, antes 404).
 *
 * · El destino se resuelve desde los ubigeos REALES (la ciudad/provincia
 *   de la orden contra el catálogo oficial de Olva) o se recibe ya
 *   resuelto; sin destino único → 400 honesto (nunca un ubigeo inventado).
 * · El precio sale del cotizador OFICIAL de Olva
 *   (olvacourier.com/cotizar → olva_calculate_shipping). El endpoint
 *   documentado `POST /v1/shipments/quote` de api.tracking-peru.com
 *   responde 401 «falta X-API-Key» y FUSE no tiene clave: jamás se
 *   sustituye por una tarifa interna.
 * · Si la courier no responde → 502 con su error VERBATIM: la cotización
 *   queda pendiente, no inventada.
 */
@Injectable()
export class QuoteOlvaUseCase {
  constructor(@Inject(OLVA_REGISTRY_PORT) private readonly olvaRegistry: OlvaRegistryPort) {}

  async execute(body: QuoteRequestBody) {
    const carrier = String(body?.carrier ?? 'olva').trim().toLowerCase();
    if (carrier !== 'olva') {
      throw new BadRequestException(quoteCarrierNotExposedMessage(carrier));
    }

    let destinationUbigeo = String(body?.destinationUbigeo ?? '').trim();
    if (!destinationUbigeo) {
      let catalog: any[] = [];
      try {
        catalog = ((await this.olvaRegistry.ubigeos())?.data ?? []) as any[];
      } catch (err: any) {
        throw new HttpException(
          `OLVA_QUOTE_UNREACHABLE: catálogo de ubigeos de Olva → ${err?.message ?? err}`,
          502,
        );
      }
      const hit = resolveUbigeoFromCatalog(catalog, {
        addressCard: body?.addressCard,
        city: body?.city,
        province: body?.province,
      });
      if (!hit) {
        const where = [body?.city, body?.province].filter(Boolean).join(' · ');
        throw new BadRequestException(
          where
            ? `OLVA_QUOTE_NO_DESTINO: el destino real «${where}» no coincide de forma única en el catálogo de ubigeos de Olva; sin ubigeo real no se cotiza (FUSE no inventa tarifas).`
            : 'OLVA_QUOTE_NO_DESTINO: falta la ciudad/provincia reales del destino (o su ubigeo) para cotizar.',
        );
      }
      destinationUbigeo = hit.ubigeo_code;
    }

    const resolvedOriginUbigeo =
      String(body?.originUbigeo ?? '').trim() || FUSE_OLVA_ORIGIN_UBIGEO;
    const cleanOfficeId = String(body?.officeId ?? '').trim();
    const quoteParams = {
      originUbigeo: resolvedOriginUbigeo,
      destinationUbigeo,
      ...(typeof body?.weightKg === 'number' ? { weightKg: body.weightKg } : {}),
      ...(typeof body?.lengthCm === 'number' ? { lengthCm: body.lengthCm } : {}),
      ...(typeof body?.widthCm === 'number' ? { widthCm: body.widthCm } : {}),
      ...(typeof body?.heightCm === 'number' ? { heightCm: body.heightCm } : {}),
      ...(body?.deliveryType === 'O' ? { deliveryType: 'O' as const } : {}),
      ...(body?.shipmentType === '1' || body?.shipmentType === '2'
        ? { shipmentType: body.shipmentType }
        : {}),
      ...(typeof body?.partnerRate === 'boolean' ? { partnerRate: body.partnerRate } : {}),
    };

    try {
      // Opción A: cotizar directamente contra la API del Registro de Envíos de
      // Olva (sin sgcaptcha en VPS, con RUC FUSE + SEDE LIMA / Independencia).
      const quote =
        typeof this.olvaRegistry?.quoteViaRegistry === 'function'
          ? await this.olvaRegistry.quoteViaRegistry({
              ...quoteParams,
              ...(body?.deliveryType === 'O' && cleanOfficeId ? { officeId: cleanOfficeId } : {}),
            })
          : await quoteOlvaOfficial(quoteParams);
      return { success: true, carrier: 'olva', ...quote };
    } catch (err: any) {
      throw new HttpException(String(err?.message ?? err), 502);
    }
  }
}
