import {
  CONTRACT_DROP_COLUMNS,
  CONTRACT_KEEP_COLUMNS,
  compareLegacyToStored,
  hasShipmentData,
  mapCourierCodes,
  mapLegacyRowToOrder,
  mapLegacyRowToShipment,
  shipmentExclusionReason,
} from './dual-write-orders.service';

/**
 * Fase 4 (T6) — el dual-write fue RETIRADO (0 call sites); este módulo
 * conserva el ÚNICO mapa §4.2 compartido por el backfill, la paridad y las
 * guardias del DROP. Este spec pinea ese contrato: que el mapa de cada
 * columna sea el que la migración del contract exige, para que backfill,
 * paridad y DROP no puedan divergir jamás.
 *
 * (El DualWriteOrdersService que este archivo probaba en Fase 2 fue
 * retirado con la feature — sus aserciones se fueron con él.)
 */

const legacyRow = (over: Record<string, any> = {}) => ({
  id: '11111111-1111-4111-8111-111111111111',
  shopifyOrderId: '6190482190',
  orderNumber: '#1750',
  salesId: 'SHOPIFY-6190482190',
  source: 'SHOPIFY',
  channel: 'WEB',
  state: 'COMPLETED',
  documentTypeId: 50,
  shippingServiceVariantId: 453,
  bsaleDocumentId: 7771,
  bsaleSerialNumber: 'B001-007771',
  sellerId: 8,
  grossTotalPen: '173.44',
  errorCode: null,
  reviewContext: null,
  paidAt: new Date('2026-11-20T10:05:00.000Z'),
  shopifyCreatedAt: new Date('2026-11-20T10:00:00.000Z'),
  createdAt: new Date('2026-11-20T10:01:00.000Z'),
  updatedAt: new Date('2026-11-21T09:00:00.000Z'),
  customerName: 'María Fernanda Ríos',
  customer_phone: '926599753',
  customerDniRuc: '72849102',
  customer_document_type: 'DNI',
  customer_document_number: '72849102',
  sales_channel: 'INSTAGRAM',
  seller_name: 'lounge.fly',
  customer_instagram: '@lounge.fly',
  fraud_hold: false,
  fraud_hold_reason: null,
  fraud_hold_by: null,
  fraud_hold_at: null,
  fraud_hold_released_by: null,
  fraud_hold_released_at: null,
  shipping_flow_state: 'QUOTE_CONFIRMED',
  delivery_mode: 'home_delivery',
  shipping_carrier: 'olva',
  shipping_guide_number: '01439999-26',
  shipping_ose_id: '109166537',
  shipping_emission_source: 'fuse',
  shipping_emitted_at: new Date('2026-11-22T15:00:00.000Z'),
  shipping_dispatch_serial: 'DC01',
  shipping_dispatch_retry: false,
  responsibleName: 'Farid',
  responsibleAt: new Date('2026-11-22T14:00:00.000Z'),
  shipping_security_code: null,
  shipping_shalom_clave: null,
  shipping_document_url: 'shipping-docs/olva/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.pdf',
  shipping_tracking_snapshot: null,
  customer_address: 'Av. Los Olivos 123',
  delivery_address2_raw: '| -12.05,-77.04',
  customer_district: 'Independencia',
  customer_province: 'Lima',
  delivery_region: 'Lima',
  delivery_zip: '15000',
  delivery_latitude: -12.05,
  delivery_longitude: -77.04,
  delivery_branch_id: null,
  delivery_branch_name: null,
  delivery_branch_address: null,
  delivery_branch_department: null,
  delivery_branch_found: false,
  quote_bulto: 'caja_xs',
  quote_zona: 'lima',
  quote_tariff_pen: 'S/ 12.00',
  delivery_courier: 'olva',
  customer_carrier_hint: null,
  delivery_choice_source: 'attributes',
  delivery_choice_conflict: false,
  ...over,
});

