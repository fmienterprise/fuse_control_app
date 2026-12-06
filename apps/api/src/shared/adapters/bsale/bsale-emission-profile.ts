/**
 * Perfil de emisión en BSale (HU-004) — DESCUBIERTO de la instancia configurada.
 *
 * DIRECTIVA DEL USUARIO: el sistema debe LEER los productos, variantes y
 * metadatos de DONDE ESTÉ CONFIGURADO; no existen ids hardcodeados como
 * fuente de verdad. La resolución de ids vive en
 * `BsaleInstanceMetadataService` (descubrimiento dinámico por criterio de
 * nombre/código) y este módulo aporta SOLO:
 *   1. el fallback final por variables de entorno (BSALE_*_ID), y
 *   2. los tipos/errores compartidos del perfil.
 *
 * Referencias de ids (solo documental, no se usan como default):
 *   - shopify_sale.py (producción FUSE): doc 49/50 · oficina 3 · vendedor 8 ·
 *     lista 4 · pago 14 · taxes/1.json (IGV 18%, code 1000).
 *   - scripts/run-sandbox-verification.ts (DEMO CPN 18618): doc 88 ·
 *     oficina 1 · lista 22 · pago 1 · sin sellerId.
 * El mismo código emite en DEMO o producción apuntando el token a cada
 * instancia: los ids los decide la instancia viva, no el repositorio.
 */
export interface BsaleEmissionProfile {
  /** Tipo BSale para pedidos clasificados FUSE 49 (Recojo Lima Norte). */
  docTypeRecojo: number;
  /** Tipo BSale para pedidos clasificados FUSE 50 (Envío). */
  docTypeEnvio: number;
  officeId: number;
  /** Omitido (undefined) cuando la instancia no expone un vendedor por nombre. */
  sellerId?: number;
  priceListId: number;
  paymentTypeId: number;
  taxId: string;
}

/**
 * Resolvedor del perfil de emisión contra la instancia BSale configurada.
 * Implementación principal: BsaleInstanceMetadataService (descubrimiento
 * dinámico). Fallback: EnvFallbackProfileResolver (solo variables de entorno).
 */
export interface BsaleEmissionProfileResolver {
  resolve(): Promise<BsaleEmissionProfile>;
}

/** Configuración irresoluble: la instancia/entorno no permite emitir sin adivinar. */
export class BsaleConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BsaleConfigError';
  }
}

function intFromEnv(value: string | undefined): number | undefined {
  if (!value || !/^\d+$/.test(value.trim())) return undefined;
  return Number(value.trim());
}

/**
 * Fallback final: SOLO variables de entorno, sin ids por defecto.
 * Devuelve las claves que existan y sean válidas; el resto lo decide
 * (o reclama) el descubrimiento de instancia.
 */
export function loadBsaleEmissionProfile(
  env: NodeJS.ProcessEnv = process.env,
): Partial<BsaleEmissionProfile> {
  const partial: Partial<BsaleEmissionProfile> = {};
  const docTypeRecojo = intFromEnv(env.BSALE_DOC_TYPE_RECOJO);
  if (docTypeRecojo !== undefined) partial.docTypeRecojo = docTypeRecojo;
  const docTypeEnvio = intFromEnv(env.BSALE_DOC_TYPE_ENVIO);
  if (docTypeEnvio !== undefined) partial.docTypeEnvio = docTypeEnvio;
  const officeId = intFromEnv(env.BSALE_OFFICE_ID);
  if (officeId !== undefined) partial.officeId = officeId;
  const sellerId = intFromEnv(env.BSALE_SELLER_ID);
  if (sellerId !== undefined) partial.sellerId = sellerId;
  const priceListId = intFromEnv(env.BSALE_PRICE_LIST_ID);
  if (priceListId !== undefined) partial.priceListId = priceListId;
  const paymentTypeId = intFromEnv(env.BSALE_PAYMENT_TYPE_ID);
  if (paymentTypeId !== undefined) partial.paymentTypeId = paymentTypeId;
  if (env.BSALE_TAX_ID?.trim()) partial.taxId = env.BSALE_TAX_ID.trim();
  return partial;
}

/** Exige el conjunto mínimo para emitir; nunca inventa ids faltantes. */
export function requireCompleteProfile(
  partial: Partial<BsaleEmissionProfile>,
  source: string,
): BsaleEmissionProfile {
  const missing = (
    [
      ['docTypeRecojo', partial.docTypeRecojo],
      ['docTypeEnvio', partial.docTypeEnvio],
      ['officeId', partial.officeId],
      ['priceListId', partial.priceListId],
      ['paymentTypeId', partial.paymentTypeId],
      ['taxId', partial.taxId],
    ] as Array<[string, unknown]>
  )
    .filter(([, value]) => value === undefined || value === null || value === '')
    .map(([key]) => key);
  if (missing.length) {
    throw new BsaleConfigError(
      `BSALE_CONFIG_UNRESOLVED: perfil de emisión incompleto desde ${source} (faltan: ${missing.join(', ')}). ` +
        'Sin descubrimiento de instancia ni overrides no se emite: nunca se adivinan ids.',
    );
  }
  return partial as BsaleEmissionProfile;
}

/** Fallback cuando el descubrimiento no está inyectado (tests / arranque degradado). */
export class EnvFallbackProfileResolver implements BsaleEmissionProfileResolver {
  constructor(private readonly env: NodeJS.ProcessEnv = process.env) {}

  async resolve(): Promise<BsaleEmissionProfile> {
    return requireCompleteProfile(loadBsaleEmissionProfile(this.env), 'variables de entorno');
  }
}
