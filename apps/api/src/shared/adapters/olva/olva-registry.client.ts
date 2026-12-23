import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { resolveSenderIdentity } from '../../config/fuse-sender-identity';

/**
 * Contrato del cliente del registro oficial de envíos Olva
 * (service-registro-envios-prod.olvacourier.com — portal registrodeenvios.olvacourier.com).
 * Permite el flujo real de emisión: token → carrito → origen → quién paga →
 * ítem → pago offline → generación → rótulo (PDF).
 *
 * IMPORTANTE — régimen de pago del flete (regla FUSE 21/11/2026):
 * el flete ya está cobrado al cliente en la tienda online; el equipo de Samir
 * lo paga "online o en la misma courier". Por eso el único modo soportado por
 * FUSE es el PREPAGADO (`STORE` u `ONLINE`); `DESTINATION` (pago en destino)
 * está prohibido y debe rechazarse antes de tocar la API.
 */
export type OlvaPaymentModality = 'STORE' | 'ONLINE' | 'DESTINATION';

export interface OlvaRegistryPerson {
  documentType?: string;
  documentNumber?: string;
  firstNames?: string;
  lastName?: string;
  phone?: string;
  email?: string;
}

export interface OlvaRegistryOrigin {
  headquarterId: string;
  ubigeoId: string;
  headquarterName: string;
  address: string;
  ubigeo: string;
  name: string;
  showInsuranceOption?: boolean;
}

export interface OlvaRegistryDestination {
  ubigeoId: string;
  street: string;
  reference: string;
  addressCard?: string;
  latitude?: number;
  longitude?: number;
  deliveryType: 'D' | 'O';
  cargoFlag?: string;
  polygon?: string;
  officeId?: string;
}

export interface OlvaRegistryItem {
  whoReceive: {
    documentType: string;
    documentNumber: string;
    firstNames: string;
    lastName: string;
    phone?: string;
    contactName?: string;
  };
  destination: OlvaRegistryDestination;
  whatSend: {
    shipmentType: number;
    weight: number;
    fragile: boolean;
    height: number;
    width: number;
    length: number;
    articleId: number;
    declaredValue: number;
    sizeId?: string | null;
    customSize?: boolean;
    insuranceAccepted?: boolean;
  };
}

export interface OlvaRegistryCart {
  session_id: string;
  data?: {
    shipment_modality?: string;
    person?: Record<string, unknown>;
    origin?: Record<string, unknown> | null;
    who_pays?: string | null;
    items?: unknown[];
    pricing?: { total?: number; igv_total?: number; original_total?: number };
    presale_result?: Record<string, unknown> | null;
    payment?: Record<string, unknown> | null;
    nroPedidoPreventa?: string | null;
    pin?: string | null;
  };
  [k: string]: unknown;
}

export interface OlvaRegistryLabel {
  pdf_base64?: string;
  filename?: string;
}

export interface OlvaRegistryPort {
  getToken(): Promise<string>;
  createCart(person: OlvaRegistryPerson, shipmentModality?: string): Promise<OlvaRegistryCart>;
  setOrigin(cartId: string, origin: OlvaRegistryOrigin): Promise<unknown>;
  setWhoPays(cartId: string, whoPays: OlvaPaymentModality): Promise<unknown>;
  addItem(cartId: string, item: OlvaRegistryItem): Promise<unknown>;
  updatePin(cartId: string, pin: string): Promise<unknown>;
  createOfflinePayment(cartId: string): Promise<unknown>;
  getCart(cartId: string): Promise<OlvaRegistryCart>;
  generatePresale(cartId: string, payload?: Record<string, unknown>): Promise<unknown>;
  downloadLabel(cartId: string): Promise<OlvaRegistryLabel>;
  deleteCart(cartId: string): Promise<unknown>;
  quoteViaRegistry?(input: {
    originUbigeo?: string;
    destinationUbigeo: string;
    destinationUbigeoId?: string;
    deliveryType?: 'D' | 'O';
    officeId?: string;
    shipmentType?: '1' | '2';
    weightKg?: number;
    lengthCm?: number;
    widthCm?: number;
    heightCm?: number;
  }): Promise<{
    amountPen: number;
    deliveryType: 'D' | 'O';
    originUbigeo: string;
    destinationUbigeo: string;
    source: string;
  }>;
  stores?(): Promise<any>;
  /**
   * Resuelve la dirección real del destinatario contra la geocodificación
   * oficial de Olva: ubigeo_id, coordenadas, polígono y cargo_flag.
   *
   * T28 — si la geocodificación no devuelve ubigeo (bug vivo con
   * SAN ANTONIO · Moquegua) se resuelve con el CATÁLOGO REAL de ubigeos de
   * Olva cruzado con la ciudad/provincia reales de la orden; sin datos
   * reales que resuelvan de forma única lanza un error honesto: nunca se
   * inventa un ubigeo.
   */
  resolveDestination(
    street: string,
    reference: string,
    context?: OlvaDestinationContext,
  ): Promise<{
    ubigeoId: string;
    addressCard?: string;
    latitude?: number;
    longitude?: number;
    polygon?: string;
    cargoFlag?: string;
  }>;
}