describe('mapa §4.2 — consolidación de orders (legado → modelo tipado)', () => {
  it('campos escalares del núcleo fiscal y de cliente llegan con el mismo valor', () => {
    const order = mapLegacyRowToOrder(legacyRow());
    expect(order.salesId).toBe('SHOPIFY-6190482190');
    expect(order.orderNumber).toBe('#1750');
    expect(order.documentTypeId).toBe(50);
    expect(order.grossTotalPen).toBe('173.44');
    expect(order.customerName).toBe('María Fernanda Ríos');
    expect(order.customerPhone).toBe('926599753');
    expect(order.errorCode).toBeNull();
  });

  it('customer doc: 3→2 — customerDniRuc gana, con fallback al document_number', () => {
    expect(mapLegacyRowToOrder(legacyRow()).customerDocNumber).toBe('72849102');
    expect(
      mapLegacyRowToOrder(
        legacyRow({ customerDniRuc: null, customer_document_number: '44556677' }),
      ).customerDocNumber,
    ).toBe('44556677');
    expect(mapLegacyRowToOrder(legacyRow()).customerDocType).toBe('DNI');
  });

  it('§2.1 social handle: instagram ?? seller_name, sin el @ del vendedor como tal', () => {
    expect(mapLegacyRowToOrder(legacyRow()).customerSocialHandle).toBe('@lounge.fly');
    const whatsapp = mapLegacyRowToOrder(
      legacyRow({ sales_channel: 'WHATSAPP', seller_name: '926599753', customer_instagram: null }),
    );
    expect(whatsapp.customerSocialHandle).toBe('926599753');
    expect(whatsapp.salesChannel).toBe('WHATSAPP');
  });

  it('fraud: 6→2 — booleano + meta JSONB con las 5 claves', () => {
    const held = mapLegacyRowToOrder(
      legacyRow({
        fraud_hold: true,
        fraud_hold_reason: 'contracargo',
        fraud_hold_by: 'SA',
        fraud_hold_at: new Date('2026-11-23T10:00:00.000Z'),
        fraud_hold_released_by: null,
        fraud_hold_released_at: null,
      }),
    );
    expect(held.isFraudHeld).toBe(true);
    expect(held.fraudHoldMeta).toEqual({
      reason: 'contracargo',
      heldBy: 'SA',
      heldAt: new Date('2026-11-23T10:00:00.000Z'),
      releasedBy: null,
      releasedAt: null,
    });
  });
});

