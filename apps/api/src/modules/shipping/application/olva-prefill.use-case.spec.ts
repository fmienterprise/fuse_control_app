import { NotFoundException } from '@nestjs/common';
import { OlvaPrefillUseCase } from './olva-prefill.use-case';

/**
 * T54 (S1) — regresión de uso para `GET /shipping/shipments/:orderNumber/olva-prefill`
 * (S8/T8a): el PII que viaja al autocompletar registrodeenvios.olvacourier.com.
 *
 * Caso de uso REAL con el puerto de datos mockeadado y el proveedor de
 * detalles de emisión simulado. Fija:
 *  · el payload EXACTO (claves idénticas, sin campos de más — ningún PII
 *    del pedido/proveedor que no esté documentado se filtra);
 *  · saneamiento: teléfono sin prefijo +51, documento solo dígitos,
 *    nombre partido en nombres/apellidos;
 *  · el camino 404 cuando el pedido no existe (sin tocar el resto de puertos).
 */
const ORDER_ID = '11111111-1111-4111-8111-111111111111';
const ORDER_NUMBER = '#1750';

const ORDER = {
  id: ORDER_ID,
  orderNumber: ORDER_NUMBER,
  salesId: 'SHOPIFY-99001750',
  customerName: 'Ana Maria Perez Gomez',
  customerDniRuc: '71234567',
  grossTotalPen: '149.90',
  customerPhone: null,
  customerAddress: null,
  customerDistrict: null,
  customerProvince: null,
  shippingGuideNumber: null,
  quoteBulto: null,
  // Campos que JAMÁS deben aparecer en el payload de la courier.
  customerEmail: 'ana.correo@ejemplo.com',
  paymentMethod: 'tarjeta-visa',
};

const PREFILL_ROW = {
  customer_phone: '+51 949167087',
  customer_address: 'Av. Los Próceres 450',
  customer_district: 'Puente Piedra',
  customer_province: 'Lima',
  quote_bulto: 'Caja S',
  delivery_mode: null,
  delivery_branch_id: null,
  delivery_branch_name: null,
  delivery_branch_address: null,
  shipping_security_code: null,
  shipping_guide_number: null,
  // Dato interno que no viaja a la courier.
  customer_notes: 'nota interna privada',
};

const makeData = (order: any = ORDER, prefillRow: any = PREFILL_ROW) => ({
  findOrderWindow: jest.fn().mockImplementation(async () => {
    if (!order) {
      throw new NotFoundException(
        `Orden ${ORDER_NUMBER} no encontrada en el journal de pedidos`,
      );
    }
    return { order, idx: 0 };
  }),
  findPrefillRow: jest.fn().mockResolvedValue(prefillRow),
});

const makeProvider = (details: any = undefined) => ({
  getDetails: jest.fn().mockResolvedValue(
    details ?? {
      street: 'Calle Shopify 999',
      reference: 'Frente al parque',
      city: 'Otro distrito',
      province: 'Otra provincia',
      receiverPhone: '987654321',
      // PII del proveedor que el caso de uso NO debe propagar.
      receiverEmail: 'ana.correo@ejemplo.com',
    },
  ),
});

const build = (data: any, provider?: any) =>
  new OlvaPrefillUseCase(data as any, provider as any);

/** Identidad del remitente desde FUSE_SENDER_* (se restaura tras cada test). */
const SENDER_KEYS = [
  'FUSE_SENDER_NAME',
  'FUSE_SENDER_DOCUMENT',
  'FUSE_SENDER_PHONE',
  'FUSE_SENDER_LAST_NAME',
  'FUSE_SENDER_MIDDLE_NAME',
] as const;
const ORIGINAL_SENDER: Record<string, string | undefined> = {};
for (const key of SENDER_KEYS) ORIGINAL_SENDER[key] = process.env[key];

const restoreSenderEnv = () => {
  for (const key of SENDER_KEYS) {
    if (ORIGINAL_SENDER[key] === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = ORIGINAL_SENDER[key];
    }
  }
};

const setSenderEnv = () => {
  process.env.FUSE_SENDER_NAME = 'FUSE APPAREL S.A.C.';
  process.env.FUSE_SENDER_DOCUMENT = '20611213388';
  process.env.FUSE_SENDER_PHONE = '997556605';
  delete process.env.FUSE_SENDER_LAST_NAME;
  delete process.env.FUSE_SENDER_MIDDLE_NAME;
};

afterEach(() => restoreSenderEnv());

