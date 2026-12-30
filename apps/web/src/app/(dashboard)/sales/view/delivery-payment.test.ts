import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const source = readFileSync(fileURLToPath(new URL('./page.tsx', import.meta.url)), 'utf8');


test('S4: quote has a persisted editable delivery address used by guide emission', () => {
  assert.match(source, /data-testid="quote-delivery-address"/);
  assert.match(source, /const \[quoteDeliveryAddress, setQuoteDeliveryAddress\]/);
  assert.match(source, /deliveryAddress: quoteDeliveryAddress\.trim\(\)/);
  assert.match(source, /destinationAddress: quoteDeliveryAddress\.trim\(\)/);
});

test('S5/S6: paid shipping status and explicit payment line use real order lines', () => {
  assert.match(source, /data-testid="shipping-payment-status"/);
  assert.match(source, /Envío pagado/);
  assert.match(source, /Envío no pagado/);
  assert.match(source, /data-testid="payment-shipping-line"/);
  assert.match(source, /paidShippingLinesAmountPen/);
  // Sin línea de envío explícita el flete NO está pagado: nunca inferirlo
  // de grossTotal - productos, y el modo por defecto es pago en destino.
  assert.doesNotMatch(source, /inferredShippingPaidPen/);
  assert.doesNotMatch(source, /Sin información de pago de envío/);
  assert.match(source, /const hasShippingPaymentInfo = shippingLines\.length > 0;/);
  assert.match(source, /setShippingPaymentMode\('DESTINATION'\);[\s\S]*?grossTotal - productos/);
});

test('envío gratis solo desde S/ 500 (S/ 0.00 con < S/ 500 es pago en destino / PAGAR EN AGENCIA)', () => {
  // Shopify: LIMA Y CALLAO S/ 12.00 y ENVIO PROVINCIA S/ 17.00, gratis desde
  // S/ 500.00. Si una orden < S/ 500 llega con línea S/ 0.00 (ej. "PAGAR EN AGENCIA"),
  // NO es envío gratis ni PREPAID: debe quedar como Envío no pagado / DESTINATION.
  assert.match(source, /const isFreeShipping = order\?\.isFreeShipping === true;/);
  assert.match(source, /const effectivePaidShippingAmountPen = Number\(order\?\.paidShippingAmountPen \?\? 0\);/);
  assert.match(source, /order\?\.shippingPaymentMode === 'PREPAID'/);
  assert.doesNotMatch(source, />=\s*500\b/);
  assert.match(source, /'Envío gratis'/);
  assert.match(source, /isShippingAlreadyPaid \|\| isFreeShipping/);
  assert.match(source, /if \(order\.shippingPaymentMode === 'PREPAID'\)/);
  assert.doesNotMatch(source, /qualifiesFreeShipping|orderGrossTotalPen/);
});

test('modalidad fuera de Lima sale Envío a Provincia como en Shopify, aunque la guía haya persistido el carrier', () => {
  const fn = source.match(/function modalidadLabel[\s\S]*?\n\}/)?.[0] ?? '';
  assert.match(fn, /isProvinciaDestination\(order, destinationProvince\)/);
  assert.match(fn, /'Envío a Provincia'\s*:\s*'Envío a Lima'/);
  // El carrier se persiste al emitir la guía ('shalom'/'olva'): jamás debe
  // volver "Lima" una venta a provincia (bug TK05 con guía Shalom).
  assert.doesNotMatch(fn, /shippingCarrier/);
});

test('S9: address participates in destination suggestion and live quote', () => {
  assert.match(source, /params\.set\('addressCard', quoteDeliveryAddress\.trim\(\)\)/);
  assert.match(source, /addressCard: quoteDeliveryAddress\.trim\(\)/);
  assert.match(source, /quoteDeliveryAddress,\s*\n\s*\]/);
  assert.match(source, /olvaManualUbigeoRef/);
});