describe('mapa §4.2 — consolidación de order_shipments (solo logística)', () => {
  it('sin datos de logística (POS doc 10) → null y exclusión con motivo', () => {
    const pos = legacyRow({
      documentTypeId: 10,
      channel: 'TIENDA',
      shipping_flow_state: null,
      delivery_mode: null,
      shipping_carrier: null,
      shipping_guide_number: null,
      shipping_ose_id: null,
      shipping_emission_source: null,
      shipping_emitted_at: null,
      shipping_dispatch_serial: null,
      responsibleName: null,
      responsibleAt: null,
      shipping_document_url: null,
      customer_address: null,
      delivery_address2_raw: null,
      customer_district: null,
      customer_province: null,
      delivery_region: null,
      delivery_zip: null,
      delivery_latitude: null,
      delivery_longitude: null,
      delivery_branch_found: null,
      quote_bulto: null,
      quote_zona: null,
      quote_tariff_pen: null,
      delivery_courier: null,
      delivery_choice_source: null,
    });
    expect(hasShipmentData(pos)).toBe(false);
    expect(mapLegacyRowToShipment(pos)).toBeNull();
    expect(shipmentExclusionReason(pos)).toBe('sin datos de logística (doc 10 mostrador POS)');
  });

  it('con logística → shipment con escalares, destination (13→1) y quote (7→1)', () => {
    const shipment = mapLegacyRowToShipment(legacyRow())!;
    expect(shipment.flowState).toBe('QUOTE_CONFIRMED');
    expect(shipment.carrier).toBe('olva');
    expect(shipment.guideNumber).toBe('01439999-26');
    expect(shipment.dispatchSerial).toBe('DC01');
    expect(shipment.documentStorageKey).toBe(
      'shipping-docs/olva/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.pdf',
    );
    expect(shipment.documentSha256).toBe(
      'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    );
    expect(shipment.destination).toEqual({
      address: 'Av. Los Olivos 123',
      address2Raw: '| -12.05,-77.04',
      district: 'Independencia',
      province: 'Lima',
      region: 'Lima',
      zip: '15000',
      coords: { lat: -12.05, lng: -77.04 },
      branch: { id: null, name: null, address: null, department: null, found: false },
    });
    expect(shipment.quote).toEqual({
      bulto: 'caja_xs',
      zona: 'lima',
      tariffPen: 'S/ 12.00',
      courier: 'olva',
      carrierHint: null,
      choiceSource: 'attributes',
      choiceConflict: false,
    });
  });

  it('§2.2 códigos courier agnósticos: Shalom = cvc + pin; Olva = pin 4 dígitos en security', () => {
    expect(
      mapCourierCodes(legacyRow({ shipping_carrier: 'shalom', shipping_security_code: 'T9H7', shipping_shalom_clave: '5688' })),
    ).toEqual({ courierVerificationCode: 'T9H7', pickupPin: '5688' });
    expect(
      mapCourierCodes(legacyRow({ shipping_carrier: 'olva', shipping_security_code: '2212', shipping_shalom_clave: null })),
    ).toEqual({ courierVerificationCode: null, pickupPin: '2212' });
    expect(
      mapCourierCodes(legacyRow({ shipping_carrier: 'olva', shipping_security_code: 'AB12', shipping_shalom_clave: null })),
    ).toEqual({ courierVerificationCode: 'AB12', pickupPin: null });
  });
});

describe('compareLegacyToStored — la paridad campo por campo que exige 0 discrepancias', () => {
  it('espejo exacto → todo match (escalares y cada clave JSONB)', () => {
    const row = legacyRow();
    const order = mapLegacyRowToOrder(row);
    const shipment = mapLegacyRowToShipment(row)!;
    const comparisons = compareLegacyToStored(row, order, shipment);
    expect(comparisons.length).toBeGreaterThan(0);
    expect(comparisons.filter((c) => c.status !== 'match')).toEqual([]);
  });

  it('valor alterado en el hogar nuevo → mismatch con campo y ambos valores', () => {
    const row = legacyRow();
    const order = mapLegacyRowToOrder(row);
    const tamperedShipment = {
      ...mapLegacyRowToShipment(row)!,
      destination: { ...mapLegacyRowToShipment(row)!.destination, district: 'San Isidro' },
    };
    const comparisons = compareLegacyToStored(row, order, tamperedShipment);
    const district = comparisons.find((c) => c.field === 'order_shipments.destination.district');
    expect(district?.status).toBe('mismatch');
    expect(district?.stored).toBe('San Isidro');
  });
});

describe('contract — la partición del DROP (44 fuera / 24 se quedan) no se solapa', () => {
  it('CONTRACT_DROP_COLUMNS y CONTRACT_KEEP_COLUMNS disjuntas y cubren las 68 legadas', () => {
    const drop = new Set(CONTRACT_DROP_COLUMNS);
    const keep = new Set(CONTRACT_KEEP_COLUMNS);
    expect(CONTRACT_DROP_COLUMNS.length).toBe(44);
    expect(CONTRACT_KEEP_COLUMNS.length).toBe(24);
    for (const col of drop) expect(keep.has(col)).toBe(false);
  });

  it('customer_phone se conserva (add-only declarado) y shipping_document_url se dropea (DB-02)', () => {
    expect(CONTRACT_KEEP_COLUMNS).toContain('customer_phone');
    expect(CONTRACT_DROP_COLUMNS).toContain('shipping_document_url');
    expect(CONTRACT_DROP_COLUMNS).toContain('seller_name');
    expect(CONTRACT_DROP_COLUMNS).toContain('quote_tariff_pen');
  });
});
