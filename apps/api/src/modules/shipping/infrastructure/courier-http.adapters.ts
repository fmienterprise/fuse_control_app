import { Injectable } from '@nestjs/common';
import { ShalomHttpClient } from '../../../shared/adapters/shalom/shalom-http.client';
import { OlvaRegistryClient } from '../../../shared/adapters/olva/olva-registry.client';
import {
  CourierDocumentHttpPort,
  CourierProbePort,
} from '../application/ports/courier-clients.port';

/**
 * Cliente HTTP del documento de courier (rótulo Shalom + descargas públicas)
 * con timeout honesto: la URL pública se baja aquí, en infraestructura.
 */
@Injectable()
export class CourierDocumentHttpAdapter implements CourierDocumentHttpPort {
  constructor(private readonly http: ShalomHttpClient) {}

  post<T = any>(path: string, body: Record<string, unknown>): Promise<T> {
    return this.http.post<T>(path, body) as Promise<T>;
  }

  getBinary(path: string): Promise<{ status: number; contentType: string; body: Buffer }> {
    return this.http.getBinary(path);
  }

  /** Descarga pública (URL real de la courier) con timeout honesto. */
  async fetchPublicDocument(url: string): Promise<{
    status: number;
    contentType: string;
    body: Buffer;
  }> {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(20_000) });
      return {
        status: r.status,
        contentType: r.headers.get('content-type') || 'application/octet-stream',
        body: Buffer.from(await r.arrayBuffer()),
      };
    } catch {
      return { status: 0, contentType: 'application/octet-stream', body: Buffer.alloc(0) };
    }
  }
}

/** Verificación de credenciales por courier (estado HTTP exacto). */
@Injectable()
export class CourierProbeAdapter implements CourierProbePort {
  constructor(
    private readonly http: ShalomHttpClient,
    private readonly registry: OlvaRegistryClient,
  ) {}

  probeSession(): Promise<{ ok: boolean; httpStatus?: number; message?: string }> {
    return this.http.probeSession();
  }

  probeToken(): Promise<{ ok: boolean; httpStatus: number; message?: string }> {
    return this.registry.probeToken();
  }

  probeExtranet(): Promise<{ ok: boolean; httpStatus?: number; message?: string }> {
    return this.registry.probeExtranet();
  }
}