describe('OlvaPrefillUseCase — PII saneado hacia la courier (S8/T8a)', () => {
  it('happy path: payload EXACTO con remitente del env, receptor saneado y destino priorizado desde FUSE', async () => {
    setSenderEnv();
    const data = makeData();
    const provider = makeProvider();
    const useCase = build(data, provider);

    const res = await useCase.execute(ORDER_NUMBER);

    expect(data.findOrderWindow).toHaveBeenCalledWith(ORDER_NUMBER);
    expect(data.findPrefillRow).toHaveBeenCalledWith(ORDER_ID);
    expect(provider.getDetails).toHaveBeenCalledTimes(1);
    expect(provider.getDetails).toHaveBeenCalledWith({
      id: ORDER_ID,
      orderNumber: ORDER_NUMBER,
      customerName: 'Ana Maria Perez Gomez',
      customerDniRuc: '71234567',
    });

    // toEqual EXACTO: cualquier clave de más o de menos rompe este test.
    expect(res).toEqual({
      success: true,
      orderId: ORDER_ID,
      orderNumber: ORDER_NUMBER,
      salesId: 'SHOPIFY-99001750',
      senderFromEnv: true,
      sender: {
        documentType: 'RUC',
        documentNumber: '20611213388',
        firstNames: 'FUSE APPAREL S.A.C.',
        phone: '997556605',
      },
      origin: {
        headquarterId: '43',
        headquarterName: 'SEDE LIMA',
        ubigeoCode: '150112',
        ubigeoId: '1403',
        label: 'OLVA LIMA (Independencia)',
      },
      receiver: {
        documentType: 'DNI',
        documentNumber: '71234567',
        firstNames: 'Ana Maria',
        lastName: 'Perez Gomez',
        // Teléfono FUSE Control sin prefijo +51 (9 dígitos).
        phone: '949167087',
      },
      destination: {
        // FUSE Control manda sobre los datos stale de Shopify.
        address: 'Av. Los Próceres 450',
        reference: 'Frente al parque',
        district: 'Puente Piedra',
        province: 'Lima',
        deliveryType: 'D',
      },
      package: {
        bulto: 'Caja S',
        declaredValuePen: 149.9,
        articleId: 227,
      },
      alreadyEmitted: false,
      existingGuideNumber: null,
    });
  });

  it('sin fuga de PII: ni el email del pedido/proveedor, ni notas internas, ni método de pago viajan a la courier', async () => {
    setSenderEnv();
    const data = makeData();
    const provider = makeProvider();
    const useCase = build(data, provider);

    const res: any = await useCase.execute(ORDER_NUMBER);
    const json = JSON.stringify(res);

    expect(json).not.toContain('ana.correo@ejemplo.com');
    expect(json).not.toContain('tarjeta-visa');
    expect(json).not.toContain('nota interna privada');
    expect(json).not.toContain('@');

    // Claves EXACTAS por bloque (sin campos de más en ningún nivel).
    expect(Object.keys(res).sort()).toEqual(
      [
        'alreadyEmitted',
        'destination',
        'existingGuideNumber',
        'orderId',
        'orderNumber',
        'origin',
        'package',
        'receiver',
        'salesId',
        'sender',
        'senderFromEnv',
        'success',
      ].sort(),
    );
    expect(Object.keys(res.sender).sort()).toEqual(
      ['documentNumber', 'documentType', 'firstNames', 'phone'].sort(),
    );
    expect(Object.keys(res.receiver).sort()).toEqual(
      ['documentNumber', 'documentType', 'firstNames', 'lastName', 'phone'].sort(),
    );
    expect(Object.keys(res.destination).sort()).toEqual(
      ['address', 'deliveryType', 'district', 'province', 'reference'].sort(),
    );
    expect(Object.keys(res.package).sort()).toEqual(
      ['articleId', 'bulto', 'declaredValuePen'].sort(),
    );
    expect(Object.keys(res.origin).sort()).toEqual(
      ['headquarterId', 'headquarterName', 'label', 'ubigeoCode', 'ubigeoId'].sort(),
    );
  });

  it('modalidad oficina (O): officeId/officeName/officeAddress + pickupPin de 4 dígitos exactos', async () => {
    setSenderEnv();
    const data = makeData(ORDER, {
      ...PREFILL_ROW,
      delivery_mode: 'courier_branch',
      delivery_branch_id: '755',
      delivery_branch_name: 'OLVA REAL PLAZA SANTA CLARA',
      delivery_branch_address: 'AV. NICOLAS AYLLON 8694',
      shipping_security_code: '4829',
    });
    const useCase = build(data);

    const res: any = await useCase.execute(ORDER_NUMBER);

    expect(res.destination).toEqual({
      address: 'Av. Los Próceres 450',
      reference: '',
      district: 'Puente Piedra',
      province: 'Lima',
      deliveryType: 'O',
      officeId: '755',
      officeName: 'OLVA REAL PLAZA SANTA CLARA',
      officeAddress: 'AV. NICOLAS AYLLON 8694',
    });
    expect(res.pickupPin).toBe('4829');
    // En modo D no existía la clave pickupPin; en O es la única añadida.
    expect(Object.keys(res)).toContain('pickupPin');
  });

  it('pedido inexistente: 404 SIN tocar findPrefillRow ni el proveedor', async () => {
    setSenderEnv();
    const data = makeData(null);
    const provider = makeProvider();
    const useCase = build(data, provider);

    await expect(useCase.execute('#9999')).rejects.toThrow(NotFoundException);

    expect(data.findPrefillRow).not.toHaveBeenCalled();
    expect(provider.getDetails).not.toHaveBeenCalled();
  });

  it('sin FUSE_SENDER_* configurado: senderFromEnv=false (bandera de datos no reales) con el fallback actual', async () => {
    for (const key of SENDER_KEYS) delete process.env[key];
    const data = makeData();
    const useCase = build(data, makeProvider());

    const res: any = await useCase.execute(ORDER_NUMBER);

    expect(res.senderFromEnv).toBe(false);
    expect(res.sender).toEqual({
      documentType: 'RUC',
      documentNumber: '20611213388',
      firstNames: 'FUSE APPAREL S.A.C.',
      phone: '997556605',
    });
    // La bandera es la que distingue identidad real de fallback.
    expect(res.sender.documentNumber).toBe('20611213388');
  });
});
