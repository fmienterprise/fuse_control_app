import { Injectable, Logger } from '@nestjs/common';
import { DefaultShopifyGraphqlClient } from '../../../shared/adapters/shopify/shopify-oauth-graphql.client';

/** Token de inyección del proveedor de datos reales de emisión. */
export const EMISSION_DETAILS_PROVIDER = Symbol('EmissionDetailsProvider');

/**
 * Token del proveedor de DESTINO REAL por pedido (ciudad/provincia de la
 * dirección de envío) para los listados (T23). Implementado por el mismo
 * proveedor Shopify de emisión — se registra como alias en el módulo.
 */
export const ORDER_DESTINATION_SOURCE = Symbol('OrderDestinationSource');

/** Destino real conocido para un pedido (fuente: dirección de envío). */
export interface OrderDestination {
  /** Distrito/ciudad REAL de la dirección de envío. */
  city?: string;
  /** Dirección COMPLETA REAL (address1 + address2 de la dirección de envío).
   *  §7.8 del contrato de emisión: alimenta el atributo dinámico DIRECCION
   *  (id 97) de los documentos 49/50. Sin dirección real → ausente. */
  address?: string;
  /** Campo address2 de Shopify ("Shalom, Olva o Recojo"): preferencia declarada por el cliente. */
  address2?: string;
  /** Provincia/región REAL de la dirección de envío. */
  province?: string;
  /** Teléfono REAL de la dirección de envío (Shopify). Sin él → ausente:
   *  el listado jamás deriva un número del DNI (T28 «cero datos fabricados»). */
  phone?: string;
  /** Coordenadas REALES de la dirección de envío devueltas por Shopify. */
  latitude?: number;
  longitude?: number;
  /** Método de envío elegido en Shopify (ej. "LIMA Y CALLAO (SHALOM)"). */
  shippingTitle?: string;
}

/**
 * Resuelve el destino real de UN LOTE de pedidos con UNA sola consulta.
 * Devuelve solo lo que la fuente real respondió: los pedidos sin dirección
 * quedan FUERA del mapa (el listado muestra «Destino: pendiente»), nunca un
 * destino deducido.
 */
export interface OrderDestinationSource {
  getDestinations(orderNumbers: string[]): Promise<Record<string, OrderDestination>>;
}

/**
 * Orden mínima que el proveedor necesita para resolver la dirección real
 * del destinatario (campos del journal de pedidos).
 */
export interface EmissionOrderLike {
  id: string;
  orderNumber: string;
  customerName: string;
  customerDniRuc: string;
}

/**
 * Dirección real del destinatario resuelta por el proveedor (formato plano;
 * el flujo de emisión la envuelve en `OlvaEmissionDetails.destination`).
 */
export interface EmissionDeliveryDetails {
  street: string;
  reference?: string;
  addressCard?: string;
  /** Distrito/ciudad REAL de la dirección de envío (Shopify) — fuente del destino Shalom. */
  city?: string;
  /** Provincia/region REAL de la dirección de envío (Shopify) — respaldo del destino Shalom. */
  province?: string;
  latitude?: number;
  longitude?: number;
  deliveryType?: 'D' | 'O';
  ubigeoId?: string;
  cargoFlag?: string;
  polygon?: string;
  receiverPhone?: string;
  receiverEmail?: string;
  /** PIN de recojo (últimos 4 dígitos del DNI del comprador) */
  pin?: string;
}

/**
 * Proveedor de los datos reales de entrega (dirección, teléfono, e-mail y
 * PIN del destinatario). La emisión a domicilio (Olva) exige la dirección
 * real: sin ella no se inventa ningún dato.
 */
export interface EmissionDetailsProvider {
  getDetails(order: EmissionOrderLike): Promise<EmissionDeliveryDetails>;
}

interface ShopifyAddress {
  firstName?: string;
  lastName?: string;
  company?: string;
  address1?: string;
  address2?: string;
  city?: string;
  province?: string;
  zip?: string;
  country?: string;
  phone?: string;
  latitude?: number;
  longitude?: number;
}

/**
 * Resuelve los datos de entrega desde la fuente real de la tienda (Shopify
 * Admin API): dirección de envío, teléfono y e-mail del comprador.
 *
 * - Usa `SHOPIFY_ADMIN_TOKEN` si existe; si no, canjea un token OAuth
 *   client_credentials con SHOPIFY_SHOP_DOMAIN / SHOPIFY_CLIENT_ID /
 *   SHOPIFY_CLIENT_SECRET (mismo flujo que el poller de ventas).
 * - Si la tienda no devuelve dirección, lanza un error honesto: la emisión
 *   se cancela y el operador puede usar el registro manual de guía.
 */
