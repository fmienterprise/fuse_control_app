import { ShopifyGraphqlClient } from './shopify-graphql.adapter';

export interface ShopifyOAuthOptions {
  shop?: string;
  scopes?: string | string[];
  allowAdminToken?: boolean;
}

export interface ShopifyGraphqlRequestOptions extends ShopifyOAuthOptions {
  apiVersion?: string;
  token?: string;
  signal?: AbortSignal;
}

interface CachedShopifyToken {
  token: string;
  expiresAt: number;
  fetchRef: typeof fetch;
}

/**
 * T57 — timeouts por defecto del cliente Shopify: 15 s para el intercambio
 * de token (JSON pequeño) y 30 s para las consultas GraphQL (pueden traer
 * lotes grandes). El caller puede imponer su propia señal y esa prevalece.
 */
const SHOPIFY_TOKEN_TIMEOUT_MS = 15_000;
const SHOPIFY_REQUEST_TIMEOUT_MS = 30_000;

function normalizeScopes(scopes?: string | string[]): string {
  if (!scopes) return '';
  const list = Array.isArray(scopes) ? scopes : scopes.split(',');
  return list
    .map((s) => s.trim())
    .filter(Boolean)
    .sort()
    .join(',');
}

/**
 * Cliente compartido OAuth + GraphQL de Shopify (solo lectura / consultas).
 * Mantiene una única caché de token OAuth en memoria para todo el proceso,
 * indexada por dominio de tienda, client_id y scopes solicitados.
 */
export class DefaultShopifyGraphqlClient implements ShopifyGraphqlClient {
  private static readonly tokenCache = new Map<string, CachedShopifyToken>();

  constructor(
    private readonly defaultOptions: {
      defaultShopDomain?: string;
      apiVersion?: string;
      scopes?: string | string[];
      allowAdminToken?: boolean;
    } = {},
  ) {}

  static clearTokenCache(): void {
    DefaultShopifyGraphqlClient.tokenCache.clear();
  }

  private resolveShop(shopOverride?: string, useDefaultFallback = true): string {
    const raw =
      shopOverride ??
      process.env.SHOPIFY_SHOP_DOMAIN ??
      (useDefaultFallback
        ? this.defaultOptions.defaultShopDomain ?? 'nwfbnx-x4.myshopify.com'
        : '');
    return String(raw || '').trim();
  }

