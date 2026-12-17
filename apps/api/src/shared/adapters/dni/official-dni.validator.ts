import {
  DniValidationCachePort,
  DniValidationVerdict,
  DniValidatorPort,
} from '../../ports/dni-validation.port';
import { sanitizeBsaleErrorDetail } from '../bsale/bsale-error-detail';

const DNI_LOOKUP_TIMEOUT_MS = 8000;

/**
 * APISPERU responde 200 con `success:false` cuando el DNI no está en el
 * registro ("No se encontraron resultados."). Esa no es una falla del
 * servicio: es el veredicto terminal de menor de edad / DNI inexistente y
 * debe cachearse para no gastar cuota ni reconsultar.
 */
function isRegistryNotFoundMessage(message: unknown): boolean {
  if (typeof message !== 'string') return false;
  const flat = message
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
  return /no se (encontraron|encuentra)|no existe|sin resultados|not found/.test(flat);
}

/** El valor exacto del secreto nunca viaja en un mensaje de error propagado. */
function redactSecretValue(message: unknown, secret: string): unknown {
  if (typeof message !== 'string' || !secret) return message;
  return message.split(secret).join('REDACTED');
}

/**
 * Un 200 solo es un veredicto VALID si trae un registro de persona con
 * nombre. Se acepta la misma tolerancia de forma que `parseReniecPersonName`
 * del adaptador de BSale (plana o envuelta en `data`, con los mismos alias),
 * sin duplicar su lógica de apellidos. Una respuesta malformada (p. ej. tras
 * un cambio de esquema del proveedor) es un error de servicio reintentable:
 * NO se cachea.
 */
function isRegistryPersonPayload(payload: unknown): boolean {
  if (!payload || typeof payload !== 'object') return false;
  const p = payload as Record<string, unknown>;
  const record =
    p.data && typeof p.data === 'object' ? (p.data as Record<string, unknown>) : p;
  const nombres = record.nombres ?? record.first_name ?? record.firstName;
  return typeof nombres === 'string' && nombres.trim() !== '';
}

export interface OfficialDniValidatorOptions {
  /** Plantilla de URL; si se omite se lee `DNI_LOOKUP_API_URL` en cada llamada. */
  baseUrl?: string;
  /** Token del proveedor; si se omite se lee `DNI_LOOKUP_API_TOKEN`. */
  token?: string;
  /** Caché de veredictos por DNI (protege la cuota mensual). */
  cache?: DniValidationCachePort | null;
}

/**
 * Verificador oficial de DNI contra un registro RENIEC-like (APISPERU).
 *
 * Reglas del negocio (usuaria, 16/12/2026):
 *  - 404/400/422 → el DNI no existe en el registro (menor de edad o
 *    inexistente): veredicto NOT_FOUND. Se cachea por DNI y NO se vuelve a
 *    consultar mientras el pedido no cambie de documento.
 *  - 200 con `success:false` u otro error del proveedor → error de servicio:
 *    NO se cachea, se puede reintentar.
 *  - 200 con datos → veredicto VALID con el payload crudo. El parseo del
 *    nombre oficial lo hace el adaptador de BSale (`parseReniecPersonName`).
 *
 * La plantilla de URL admite `{dni}` y `{token}` (APISPERU exige el token en
 * el query string: `.../dni/{dni}?token={token}`); el token viaja además como
 * `Authorization: Bearer`.
 */
export class OfficialDniValidator implements DniValidatorPort {
  constructor(private readonly options: OfficialDniValidatorOptions = {}) {}

  private resolveBaseUrl(): string {
    return (this.options.baseUrl ?? process.env.DNI_LOOKUP_API_URL ?? '').trim();
  }

  private resolveToken(): string {
    return (this.options.token ?? process.env.DNI_LOOKUP_API_TOKEN ?? '').trim();
  }

  isConfigured(): boolean {
    return this.resolveBaseUrl() !== '';
  }

