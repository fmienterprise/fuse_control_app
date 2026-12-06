import test from 'node:test';
import assert from 'node:assert/strict';
import {
  extractBsaleSerialNumber,
  formatBsaleSaleReference,
  formatDispatchReference,
} from './bsale-references.ts';

test('extractBsaleSerialNumber returns real serialNumber and rejects internal Doc # placeholders', () => {
  assert.equal(extractBsaleSerialNumber({ serialNumber: 'F001-00012345' }), 'F001-00012345');
  assert.equal(
    extractBsaleSerialNumber({ serialNumber: null, raw: { serialNumber: 'B001-0000099' } }),
    'B001-0000099',
  );
  assert.equal(extractBsaleSerialNumber({ serialNumber: 'Doc #98765' }), null);
  assert.equal(extractBsaleSerialNumber({ serialNumber: '   ' }), null);
  assert.equal(extractBsaleSerialNumber(null), null);
});

test('venta con correlativo: displays real BSale serialNumber as copyable value', () => {
  const ref = formatBsaleSaleReference({
    bsaleDocumentId: 4412,
    serialNumber: 'F001-00012345',
    correlativeLoaded: true,
  });
  assert.equal(ref.text, 'F001-00012345');
  assert.equal(ref.copyValue, 'F001-00012345');
  assert.equal(ref.isFallback, false);
});

test('venta sin correlativo: displays honest fallback Comprobante sin correlativo', () => {
  const ref = formatBsaleSaleReference({
    bsaleDocumentId: 4412,
    serialNumber: null,
    correlativeLoaded: true,
  });
  assert.equal(ref.text, 'Comprobante sin correlativo');
  assert.equal(ref.copyValue, null);
  assert.equal(ref.isFallback, true);
});

test('venta con comprobante mientras carga correlativo: shows loading text without inventing serial', () => {
  const ref = formatBsaleSaleReference({
    bsaleDocumentId: 4412,
    serialNumber: null,
    correlativeLoaded: false,
  });
  assert.equal(ref.text, 'Consultando correlativo…');
  assert.equal(ref.copyValue, null);
  assert.equal(ref.isFallback, true);
});

test('venta sin comprobante: displays honest fallback Sin comprobante emitido', () => {
  const ref = formatBsaleSaleReference({
    bsaleDocumentId: null,
    serialNumber: null,
    correlativeLoaded: false,
  });
  assert.equal(ref.text, 'Sin comprobante emitido');
  assert.equal(ref.copyValue, null);
  assert.equal(ref.isFallback, true);
});

test('despacho con guía+courier: displays guide and uppercase carrier (OLVA / SHALOM)', () => {
  const olva = formatDispatchReference({
    isPickup: false,
    shippingGuideNumber: '46003746-26',
    shippingCarrier: 'olva',
  });
  assert.equal(olva.text, '46003746-26 · OLVA');
  assert.equal(olva.copyValue, '46003746-26');
  assert.equal(olva.isFallback, false);

  const shalom = formatDispatchReference({
    isPickup: false,
    shippingGuideNumber: ' 88991122 ',
    shippingCarrier: 'shalom',
  });
  assert.equal(shalom.text, '88991122 · SHALOM');
  assert.equal(shalom.copyValue, '88991122');
  assert.equal(shalom.isFallback, false);
});

test('despacho sin guía (envío): displays honest fallback Sin guía emitida', () => {
  const ref = formatDispatchReference({
    isPickup: false,
    shippingGuideNumber: null,
    shippingCarrier: 'olva',
  });
  assert.equal(ref.text, 'Sin guía emitida');
  assert.equal(ref.copyValue, null);
  assert.equal(ref.isFallback, true);
});

test('recojo en tienda: displays No aplica when there is no courier guide', () => {
  const ref = formatDispatchReference({
    isPickup: true,
    shippingGuideNumber: null,
    shippingCarrier: null,
  });
  assert.equal(ref.text, 'No aplica');
  assert.equal(ref.copyValue, null);
  assert.equal(ref.isFallback, true);
});
