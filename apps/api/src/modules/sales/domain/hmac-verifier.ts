import * as crypto from 'crypto';

/**
 * Validador Criptográfico de Webhooks de Shopify
 * Corrige el defecto de odoo-stock-sync (evita el error ValueError por fromhex).
 * Shopify transmite X-Shopify-Hmac-SHA256 codificada en Base64.
 * La comparación se ejecuta en tiempo constante (timingSafeEqual) para prevenir ataques de temporización.
 */
export class HmacVerifier {
  public verify(rawBody: Buffer, hmacHeader: string, secret: string): boolean {
    if (!rawBody || !hmacHeader || !secret) {
      return false;
    }

    try {
      const computedBase64 = crypto
        .createHmac('sha256', secret)
        .update(rawBody)
        .digest('base64');

      const computedBuf = Buffer.from(computedBase64, 'utf-8');
      const headerBuf = Buffer.from(hmacHeader.trim(), 'utf-8');

      if (computedBuf.length !== headerBuf.length) {
        return false;
      }

      return crypto.timingSafeEqual(computedBuf, headerBuf);
    } catch {
      return false;
    }
  }
}