test('S8 return: both Volver actions use a validated internal returnTo path', () => {
  assert.equal((source.match(/router\.push\(salesReturnPath\)/g) ?? []).length, 2);
  assert.doesNotMatch(source, /router\.push\('\/sales'\)/);
  assert.match(source, /function resolveSalesReturnPath/);
  assert.match(source, /\/sales\(\?:\\\?|\$\)/);
});

test('Shalom quote hides destination zone and searches all destination agencies', () => {
  assert.match(source, /envioCarrier === 'olva' \? \(\s*<div className="lg:col-span-2">[\s\S]*?id="quote-zone"/);
  assert.match(source, /options=\{SHALOM_DEST_AGENCIES\.map/);
  assert.doesNotMatch(source, /SHALOM_DEST_AGENCIES\.filter\(\(a\) => a\.department/);
  assert.match(source, /searchPlaceholder="Buscar sucursal \(ej. Santa Clara, Ate, Trujillo…\)"/);
});

test('void confirmations show the BSale serial, not the internal document id', () => {
  // The order payload carries the real BSale correlative (p. ej. RT09-1092).
  assert.match(source, /bsaleSerialNumber\?: string \| null;/);
  // Single formatter prefers the serial and only falls back to #id.
  assert.match(source, /function bsaleDocRef\(/);
  assert.match(source, /const serial = String\(order\.bsaleSerialNumber \?\? ''\)\.trim\(\);/);
  assert.match(source, /return order\.bsaleDocumentId \? `#\$\{order\.bsaleDocumentId\}` : 'el comprobante';/);
  // Every void-confirmation copy uses the formatter instead of the raw id.
  assert.equal((source.match(/bsaleDocRef\(order\)/g) ?? []).length >= 4, true);
  assert.doesNotMatch(source, /comprobante RT en BSale <strong>\(#\{order\.bsaleDocumentId\}\)<\/strong>/);
  assert.doesNotMatch(source, /comprobante de envío anterior \(#\{order\.bsaleDocumentId\}\)/);
  assert.doesNotMatch(source, /comprobante BSale <strong>#\{order\.bsaleDocumentId\}<\/strong>/);
});

test('RT LN (documento 51) se trata como recojo y una venta BSale sin flujo no ofrece envío', () => {
  // Un único predicado compartido decide recojo (49 y 51); nunca comparar 49 a mano.
  assert.match(source, /import \{[^}]*isOperationalPickup[^}]*isPickupDocumentType[^}]*\} from '@\/lib\/shipping\/sales-operational-status'/);
  assert.match(source, /const isRecojo = isOperationalPickup\(order\.documentTypeId, order\.deliveryMode\);/);
  assert.doesNotMatch(source, /order\.documentTypeId !== 49/);

  // 540dc33 — el literal con 49 SOLO puede existir UNA vez en page.tsx y
  // únicamente en la línea de gate del CTA destructivo RT→Envío (mismo
  // contrato que pinean naysha Chain 6, INV-008 y Chain 6 pg-int). Una
  // segunda comparación ad-hoc con 49, una ocurrencia fuera de ese gate o un
  // truco de espaciado (sin espacios alrededor de `===`) lo dejan en rojo;
  // la clasificación de recojo sigue resolviéndose SOLO vía isOperationalPickup.
  assert.equal((source.match(/order\.documentTypeId === 49/g) ?? []).length, 1);
  assert.match(source, /!isBsaleVoided && isRecojo && order\.documentTypeId === 49 && canSwapOrReissue \? \(/);

  // Venta emitida directamente en BSale: sin flujo FUSE no hay acciones de envío.
  assert.match(source, /const isBsaleOnlyNoFlow = isBsaleNoFlowOrder\(order\);/);
  assert.match(source, /ctaLabel = 'Sin acciones en FUSE';/);
  assert.match(source, /heroTitle = 'Documento BSale emitido';/);
  assert.match(source, /aria-label="Sin flujo FUSE"/);
});