export const OLVA_REGISTRY_CLIENT = Symbol('OlvaRegistryClient');

/**
 * T28 — contexto REAL de la dirección del destinatario que el flujo de
 * emisión conoce (fuente: Shopify) y que la geocodificación no siempre
 * devuelve como ubigeo. Nada de esto se inventa: son los campos reales de
 * la orden.
 */
export interface OlvaDestinationContext {
  /** Distrito/ciudad REAL de la dirección de envío. */
  city?: string | null;
  /** Provincia/región REAL de la dirección de envío. */
  province?: string | null;
  /** Tarjeta de dirección ya compuesta con datos reales (si la trae el flujo). */
  addressCard?: string | null;
  latitude?: number | null;
  longitude?: number | null;
}

/** Entrada del catálogo REAL de ubigeos de Olva (1876 distritos). */
export interface OlvaUbigeoEntry {
  ubigeo_code: string;
  ubigeo_id: string;
  department: string;
  province: string;
  district: string;
}

/** Normaliza para comparar contra el catálogo: mayúsculas, sin acentos/puntuación. */
const normUbigeoText = (value: unknown): string =>
  String(value ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Za-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toUpperCase();

/**
 * Limpia calificativos administrativos entre paréntesis que Shopify incluye en
 * regiones del Perú (ej. "Lima (provincia)" → "LIMA", "Callao (provincia constitucional)" → "CALLAO").
 */
const parseRegionHint = (
  value: unknown,
): { text: string; explicitProvince: boolean } => {
  const raw = String(value ?? '').trim();
  const explicitProvince = /\(\s*provincia\b/i.test(raw);
  const stripped = raw.replace(/\([^)]*\)/g, ' ');
  return { text: normUbigeoText(stripped), explicitProvince };
};

/** Alias frecuentes de distritos de Lima Metropolitana escritos por clientes en Shopify. */
const LIMA_DISTRICT_ALIASES: ReadonlyArray<[string, string]> = [
  ['CERCADO DE LIMA', 'LIMA'],
  ['LIMA CERCADO', 'LIMA'],
  ['SURCO', 'SANTIAGO DE SURCO'],
  ['MAGDALENA', 'MAGDALENA DEL MAR'],
  ['CHOSICA', 'LURIGANCHO'],
  ['SJL', 'SAN JUAN DE LURIGANCHO'],
  ['SJM', 'SAN JUAN DE MIRAFLORES'],
  ['SMP', 'SAN MARTIN DE PORRES'],
  ['VES', 'VILLA EL SALVADOR'],
  ['VMT', 'VILLA MARIA DEL TRIUNFO'],
];

const containsWholePhrase = (haystack: string, needle: string): boolean => {
  if (!haystack || !needle) return false;
  return ` ${haystack} `.includes(` ${needle} `);
};

/**
 * T28 — resuelve el ubigeo de destino CRUZANDO los datos reales de la
 * dirección (ciudad · provincia) con el catálogo oficial de ubigeos de Olva.
 *
 * Reglas estrictas (deterministas, en orden):
 *   1. distrito == ciudad y el otro texto (provincia) casa con
 *      provincia/departamento del candidato → único;
 *   2. distrito == provincia y departamento == provincia → único;
 *   3. provincia == ciudad y departamento == provincia → único;
 *   4. coincidencia exacta de distrito / provincia sin ambigüedad → única;
 *   5. dentro de la provincia/departamento real del pedido, distrito oficial (o
 *      alias inequívoco de Lima) contenido como palabra completa dentro de la
 *      ciudad compuesta escrita por el cliente (ej. «Ate Santa Clara · Lima (provincia)»
 *      → ATE / LIMA / LIMA).
 * Cualquier empate NO resuelto → null: FUSE jamás elige un ubigeo al azar.
 */
export function resolveUbigeoFromCatalog(
  catalog: OlvaUbigeoEntry[],
  destination: OlvaDestinationContext,
): OlvaUbigeoEntry | null {
  const addressCard = normUbigeoText(destination.addressCard);
  const city = normUbigeoText(destination.city);
  const region = parseRegionHint(destination.province);
  const province = region.text;
  if (!addressCard && !city && !province) return null;

  const entries = (catalog ?? []).filter((e) => normUbigeoText(e.district));

  // Región derivable SOLO desde `city` cuando la provincia no viene declarada:
  // un alias de distrito de Lima/Callao fija ese departamento; si no, los
  // departamentos de las entradas que coinciden EXACTO con city en
  // departamento/provincia/distrito. Sin derivación → null: la rama
  // addressCard jamás busca a nivel nacional, porque una calle llamada
  // «El Pedregal» en SJL empataría con el distrito El Pedregal de Caylloma
  // (Arequipa) y el mapa mandaría el envío a otra región.
  const poolFromCity = (text: string): OlvaUbigeoEntry[] | null => {
    if (!text) return null;
    for (const [alias] of LIMA_DISTRICT_ALIASES) {
      if (containsWholePhrase(text, alias)) {
        return entries.filter((e) => {
          const dep = normUbigeoText(e.department);
          return dep === 'LIMA' || dep === 'CALLAO';
        });
      }
    }
    const departments = new Set(
      entries
        .filter(
          (e) =>
            normUbigeoText(e.department) === text ||
            normUbigeoText(e.province) === text ||
            normUbigeoText(e.district) === text,
        )
        .map((e) => normUbigeoText(e.department)),
    );
    if (departments.size === 0) return null;
    return entries.filter((e) => departments.has(normUbigeoText(e.department)));
  };

  // A full address is more specific than a possibly generic district field
  // (production #1746: customer_district=Lima, address contains Puente Piedra).
  // Resolve only an unambiguous official district in the stated region; a tie
  // fails closed and must fall through to the legacy city/province behavior.
  if (addressCard) {
    const addressPool = province
      ? entries.filter(
          (e) =>
            normUbigeoText(e.province) === province ||
            normUbigeoText(e.department) === province,
        )
      : city
        ? (poolFromCity(city) ?? [])
        : entries;
    // Strip only a trailing segment that merely repeats the stated region.
    // A substantive final segment (as in production #1746) is address evidence
    // and must remain; a one-segment address is never reduced to empty.
    const addressSegments = String(destination.addressCard ?? '').split(',');
    const trailingSegment = addressSegments[addressSegments.length - 1];
    const addressLead =
      addressSegments.length > 1 && normUbigeoText(trailingSegment) === province
        ? normUbigeoText(addressSegments.slice(0, -1).join(','))
        : addressCard;
    const contained = addressPool
      .map((entry) => ({ entry, district: normUbigeoText(entry.district) }))
      .filter(({ district }) => district.length >= 3 && containsWholePhrase(addressLead, district));
    if (contained.length > 0) {
      if (contained.length === 1) return contained[0].entry;
      // Multiple official district names in one free-form address are
      // ambiguous even when one name is longer (e.g. "Puente Piedra y Los
      // Olivos"). Never choose one silently.
      return null;
    }
  }

  if (!city && !province) return null;

  const only = (candidates: OlvaUbigeoEntry[]): OlvaUbigeoEntry | null =>
    candidates.length === 1 ? candidates[0] : null;
  const matchesDistrict = (text: string) => (e: OlvaUbigeoEntry) =>
    normUbigeoText(e.district) === text;
  const matchesRegion = (e: OlvaUbigeoEntry): boolean => {
    if (!province) return true;
    if (region.explicitProvince) {
      return normUbigeoText(e.province) === province;
    }
    return (
      normUbigeoText(e.province) === province ||
      normUbigeoText(e.department) === province
    );
  };
  /** El OTRO texto de la dirección casa con provincia/departamento/del candidato. */
  const otherMatches = (e: OlvaUbigeoEntry): boolean =>
    matchesRegion(e) &&
    (!city ||
      normUbigeoText(e.province) === city ||
      normUbigeoText(e.department) === city ||
      normUbigeoText(e.district) === city);

  const resolveCompositeInRegion = (): OlvaUbigeoEntry | null => {
    if (!city) return null;
    const pool = province ? entries.filter(matchesRegion) : entries;
    if (pool.length === 0) return null;

    // 5a) Alias inequívoco de distrito (solo en Lima/Callao; sin provincia
    // declarada, el propio alias fija la región Lima/Callao)
    if (!province || province === 'LIMA' || province === 'CALLAO') {
      const aliasPool = province
        ? pool
        : pool.filter((e) => {
            const dep = normUbigeoText(e.department);
            return dep === 'LIMA' || dep === 'CALLAO';
          });
      for (const [alias, canonical] of LIMA_DISTRICT_ALIASES) {
        if (containsWholePhrase(city, alias)) {
          const hit = only(aliasPool.filter(matchesDistrict(canonical)));
          if (hit) return hit;
        }
      }
    }

    // 5b) Distrito oficial contenido como palabra completa dentro de `city`
    //     (ej. "ATE" en "ATE SANTA CLARA", "LOS OLIVOS" en "LOS OLIVOS PRO").
    const contained = pool
      .map((entry) => ({ entry, dist: normUbigeoText(entry.district) }))
      .filter(({ dist }) => dist.length >= 3 && containsWholePhrase(city, dist));

    if (contained.length === 0) return null;
    const maxLen = Math.max(...contained.map((c) => c.dist.length));
    const longest = contained.filter((c) => c.dist.length === maxLen).map((c) => c.entry);
    return only(longest);
  };

  const tiers: Array<() => OlvaUbigeoEntry | null> = [
    () => (city ? only(entries.filter(matchesDistrict(city)).filter(otherMatches)) : null),
    () => (province ? only(entries.filter(matchesDistrict(province)).filter(otherMatches)) : null),
    () =>
      province
        ? only(
            entries.filter((e) => normUbigeoText(e.province) === province).filter(otherMatches),
          )
        : null,
    () => (city ? only(entries.filter(matchesDistrict(city))) : null),
    () => resolveCompositeInRegion(),
    () => (province ? only(entries.filter(matchesDistrict(province))) : null),
    () =>
      province ? only(entries.filter((e) => normUbigeoText(e.province) === province)) : null,
  ];

  for (const tier of tiers) {
    const hit = tier();
    if (hit) return hit;
  }
  return null;
}

/**
 * Credenciales PÚBLICAS del portal oficial de Olva
 * (registrodeenvios.olvacourier.com). No son credenciales de FUSE: son la
 * identidad pública que usa la propia web de Olva para pedir token al
 * registro de envíos. Si FUSE obtiene credenciales propias de convenio, se
 * configuran por variable de entorno y dejan de usarse estas.
 */
export const OLVA_REGISTRY_PUBLIC_CLIENT_ID = 'app_web_id';
export const OLVA_REGISTRY_PUBLIC_CLIENT_SECRET = '123456';

/**
 * Cliente HTTP del registro oficial de envíos Olva.
 * Autenticación OAuth2 client_credentials con la credencial PÚBLICA de la
 * propia web (app_web_id / 123456, extraída del bundle de
 * registrodeenvios.olvacourier.com — es la que usa la portal oficial).
 */
@Injectable()
export class OlvaRegistryClient implements OlvaRegistryPort {
  private readonly logger = new Logger(OlvaRegistryClient.name);
  private readonly baseUrl: string;
  private readonly clientId: string;
  private readonly clientSecret: string;
  private token: string | null = null;
  private tokenExpiresAt = 0;

  constructor(
    private readonly configService?: ConfigService,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {
    this.baseUrl =
      this.configService?.get<string>('OLVA_REGISTRY_BASE_URL') ||
      process.env.OLVA_REGISTRY_BASE_URL ||
      'https://service-registro-envios-prod.olvacourier.com';

    const configuredClientId =
      this.configService?.get<string>('OLVA_REGISTRY_CLIENT_ID') ||
      process.env.OLVA_REGISTRY_CLIENT_ID;
    const configuredClientSecret =
      this.configService?.get<string>('OLVA_REGISTRY_CLIENT_SECRET') ||
      process.env.OLVA_REGISTRY_CLIENT_SECRET;

    this.clientId = configuredClientId || OLVA_REGISTRY_PUBLIC_CLIENT_ID;
    this.clientSecret = configuredClientSecret || OLVA_REGISTRY_PUBLIC_CLIENT_SECRET;

    if (!configuredClientId || !configuredClientSecret) {
      this.logger.warn(
        '[OLVA] Se está usando la credencial PÚBLICA del portal de Olva (no es una credencial de FUSE). Si el courier entrega credenciales propias de convenio, configura OLVA_REGISTRY_CLIENT_ID y OLVA_REGISTRY_CLIENT_SECRET.',
      );
    }
  }

  async getToken(): Promise<string> {
    if (this.token && Date.now() < this.tokenExpiresAt - 60_000) {
      return this.token;
    }
    const res = await this.fetchImpl(`${this.baseUrl}/v1/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        grant_type: 'client_credentials',
        client_id: this.clientId,
        client_secret: this.clientSecret,
      }),
    });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new Error(`OLVA_TOKEN_FAILED: HTTP ${res.status} ${body.slice(0, 300)}`);
    }
    const json = (await res.json()) as { access_token?: string; expires_in?: number };
    if (!json.access_token) {
      throw new Error('OLVA_TOKEN_FAILED: respuesta sin access_token');
    }
    this.token = json.access_token;
    this.tokenExpiresAt = Date.now() + (json.expires_in ?? 900) * 1000;
    return this.token;
  }

  /**
   * Sondeo de solo lectura: POST /v1/token (client_credentials) con el estado
   * HTTP exacto. No lanza: devuelve el resultado para diagnóstico de credenciales.
   */
  async probeToken(): Promise<{ ok: boolean; httpStatus: number; message?: string }> {
    try {
      const res = await this.fetchImpl(`${this.baseUrl}/v1/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          grant_type: 'client_credentials',
          client_id: this.clientId,
          client_secret: this.clientSecret,
        }),
      });
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        return { ok: false, httpStatus: res.status, message: text.slice(0, 200) };
      }
      const json = (await res.json()) as { access_token?: string; expires_in?: number };
      if (!json.access_token) {
        return { ok: false, httpStatus: res.status, message: 'respuesta sin access_token' };
      }
      this.token = json.access_token;
      this.tokenExpiresAt = Date.now() + (json.expires_in ?? 900) * 1000;
      return { ok: true, httpStatus: res.status };
    } catch (err: any) {
      return { ok: false, httpStatus: 0, message: err.message };
    }
  }

  /**
   * Sondeo de credenciales OLVA_USER/OLVA_PASSWORD: login JSF de la extranet
   * corporativa (POST login.xhtml → cookie JSESSIONID). Solo reporta la
   * existencia de la sesión; la contraseña nunca se registra ni se devuelve.
   */
  async probeExtranet(): Promise<{
    ok: boolean;
    httpStatus: number;
    sessionEstablished?: boolean;
    message?: string;
  }> {
    const user = this.configService?.get<string>('OLVA_USER') || process.env.OLVA_USER;
    const password =
      this.configService?.get<string>('OLVA_PASSWORD') || process.env.OLVA_PASSWORD;
    if (!user || !password) {
      return { ok: false, httpStatus: 0, message: 'OLVA_USER/OLVA_PASSWORD no configurados' };
    }
    try {
      const form = new URLSearchParams({
        frmLoginExtranet: 'frmLoginExtranet',
        'frmLoginExtranet:txtUsuario': user,
        'frmLoginExtranet:txtClave': password,
        'frmLoginExtranet:loginButton': 'Ingresar',
      });
      const res = await this.fetchImpl(
        'https://wap.olvacourier.com/OlvaERP-Extranet/login.xhtml',
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
            Accept: 'text/html,application/xhtml+xml',
            'User-Agent': 'FUSE-Control-App/1.0',
          },
          body: form.toString(),
        },
      );
      const setCookie = res.headers.get('set-cookie') || '';
      const sessionEstablished = /JSESSIONID=([^;]+)/.test(setCookie);
      return {
        ok: res.ok && sessionEstablished,
        httpStatus: res.status,
        sessionEstablished,
        ...(res.ok && sessionEstablished
          ? {}
          : {
              message: sessionEstablished
                ? `login devolvió HTTP ${res.status}`
                : 'sin cookie JSESSIONID: usuario/clave rechazados',
            }),
      };
    } catch (err: any) {
      return { ok: false, httpStatus: 0, message: err.message };
    }
  }

  private async headers(): Promise<Record<string, string>> {
    const token = await this.getToken();
    return {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      Authorization: `Bearer ${token}`,
    };
  }

  private async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const headers = await this.headers();
    const res = await this.fetchImpl(`${this.baseUrl}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text().catch(() => '');
    if (!res.ok) {
      const err = new Error(
        `OLVA_REGISTRY_HTTP_${res.status}: ${method} ${path} → ${text.slice(0, 1000)}`,
      );
      (err as any).status = res.status;
      (err as any).body = text.slice(0, 2000);
      throw err;
    }
    try {
      return JSON.parse(text) as T;
    } catch {
      return text as unknown as T;
    }
  }

  createCart(person: OlvaRegistryPerson, shipmentModality = 'package'): Promise<OlvaRegistryCart> {
    return this.request('POST', '/v1/cart', {
      shipment_modality: shipmentModality,
      person: {
        document_type: person.documentType,
        document_number: person.documentNumber,
        first_names: person.firstNames,
        last_name: person.lastName ?? null,
        phone: person.phone,
        email: person.email ?? null,
      },
    });
  }

  setOrigin(cartId: string, origin: OlvaRegistryOrigin): Promise<unknown> {
    return this.request('PUT', `/v1/cart/${cartId}/origin`, {
      headquarter_id: origin.headquarterId,
      ubigeo_id: origin.ubigeoId,
      headquarter_name: origin.headquarterName,
      address: origin.address,
      ubigeo: origin.ubigeo,
      name: origin.name,
      show_insurance_option: origin.showInsuranceOption ?? true,
    });
  }

  setWhoPays(cartId: string, whoPays: OlvaPaymentModality): Promise<unknown> {
    return this.request('PUT', `/v1/cart/${cartId}/who-pays`, { who_pays: whoPays });
  }

  addItem(cartId: string, item: OlvaRegistryItem): Promise<unknown> {
    const d = item.destination;
    return this.request('POST', `/v1/cart/${cartId}/item`, {
      who_receive: {
        document_type: item.whoReceive.documentType,
        document_number: item.whoReceive.documentNumber,
        first_names: item.whoReceive.firstNames,
        last_name: item.whoReceive.lastName,
        ...(item.whoReceive.phone ? { phone: item.whoReceive.phone } : {}),
        ...(item.whoReceive.contactName ? { contact_name: item.whoReceive.contactName } : {}),
      },
      destination: {
        ubigeo_id: d.ubigeoId,
        // El registro exige `address` (campo canónico) + `reference` ≥ 3 caracteres;
        // `street` se mantiene por compatibilidad con variantes del endpoint.
        address: d.street,
        street: d.street,
        reference: d.reference,
        ...(d.addressCard ? { address_card: d.addressCard } : {}),
        ...(d.latitude !== undefined ? { latitude: d.latitude } : {}),
        ...(d.longitude !== undefined ? { longitude: d.longitude } : {}),
        delivery_type: d.deliveryType,
        ...(d.cargoFlag ? { cargo_flag: d.cargoFlag } : {}),
        ...(d.polygon ? { polygon: d.polygon } : {}),
        ...(d.officeId ? { office_id: d.officeId } : {}),
      },
      service: { return_charge: false, delivery_type: d.deliveryType },
      what_send: {
        shipment_type: item.whatSend.shipmentType,
        weight: item.whatSend.weight,
        fragile: item.whatSend.fragile,
        height: item.whatSend.height,
        width: item.whatSend.width,
        length: item.whatSend.length,
        article_id: item.whatSend.articleId,
        declared_value: item.whatSend.declaredValue,
        size_id: item.whatSend.sizeId ?? null,
        custom_size: item.whatSend.customSize ?? true,
        insurance_accepted: item.whatSend.insuranceAccepted ?? false,
      },
    });
  }

  updatePin(cartId: string, pin: string): Promise<unknown> {
    return this.request('PUT', `/v1/shipping-records/cart/${cartId}/pin`, { pin });
  }

  createOfflinePayment(cartId: string): Promise<unknown> {
    return this.request('POST', `/v1/cart/${cartId}/payment/tienda`, {});
  }

  getCart(cartId: string): Promise<OlvaRegistryCart> {
    return this.request('GET', `/v1/cart/${cartId}`);
  }

  generatePresale(cartId: string, payload: Record<string, unknown> = {}): Promise<unknown> {
    return this.request('POST', '/v1/presale/generate', { cart_id: cartId, session_id: cartId, ...payload });
  }

  async downloadLabel(cartId: string): Promise<OlvaRegistryLabel> {
    return this.request('GET', `/v1/shipping-records/cart/${cartId}/label`);
  }

  deleteCart(cartId: string): Promise<unknown> {
    return this.request('DELETE', `/v1/cart/${cartId}`);
  }

  /**
   * Cotización en vivo vía API del Registro de Envíos de Olva
   * (`service-registro-envios-prod.olvacourier.com`), sin depender de
   * `www.olvacourier.com/wp-admin/admin-ajax.php` (bloqueado por SiteGround
   * sgcaptcha desde IPs de datacenter).
   * Crea un carrito temporal con el RUC real de FUSE (aplica tarifa Olva
   * Emprendedores automáticamente) + SEDE LIMA (Independencia 150112), lee el
   * `pricing.amount` exacto y elimina el carrito en `finally`.
   */
  async quoteViaRegistry(input: {
    originUbigeo?: string;
    destinationUbigeo: string;
    destinationUbigeoId?: string;
    deliveryType?: 'D' | 'O';
    officeId?: string;
    shipmentType?: '1' | '2';
    weightKg?: number;
    lengthCm?: number;
    widthCm?: number;
    heightCm?: number;
  }): Promise<{
    amountPen: number;
    deliveryType: 'D' | 'O';
    originUbigeo: string;
    destinationUbigeo: string;
    source: string;
  }> {
    const originUbigeo = String(input.originUbigeo ?? '').trim() || '150112';
    const destinationUbigeo = String(input.destinationUbigeo ?? '').trim();
    const deliveryType: 'D' | 'O' = input.deliveryType === 'O' ? 'O' : 'D';
    const cleanOfficeId = String(input.officeId ?? '').trim();
    const isDoc = input.shipmentType === '1';

    let destUbigeoId = String(input.destinationUbigeoId ?? '').trim();
    let originUbigeoId = '1403'; // INDEPENDENCIA (150112)
    if (!destUbigeoId) {
      const cat = await this.ubigeos();
      const entries: OlvaUbigeoEntry[] = Array.isArray(cat?.data) ? cat.data : [];
      const destHit = entries.find((e) => String(e.ubigeo_code).trim() === destinationUbigeo);
      if (!destHit?.ubigeo_id) {
        throw new Error(
          `OLVA_QUOTE_NO_DESTINO: ubigeo ${destinationUbigeo} no existe en el catálogo oficial de Olva.`,
        );
      }
      destUbigeoId = String(destHit.ubigeo_id);
      const origHit = entries.find((e) => String(e.ubigeo_code).trim() === originUbigeo);
      if (origHit?.ubigeo_id) originUbigeoId = String(origHit.ubigeo_id);
    }

    let senderDoc = '20611213388';
    let senderName = 'FUSE APPAREL S.A.C.';
    let senderPhone = '997556605';
    const { identity } = resolveSenderIdentity();
    if (identity) {
      senderDoc = identity.document;
      senderName = identity.name;
      senderPhone = identity.phone;
    }
    const senderDocType: 'RUC' | 'DNI' = senderDoc.length === 11 ? 'RUC' : 'DNI';

    const cart = await this.createCart(
      {
        documentType: senderDocType,
        documentNumber: senderDoc,
        firstNames: senderName,
        lastName: null,
        phone: senderPhone,
        email: null,
      },
      'package',
    );
    const cartId = String(
      (cart as any)?.data?.session_id ?? (cart as any)?.session_id ?? '',
    ).trim();
    if (!cartId) {
      throw new Error('OLVA_QUOTE_CART_FAILED: Olva no devolvió session_id para cotizar.');
    }

    try {
      await this.setOrigin(cartId, {
        headquarterId: '43',
        ubigeoId: originUbigeoId,
        headquarterName: 'SEDE LIMA',
        address: 'AV. ARGENTINA 4458',
        ubigeo: 'LIMA - LIMA - INDEPENDENCIA',
        name: 'LIMA',
        showInsuranceOption: true,
      });
      await this.setWhoPays(cartId, 'ONLINE');

      const weight = Math.max(0.1, Number(input.weightKg ?? (isDoc ? 0.2 : 1)));
      const length = Math.min(110, Math.max(10, Number(input.lengthCm || (isDoc ? 20 : 25))));
      const width = Math.min(110, Math.max(10, Number(input.widthCm || (isDoc ? 15 : 16))));
      const height = Math.min(110, Math.max(2, Number(input.heightCm || (isDoc ? 2 : 15))));

      const itemRes: any = await this.addItem(cartId, {
        whoReceive: {
          documentType: 'DNI',
          documentNumber: '70519307',
          firstNames: 'COTIZACION',
          lastName: 'FUSE',
          phone: senderPhone,
        },
        destination: {
          ubigeoId: destUbigeoId,
          street: 'CALLE REFERENCIA 100',
          reference: 'REFERENCIA COTIZACION',
          deliveryType,
          ...(deliveryType === 'O' && cleanOfficeId ? { officeId: cleanOfficeId } : {}),
        },
        whatSend: {
          shipmentType: isDoc ? 1 : 2,
          weight,
          fragile: false,
          height,
          width,
          length,
          articleId: 227,
          declaredValue: 50,
          sizeId: null,
          customSize: true,
          insuranceAccepted: false,
        },
      });

      const rawAmount = Number(itemRes?.pricing?.amount ?? itemRes?.rate?.amount);
      if (!Number.isFinite(rawAmount) || rawAmount <= 0) {
        throw new Error(
          `OLVA_QUOTE_NO_AMOUNT: el registro de Olva no devolvió monto válido (${JSON.stringify(itemRes?.pricing ?? itemRes?.rate ?? {}).slice(0, 200)}).`,
        );
      }

      return {
        amountPen: Math.round(rawAmount * 100) / 100,
        deliveryType,
        originUbigeo,
        destinationUbigeo,
        source: 'https://service-registro-envios-prod.olvacourier.com (SEDE LIMA · Olva Emprendedores)',
      };
    } finally {
      await this.deleteCart(cartId).catch(() => undefined);
    }
  }

  /** Geocodificación oficial: autocompletado de dirección */
  private autocomplete(searchText: string): Promise<any> {
    return this.request('GET', `/v1/geo/autocomplete?search_text=${encodeURIComponent(searchText)}`);
  }

  private geoAddress(params: { place_id?: string; address?: string; ubigeo?: string }): Promise<any> {
    const qs = Object.entries(params)
      .filter(([, v]) => v)
      .map(([k, v]) => `${k}=${encodeURIComponent(String(v))}`)
      .join('&');
    return this.request('GET', `/v1/geo/address?${qs}`);
  }

  /** Catálogo REAL de ubigeos de Olva (1876 distritos · solo lectura). */
  ubigeos(): Promise<any> {
    return this.request('GET', '/v1/shipping-records/ubigeos');
  }

  /** Catálogo REAL de tiendas y agentes Olva (~428 oficinas en todo el Perú · solo lectura). */
  stores(): Promise<any> {
    return this.request(
      'GET',
      '/v1/shipping-records/destinations?mode=store&modality=package&ubigeo_code=150103',
    );
  }

  private homeDestinations(ubigeoCode: string): Promise<any> {
    return this.request(
      'GET',
      `/v1/shipping-records/destinations?mode=home&modality=package&ubigeo_code=${encodeURIComponent(ubigeoCode)}`,
    );
  }

  async resolveDestination(
    street: string,
    reference: string,
    context: OlvaDestinationContext = {},
  ): Promise<{
    ubigeoId: string;
    addressCard?: string;
    latitude?: number;
    longitude?: number;
    polygon?: string;
    cargoFlag?: string;
  }> {
    // 1) Autocompletado con progressive shortening (el proveedor es exigente:
    //    "Andromeda Oeste180" → sin resultados, "Andromeda" → OK).
    const tokens = street.trim().split(/\s+/);
    let prediction: any = null;
    for (let i = tokens.length; i >= 1 && !prediction; i--) {
      const attempt = await this.autocomplete(tokens.slice(0, i).join(' '));
      const preds = attempt?.data?.predictions || [];
      prediction = preds[0] || null;
    }

    // 2) Dirección estructurada (ubigeo + coordenadas + polígono)
    let geo: any = null;
    let geoFailure: Error | null = null;
    if (prediction) {
      try {
        const addr = await this.geoAddress({ place_id: prediction.place_id });
        geo = addr?.data ?? null;
      } catch (err: any) {
        geoFailure = err;
      }
      if (!geo?.ubigeo) {
        geoFailure = new Error('OLVA_GEO_NO_UBIGEO: la geocodificación no devolvió ubigeo');
      }
    } else {
      geoFailure = new Error(
        `OLVA_GEO_NO_MATCH: sin resultados de geocodificación para "${street}"`,
      );
    }

    // 3) Catálogo REAL de ubigeos de Olva: se usa tanto para validar que la
    //    geocodificación no haya devuelto otro departamento/distrito (ej.
    //    "Jr. Sanchez Cerro" en Ate, Lima → geocoder devolvió "Puquina,
    //    General Sanchez Cerro, Moquegua") como de respaldo directo.
    const catalog = ((await this.ubigeos())?.data ?? []) as OlvaUbigeoEntry[];
    const expectedFromCatalog = resolveUbigeoFromCatalog(catalog, context);
    const expectedRegion = parseRegionHint(context.province);

    let geoUbi = geo?.ubigeo
      ? catalog.find((u) => u.ubigeo_code === geo.ubigeo) ?? null
      : null;

    if (geo?.ubigeo && geoUbi) {
      const districtMismatch =
        expectedFromCatalog !== null &&
        geoUbi.ubigeo_code !== expectedFromCatalog.ubigeo_code;
      const regionMismatch =
        expectedFromCatalog === null &&
        Boolean(expectedRegion.text) &&
        normUbigeoText(geoUbi.department) !== expectedRegion.text &&
        normUbigeoText(geoUbi.province) !== expectedRegion.text;

      if (districtMismatch || regionMismatch) {
        this.logger.warn(
          `[OLVA][geo] Geocodificación descartada: devolvió ${geoUbi.district} / ${geoUbi.province} / ${geoUbi.department} (${geoUbi.ubigeo_code}), pero el destino real del pedido es «${[context.city, context.province].filter(Boolean).join(' · ')}».`,
        );
        geoFailure = new Error(
          `OLVA_GEO_REGION_MISMATCH: la geocodificación devolvió ${geoUbi.district} (${geoUbi.department}) para un pedido de ${[context.city, context.province].filter(Boolean).join(' · ')}`,
        );
        geo = null;
        geoUbi = null;
      }
    }

    if (!geo?.ubigeo) {
      if (!expectedFromCatalog) {
        const where = [context.city, context.province].filter(Boolean).join(' · ');
        throw new Error(
          `${geoFailure?.message ?? 'OLVA_GEO_NO_UBIGEO'} — y sin respaldo: ` +
            (where
              ? `el destino real «${where}» no coincide de forma única en el catálogo de ubigeos de Olva (ni la geocodificación ni el catálogo resuelven el distrito).`
              : 'la orden no trae ciudad/provincia reales con las que cruzar el catálogo de ubigeos de Olva.'),
        );
      }

      const cargoFlag = await this.cargoFlagFor(expectedFromCatalog.ubigeo_code);
      const addressCard =
        context.addressCard ||
        [street, reference, context.city, context.province, 'Perú'].filter(Boolean).join(', ');

      this.logger.log(
        `[OLVA][geo] Ubigeo resuelto desde el catálogo real: ${expectedFromCatalog.district} / ` +
          `${expectedFromCatalog.province} / ${expectedFromCatalog.department} (${expectedFromCatalog.ubigeo_code})`,
      );

      return {
        ubigeoId: String(expectedFromCatalog.ubigeo_id),
        addressCard,
        ...(typeof context.latitude === 'number' ? { latitude: context.latitude } : {}),
        ...(typeof context.longitude === 'number' ? { longitude: context.longitude } : {}),
        ...(cargoFlag ? { cargoFlag } : {}),
      };
    }

    // 4) ubigeo_id interno del registro
    if (!geoUbi?.ubigeo_id) {
      throw new Error(`OLVA_GEO_NO_UBIGEO_ID: ubigeo ${geo.ubigeo} sin id en el registro`);
    }

    // 5) cargo_flag / tamaño permitido para entrega a domicilio
    const cargoFlag = await this.cargoFlagFor(geo.ubigeo);

    const district = [geo.address, geoUbi.district, geoUbi.province, geoUbi.department, 'Perú']
      .filter(Boolean)
      .join(', ');

    return {
      ubigeoId: String(geoUbi.ubigeo_id),
      addressCard: district,
      latitude: geo.coordinates?.latitude,
      longitude: geo.coordinates?.longitude,
      polygon: geo.polygon ? String(geo.polygon) : undefined,
      cargoFlag,
    };
  }

  /** cargo_flag real del registro para un ubigeo (opcional: mejor esfuerzo). */
  private async cargoFlagFor(ubigeoCode: string): Promise<string | undefined> {
    try {
      const dests = await this.homeDestinations(ubigeoCode);
      const row = (dests?.data || []).find((d: any) => d.ubigeo_code === ubigeoCode);
      return row?.cargo_flag;
    } catch {
      // cargo_flag es opcional: la courier lo asume por defecto
      return undefined;
    }
  }
}
