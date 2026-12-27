import { BadRequestException, HttpException, Inject, Injectable } from '@nestjs/common';
import {
  FUSE_OLVA_ORIGIN_UBIGEO,
  quoteOlvaOfficial,
} from '../../../shared/adapters/olva/olva-official-quote';
import { resolveUbigeoFromCatalog } from '../../../shared/adapters/olva/olva-registry.client';
import type { OlvaUbigeoEntry } from '../../../shared/adapters/olva/olva-registry.types';
import { quoteCarrierNotExposedMessage } from '../domain/carrier-switch';
import { officialTariff, SHALOM_TARIFFS } from '../domain/courier-tariffs';
import {
  olvaDestinationInScope,
  olvaScopeFor,
  olvaScopeRejectMessage,
} from '../domain/olva-destination-scope';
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
  /** F5 hallazgo #2 — solo para carrier='shalom': bulto/zona de la tarifa oficial. */
  bulto?: string;
  /**
   * Zona de la tarifa Shalom y DECLARACIÓN DE ALCANCE Olva (L17 HIGH #1):
   * con carrier='olva', `zona='lima'` activa la restricción Lima/Callao de
   * `domain/olva-destination-scope` sobre el destino de la cotización; sin
   * zona (o con 'provincia') el alcance es nacional.
   */
  zona?: string;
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
 * · F5 hallazgo #2: con `carrier='shalom'` devuelve la tarifa oficial de
 *   `domain/courier-tariffs` (bulto+zona, sin red y sin monto inventado);
 *   bulto/zona desconocidos → 400 honesto. Couriers sin cotizador
 *   expuesto → 400 con su mensaje (nunca se finge una tarifa).
 */
@Injectable()
export class QuoteOlvaUseCase {
  constructor(@Inject(OLVA_REGISTRY_PORT) private readonly olvaRegistry: OlvaRegistryPort) {}

  async execute(body: QuoteRequestBody) {
    const carrier = String(body?.carrier ?? 'olva').trim().toLowerCase();

    // F5 hallazgo #2 — Shalom: la tarifa oficial sale de domain/courier-tariffs
    // (misma tabla que posee el backend y que confirma confirm-quote); sin red,
    // sin cotizador de por medio y jamás un monto inventado.
    if (carrier === 'shalom') {
      const bulto = String(body?.bulto ?? '').trim();
      const zona = String(body?.zona ?? '').trim();
      const tariffPen = officialTariff('shalom', bulto, zona);
      if (tariffPen === null) {
        throw new BadRequestException(
          `bulto inválido para shalom: use ${Object.keys(SHALOM_TARIFFS)
            .map((b) => `'${b}'`)
            .join(', ')}.`,
        );
      }
      if (zona !== 'lima' && zona !== 'provincia') {
        throw new BadRequestException("zona inválida: use 'lima' o 'provincia'.");
      }
      return { success: true, carrier: 'shalom', tariffPen, bulto, zona };
    }

    if (carrier !== 'olva') {
      throw new BadRequestException(quoteCarrierNotExposedMessage(carrier));
    }

    // Auditoría L17 HIGH #1 — alcance Olva server-owned: la zona declarada en
    // la cotización activa la regla portada (`shouldRestrictOlvaToLimaCallao`).
    // Sin zona el alcance es `national` (la cotización es stateless: el método
    // de Shopify 453/454 viaja en la ORDEN y se valida en confirm-quote).
    // `effectiveBulto` usa el bulto por defecto de la calculadora del front
    // (`caja_xs`, siempre válido en la lista de la regla).
    const olvaScope = olvaScopeFor({
      envioCarrier: 'olva',
      effectiveBulto: 'caja_xs',
      shippingServiceVariantId: null,
      fichaZona: String(body?.zona ?? '').trim() || null,
    });

    let destinationUbigeo = String(body?.destinationUbigeo ?? '').trim();
    let resolvedHit: OlvaUbigeoEntry | null = null;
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
      resolvedHit = hit;
      destinationUbigeo = hit.ubigeo_code;
    }

    // L17 HIGH #1 — con alcance `lima_callao` el destino resuelto DEBE estar
    // en Lima/Callao; fuera de cobertura → 400 honesto y SIN llamar al
    // cotizador de Olva (el hueco de seguridad queda cerrado en la frontera).
    if (olvaScope === 'lima_callao') {
      const inScope = olvaDestinationInScope({
        ubigeoCode: destinationUbigeo,
        department: resolvedHit?.department ?? null,
        province: resolvedHit?.province ?? null,
      });
      if (inScope === false) {
        const label = resolvedHit
          ? `${resolvedHit.district} · ${resolvedHit.province} (${destinationUbigeo})`
          : destinationUbigeo;
        throw new BadRequestException(olvaScopeRejectMessage(label));
      }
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
      return { success: true, carrier: 'olva', olvaScope, ...quote };
    } catch (err: any) {
      throw new HttpException(String(err?.message ?? err), 502);
    }
  }
}
