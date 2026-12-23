import { BsaleHttpClient } from './bsale-erp.adapter';

// Host real de la API de BSale que usa FUSE (verificado contra /offices.json).
const BASE_FALLBACK = 'https://api.bsale.io/v1';
const MAX_BODY_SNIPPET = 300;

function token(): string {
  return process.env.BSALE_ACCESS_TOKEN || '';
}

function apiBase(): string {
  return process.env.BSALE_API_BASE || BASE_FALLBACK;
}

function snippet(text: string): string {
  const flat = (text || '').replace(/\s+/g, ' ').trim();
  return flat.length > MAX_BODY_SNIPPET ? `${flat.slice(0, MAX_BODY_SNIPPET)}…` : flat;
}

/**
 * Cliente HTTP compartido de BSale (misma token/base que usa el módulo de
 * inventario para el stock cada 5 minutos).
 * Invariante de honestidad: el error SIEMPLE conserva status + cuerpo de BSale
 * para poder reportar un BLOCKER real (auth/permisos) sin adivinar.
 */
export class DefaultBsaleHttpClient implements BsaleHttpClient {
  private baseHeaders(): Record<string, string> {
    return {
      access_token: token(),
      Accept: 'application/json',
    };
  }

  async get<T = any>(path: string): Promise<T> {
    const res = await fetch(`${apiBase()}${path}`, { headers: this.baseHeaders() });
    if (!res.ok) {
      const bodyText = typeof res.text === 'function' ? await res.text() : '';
      const err: any = new Error(
        `BSALE_HTTP_ERROR: ${res.status} ${res.statusText} | ${snippet(bodyText)}`,
      );
      err.status = res.status;
      throw err;
    }
    return res.json();
  }

  async post<T = any>(path: string, body: any): Promise<T> {
    const res = await fetch(`${apiBase()}${path}`, {
      method: 'POST',
      headers: { ...this.baseHeaders(), 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      throw new Error(
        `BSALE_HTTP_ERROR: ${res.status} ${res.statusText} | ${snippet(await res.text())}`,
      );
    }
    return res.json();
  }

  async patch<T = any>(path: string, body: any): Promise<T> {
    const res = await fetch(`${apiBase()}${path}`, {
      method: 'PATCH',
      headers: { ...this.baseHeaders(), 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      throw new Error(
        `BSALE_HTTP_ERROR: ${res.status} ${res.statusText} | ${snippet(await res.text())}`,
      );
    }
    return res.json();
  }

  async put<T = any>(path: string, body: any): Promise<T> {
    const res = await fetch(`${apiBase()}${path}`, {
      method: 'PUT',
      headers: { ...this.baseHeaders(), 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      throw new Error(
        `BSALE_HTTP_ERROR: ${res.status} ${res.statusText} | ${snippet(await res.text())}`,
      );
    }
    return res.json();
  }

  async delete<T = any>(path: string): Promise<T> {
    const res = await fetch(`${apiBase()}${path}`, {
      method: 'DELETE',
      headers: this.baseHeaders(),
    });
    if (!res.ok) {
      throw new Error(
        `BSALE_HTTP_ERROR: ${res.status} ${res.statusText} | ${snippet(await res.text())}`,
      );
    }
    const text = typeof res.text === 'function' ? await res.text() : '';
    if (!text.trim()) return {} as T;
    try {
      return JSON.parse(text) as T;
    } catch {
      return { raw: text } as T;
    }
  }
}