  async getAccessToken(
    shopOrOptions?: string | ShopifyOAuthOptions,
    scopesArg?: string | string[],
  ): Promise<string> {
    const opts: ShopifyOAuthOptions =
      typeof shopOrOptions === 'string'
        ? { shop: shopOrOptions, scopes: scopesArg }
        : shopOrOptions ?? {};

    const allowAdminToken =
      opts.allowAdminToken ?? this.defaultOptions.allowAdminToken ?? true;

    if (
      allowAdminToken &&
      process.env.SHOPIFY_ADMIN_TOKEN &&
      process.env.SHOPIFY_ADMIN_TOKEN.trim() !== ''
    ) {
      return process.env.SHOPIFY_ADMIN_TOKEN.trim();
    }

    const shop = this.resolveShop(opts.shop, true);
    const clientId = process.env.SHOPIFY_CLIENT_ID;
    const clientSecret = process.env.SHOPIFY_CLIENT_SECRET;

    if (!shop || !clientId || !clientSecret) {
      throw new Error('SHOPIFY_NOT_CONFIGURED: faltan credenciales de Shopify en el entorno');
    }

    const scopesKey = normalizeScopes(opts.scopes ?? this.defaultOptions.scopes);
    const cacheKey = `${shop}::${clientId}::${scopesKey}`;
    const now = Date.now();
    const cached = DefaultShopifyGraphqlClient.tokenCache.get(cacheKey);
    if (
      cached &&
      cached.fetchRef === global.fetch &&
      now < cached.expiresAt - 60_000
    ) {
      return cached.token;
    }

    const payload: Record<string, string> = {
      client_id: clientId,
      client_secret: clientSecret,
      grant_type: 'client_credentials',
    };
    if (scopesKey) {
      payload.scope = scopesKey;
    }

    const res = await fetch(`https://${shop}/admin/oauth/access_token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(SHOPIFY_TOKEN_TIMEOUT_MS),
    });

    if (!res.ok) {
      const err: any = new Error(`SHOPIFY_OAUTH_ERROR: ${res.status} ${res.statusText}`);
      err.status = res.status;
      throw err;
    }

    const data = (await res.json()) as { access_token: string; expires_in?: number };
    const token = data.access_token;
    const expiresAt = now + (data.expires_in || 86400) * 1000;
    DefaultShopifyGraphqlClient.tokenCache.set(cacheKey, {
      token,
      expiresAt,
      fetchRef: global.fetch,
    });
    return token;
  }

  /**
   * Obtiene el token sin lanzar excepción cuando faltan variables de entorno
   * o falla el intercambio OAuth (para consumidores que degradan en silencio
   * como el poller de ventas o el listado de destinos).
   */
  async tryGetAccessToken(
    options: ShopifyOAuthOptions & {
      onOAuthHttpError?: (status: number) => void;
      onError?: (err: Error) => void;
    } = {},
  ): Promise<string | null> {
    const allowAdminToken =
      options.allowAdminToken ?? this.defaultOptions.allowAdminToken ?? true;

    if (
      allowAdminToken &&
      process.env.SHOPIFY_ADMIN_TOKEN &&
      process.env.SHOPIFY_ADMIN_TOKEN.trim() !== ''
    ) {
      return process.env.SHOPIFY_ADMIN_TOKEN.trim();
    }

    const shop = this.resolveShop(options.shop, false);
    const clientId = process.env.SHOPIFY_CLIENT_ID;
    const clientSecret = process.env.SHOPIFY_CLIENT_SECRET;

    if (!shop || !clientId || !clientSecret) {
      return null;
    }

    try {
      return await this.getAccessToken({
        shop,
        scopes: options.scopes,
        allowAdminToken,
      });
    } catch (err: any) {
      if (typeof err?.status === 'number' && options.onOAuthHttpError) {
        options.onOAuthHttpError(err.status);
      } else if (options.onError) {
        options.onError(err instanceof Error ? err : new Error(String(err)));
      }
      return null;
    }
  }

  /**
   * Ejecuta una consulta GraphQL devolviendo estado HTTP y cuerpo parseado
   * sin lanzar en códigos HTTP no exitosos (usado por poller y emisión).
   */
  async requestGraphql<T = any>(
    query: string,
    variables?: Record<string, any>,
    options: ShopifyGraphqlRequestOptions = {},
  ): Promise<{
    ok: boolean;
    status: number;
    statusText: string;
    body: { data?: T; errors?: any[] };
  }> {
    const shop = this.resolveShop(options.shop, true);
    const apiVersion =
      options.apiVersion ?? this.defaultOptions.apiVersion ?? '2024-10';
    const token =
      options.token ??
      (await this.getAccessToken({
        shop,
        scopes: options.scopes,
        allowAdminToken: options.allowAdminToken,
      }));

    const res = await fetch(`https://${shop}/admin/api/${apiVersion}/graphql.json`, {
      method: 'POST',
      headers: {
        'X-Shopify-Access-Token': token,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(
        variables !== undefined ? { query, variables } : { query },
      ),
      signal: options.signal ?? AbortSignal.timeout(SHOPIFY_REQUEST_TIMEOUT_MS),
    });

    if (!res.ok) {
      const errBody = await res.json().catch(() => ({}));
      return {
        ok: false,
        status: res.status,
        statusText: res.statusText || '',
        body: errBody,
      };
    }

    const body = (await res.json().catch(() => ({}))) as {
      data?: T;
      errors?: any[];
    };
    return {
      ok: true,
      status: res.status ?? 200,
      statusText: res.statusText || 'OK',
      body,
    };
  }

  async graphql<T = any>(
    query: string,
    variables?: Record<string, any>,
    options: ShopifyGraphqlRequestOptions = {},
  ): Promise<{ data?: T; errors?: any[] }> {
    const shop = this.resolveShop(options.shop, true);
    const apiVersion =
      options.apiVersion ?? this.defaultOptions.apiVersion ?? '2024-10';
    const token =
      options.token ??
      (await this.getAccessToken({
        shop,
        scopes: options.scopes,
        allowAdminToken: options.allowAdminToken,
      }));

    const res = await fetch(`https://${shop}/admin/api/${apiVersion}/graphql.json`, {
      method: 'POST',
      headers: {
        'X-Shopify-Access-Token': token,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ query, variables }),
      signal: options.signal ?? AbortSignal.timeout(SHOPIFY_REQUEST_TIMEOUT_MS),
    });

    if (!res.ok) {
      throw new Error(`SHOPIFY_HTTP_ERROR: ${res.status} ${res.statusText}`);
    }

    return res.json();
  }
}