@Injectable()
export class ShopifyEmissionDetailsProvider
  implements EmissionDetailsProvider, OrderDestinationSource
{
  private readonly logger = new Logger(ShopifyEmissionDetailsProvider.name);
  private readonly shopifyClient = new DefaultShopifyGraphqlClient({
    apiVersion: '2026-10',
  });
  /** Cache corto del destino real (5 min) para no martillear Shopify en cada listado. */
  private readonly destinationCache = new Map<string, { at: number; value: OrderDestination }>();
  private static readonly DESTINATION_TTL_MS = 5 * 60 * 1000;

  private async resolveToken(shop?: string): Promise<string | null> {
    return this.shopifyClient.tryGetAccessToken({
      shop,
      allowAdminToken: true,
      onOAuthHttpError: (status) =>
        this.logger.error(`Fallo de autenticación OAuth Shopify: HTTP ${status}`),
      onError: (err) =>
        this.logger.error(`Error obteniendo token de Shopify: ${err.message}`),
    });
  }

  /**
   * T23 — destino REAL de un lote de pedidos (UNA consulta GraphQL para todos).
   *
   * · Sin credenciales Shopify o sin respuesta → mapa vacío: el listado
   *   muestra «Destino: pendiente» (cero destinos inventados).
   * · Los resultados se cachean 5 min (positivos y negativos: un pedido sin
   *   dirección real NO vuelve a consultarse en ese lapso).
   */
  async getDestinations(orderNumbers: string[]): Promise<Record<string, OrderDestination>> {
    const wanted = Array.from(new Set((orderNumbers || []).map((n) => String(n ?? '').trim()).filter(Boolean)));
    const out: Record<string, OrderDestination> = {};
    if (wanted.length === 0) return out;

    const now = Date.now();
    const pending: string[] = [];
    for (const orderNumber of wanted) {
      const hit = this.destinationCache.get(orderNumber);
      if (hit && now - hit.at < ShopifyEmissionDetailsProvider.DESTINATION_TTL_MS) {
        out[orderNumber] = hit.value;
      } else {
        pending.push(orderNumber);
      }
    }
    if (pending.length === 0) return out;

    const shop = process.env.SHOPIFY_SHOP_DOMAIN;
    const token = await this.resolveToken(shop);
    if (!shop || !token) return out; // sin fuente real → «Destino: pendiente»

    const key = (name: unknown): string => String(name ?? '').replace(/^#/, '').trim();
    // Shopify acepta el nombre con y sin «#»: se piden las dos formas.
    const query = pending
      .map((n) => `(name:${n} OR name:${key(n)})`)
      .join(' OR ');

    const gqlQuery = `
        query OrderDestinations($query: String!, $first: Int!) {
          orders(first: $first, query: $query) {
            nodes {
              name
              phone
              shippingLine { title }
              shippingAddress { city province phone address1 address2 latitude longitude }
            }
          }
        }`;
    const variables = { query, first: Math.min(Math.max(pending.length * 2, 10), 250) };

    let nodes: any[] = [];
    try {
      const res = await this.shopifyClient.requestGraphql(gqlQuery, variables, {
        shop,
        token,
        apiVersion: '2026-10',
        signal: AbortSignal.timeout(15_000),
      });
      const json: any = res.body ?? {};
      if (!res.ok || json?.errors) {
        this.logger.warn(
          `[SHOPIFY] Destino real no disponible (HTTP ${res.status}${json?.errors ? ' con errores GraphQL' : ''}): el listado muestra «Destino: pendiente» para ${pending.length} pedido(s).`,
        );
        return out;
      }
      nodes = Array.isArray(json?.data?.orders?.nodes) ? json.data.orders.nodes : [];
    } catch (err: any) {
      this.logger.warn(`[SHOPIFY] Destino real no disponible (${err.message}): «Destino: pendiente».`);
      return out;
    }

    const byOrder = new Map<string, OrderDestination>();
    for (const node of nodes) {
      const address = node?.shippingAddress;
      // Teléfono REAL: el de la dirección de envío y, en su defecto, el del
      // pedido. Sin ninguno → el campo queda ausente (nunca un número inventado).
      const phone = String(address?.phone || node?.phone || '').trim();
      // Dirección COMPLETA REAL (§7.8 → atributo DIRECCION 97): address1 +
      // address2 de la dirección de envío, tal cual vienen de Shopify.
      const street = [address?.address1, address?.address2]
        .map((v) => String(v ?? '').trim())
        .filter(Boolean)
        .join(' ');
      const shippingTitle = String(node?.shippingLine?.title ?? '').trim();
      const lat =
        typeof address?.latitude === 'number' && Number.isFinite(address.latitude)
          ? address.latitude
          : undefined;
      const lng =
        typeof address?.longitude === 'number' && Number.isFinite(address.longitude)
          ? address.longitude
          : undefined;
      const address2Raw = String(address?.address2 ?? '').trim();
      const value: OrderDestination = {
        ...(address?.city ? { city: String(address.city).trim() } : {}),
        ...(address?.province ? { province: String(address.province).trim() } : {}),
        ...(phone ? { phone } : {}),
        ...(street ? { address: street } : {}),
        ...(address2Raw ? { address2: address2Raw } : {}),
        ...(lat !== undefined && lng !== undefined ? { latitude: lat, longitude: lng } : {}),
        ...(shippingTitle ? { shippingTitle } : {}),
      };
      if (
        value.city ||
        value.province ||
        value.phone ||
        value.address ||
        value.shippingTitle ||
        value.latitude !== undefined
      ) {
        byOrder.set(key(node?.name), value);
      }
    }

    for (const orderNumber of pending) {
      const value = byOrder.get(key(orderNumber)) ?? {};
      out[orderNumber] = value;
      this.destinationCache.set(orderNumber, { at: now, value });
    }
    return out;
  }

  async getDetails(order: EmissionOrderLike): Promise<EmissionDeliveryDetails> {
    const shop = process.env.SHOPIFY_SHOP_DOMAIN;
    const token = await this.resolveToken(shop);
    if (!shop || !token) {
      throw new Error(
        'SHOPIFY_NOT_CONFIGURED: faltan credenciales de Shopify (SHOPIFY_SHOP_DOMAIN/SHOPIFY_ADMIN_TOKEN) para resolver la dirección real del destinatario.',
      );
    }

    const query = `
      query OrderForEmission($query: String!) {
        orders(first: 5, query: $query) {
          nodes {
            name
            email
            phone
            shippingAddress {
              firstName
              lastName
              company
              address1
              address2
              city
              province
              zip
              country
              phone
              latitude
              longitude
            }
          }
        }
      }`;

    const res = await this.shopifyClient.requestGraphql(
      query,
      { query: `name:${order.orderNumber}` },
      { shop, token, apiVersion: '2026-10' },
    );
    if (!res.ok) {
      throw new Error(`SHOPIFY_HTTP_${res.status}: consulta de dirección de la orden fallida`);
    }
    const body = res.body;
    if (body?.errors) {
      throw new Error(
        `SHOPIFY_GRAPHQL_ERROR: ${JSON.stringify(body.errors).slice(0, 300)}`,
      );
    }

    const nodes: any[] = body?.data?.orders?.nodes || [];
    const target = order.orderNumber.replace(/^#/, '');
    const node =
      nodes.find((n) => String(n?.name || '').replace(/^#/, '') === target) || nodes[0];
    const address: ShopifyAddress | null | undefined = node?.shippingAddress;

    if (!address || !address.address1) {
      throw new Error(
        `SHOPIFY_NO_ADDRESS: la orden ${order.orderNumber} no tiene dirección de envío en Shopify. Sin dirección real no se emite la guía a domicilio.`,
      );
    }

    const cleanDoc = (order.customerDniRuc || '').replace(/\D/g, '');
    const pin = cleanDoc.length >= 4 ? cleanDoc.slice(-4) : undefined;

    const street = String(address.address1).trim();
    // El registro Olva exige una referencia de ≥ 3 caracteres: se usa la
    // urbanización/dirección2 de Shopify y, si falta, el distrito/ciudad
    // reales de la misma dirección (nunca datos inventados).
    const reference = [address.address2, address.city, address.province]
      .map((v) => String(v || '').trim())
      .find((v) => v.length >= 3);
    if (street.length < 3 || !reference) {
      throw new Error(
        `SHOPIFY_NO_ADDRESS: la orden ${order.orderNumber} no tiene dirección y referencia suficientes en Shopify para entrega a domicilio.`,
      );
    }

    // Distrito y provincia reales: con ellos la emisión Shalom resuelve la
    // agencia de destino desde el catálogo real (nunca por índice de lista).
    return {
      street,
      reference,
      addressCard: [street, reference, address.city, address.province, 'Perú']
        .filter(Boolean)
        .join(', '),
      ...(address.city ? { city: String(address.city).trim() } : {}),
      ...(address.province ? { province: String(address.province).trim() } : {}),
      ...(typeof address.latitude === 'number' ? { latitude: address.latitude } : {}),
      ...(typeof address.longitude === 'number' ? { longitude: address.longitude } : {}),
      deliveryType: 'D',
      receiverPhone: String(address.phone || node?.phone || '').trim(),
      receiverEmail: node?.email || undefined,
      ...(pin ? { pin } : {}),
    };
  }
}