  async validate(dni: string): Promise<DniValidationVerdict> {
    const normalized = (dni || '').replace(/\D/g, '');
    const baseUrl = this.resolveBaseUrl();
    if (!baseUrl) {
      throw new Error(
        `CLIENT_DNI_UNVERIFIED: No se pudo validar el DNI «${dni}» en RENIEC (verificador no configurado). Completa o corrige los datos del cliente en FUSE Control para emitir en BSale.`,
      );
    }

    const cache = this.options.cache ?? null;
    const cached = await cache?.find(normalized);
    if (cached) return cached;

    const token = this.resolveToken();
    const url = this.buildUrl(baseUrl, normalized, token);
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (token) headers.Authorization = `Bearer ${token}`;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), DNI_LOOKUP_TIMEOUT_MS);
    let response: Response;
    try {
      response = await fetch(url, {
        method: 'GET',
        headers,
        signal: controller.signal,
      });
    } catch (err: any) {
      throw new Error(
        `CLIENT_DNI_UNVERIFIED: No se pudo validar el DNI «${dni}» en RENIEC (${sanitizeBsaleErrorDetail(err?.message || err)}). Completa o corrige los datos del cliente en FUSE Control para emitir en BSale.`,
      );
    } finally {
      clearTimeout(timer);
    }

    // El registro oficial no tiene a la persona: menor de edad o DNI
    // inexistente. Veredicto terminal para este DNI (queda cacheado).
    if (response.status === 404 || response.status === 400 || response.status === 422) {
      const verdict = this.notFoundVerdict(normalized, baseUrl);
      await cache?.save(verdict);
      return verdict;
    }

    if (!response.ok) {
      throw new Error(
        `CLIENT_DNI_UNVERIFIED: El servicio RENIEC respondió HTTP ${response.status} para el DNI «${dni}». Completa o corrige los datos del cliente en FUSE Control para emitir en BSale.`,
      );
    }

    let payload: any;
    try {
      payload = await response.json();
    } catch {
      payload = null;
    }

    // 200 con success:false puede significar dos cosas muy distintas:
    //  - "No se encontraron resultados." → el DNI no existe en el registro
    //    (menor de edad): veredicto terminal, se cachea como NOT_FOUND.
    //  - token inválido u otro rechazo del proveedor → no dice nada sobre el
    //    DNI: error reintentable, NO se cachea.
    if (payload && typeof payload === 'object' && payload.success === false) {
      if (isRegistryNotFoundMessage(payload.message)) {
        const verdict = this.notFoundVerdict(normalized, baseUrl);
        await cache?.save(verdict);
        return verdict;
      }
      throw new Error(
        `CLIENT_DNI_UNVERIFIED: El servicio RENIEC rechazó la consulta del DNI «${dni}» (${sanitizeBsaleErrorDetail(redactSecretValue(payload.message, token))}). Completa o corrige los datos del cliente en FUSE Control para emitir en BSale.`,
      );
    }

    // Un 200 sin los campos del registro no es una persona válida: es un
    // error de servicio reintentable y jamás se cachea como veredicto.
    if (!isRegistryPersonPayload(payload)) {
      throw new Error(
        `CLIENT_DNI_UNVERIFIED: El servicio RENIEC respondió una respuesta inesperada para el DNI «${dni}». Inténtalo de nuevo más tarde o completa o corrige los datos del cliente en FUSE Control para emitir en BSale.`,
      );
    }

    const verdict: DniValidationVerdict = {
      dni: normalized,
      status: 'VALID',
      payload,
      source: this.sourceOf(baseUrl),
      checkedAt: new Date().toISOString(),
    };
    await cache?.save(verdict);
    return verdict;
  }

  private buildUrl(baseUrl: string, dni: string, token: string): string {
    let url = baseUrl.includes('{dni}')
      ? baseUrl.replace(/\{dni\}/g, encodeURIComponent(dni))
      : `${baseUrl}${encodeURIComponent(dni)}`;
    if (url.includes('{token}')) {
      if (!token) {
        throw new Error(
          'CLIENT_DNI_UNVERIFIED: el verificador oficial está configurado con {token} pero falta DNI_LOOKUP_API_TOKEN.',
        );
      }
      url = url.replace(/\{token\}/g, encodeURIComponent(token));
    }
    return url;
  }

  private notFoundVerdict(dni: string, baseUrl: string): DniValidationVerdict {
    return {
      dni,
      status: 'NOT_FOUND',
      payload: null,
      source: this.sourceOf(baseUrl),
      checkedAt: new Date().toISOString(),
    };
  }

  private sourceOf(baseUrl: string): string {
    try {
      return new URL(baseUrl).host;
    } catch {
      return 'registro-oficial';
    }
  }
}
