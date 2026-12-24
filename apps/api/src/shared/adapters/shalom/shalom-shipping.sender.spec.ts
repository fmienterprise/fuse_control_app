import { ShalomShippingAdapter, generateShalomPin, isValidShalomPin } from './shalom-shipping.adapter';
import { applySenderEnv, clearSenderEnv, createMockHttpClient } from './shalom-shipping.harness';

beforeEach(() => applySenderEnv());
afterEach(() => clearSenderEnv());

describe('ShalomShippingAdapter — remitente REAL desde FUSE_SENDER_* (cero identidad inventada)', () => {
  let adapter: ShalomShippingAdapter;
  let mockHttpClient: ReturnType<typeof createMockHttpClient>;

  const INPUT = {
    senderDocument: '00000000000',
    senderPhone: '000000000',
    receiverDocument: '72471355',
    receiverFullName: 'Renzo Fabian Huacan Mogrovejo',
    receiverPhone: '987654321',
    originAgencyId: 175,
    destinationAgencyId: 102,
    contentDescription: 'Prenda FUSE',
    declaredValuePen: 126.65,
    packageCount: 1,
  };

  beforeEach(() => {
    mockHttpClient = createMockHttpClient();
    adapter = new ShalomShippingAdapter(mockHttpClient as any);
    mockHttpClient.post.mockImplementation(async (path: string) => {
      if (path === '/service-orders/recipients/search') {
        return { success: true, data: { uuid: 'recipient-uuid-9' } };
      }
      if (path === '/envia_ya/products') {
        return {
          success: true,
          data: [
            {
              id: 1093,
              title: 'Caja Paquete M',
              content: 'Caja mediana',
              measurements: { width: 0.4, height: 0.3, length: 0.3, weight: 5 },
            },
          ],
        };
      }
      if (path === '/envia_ya/tariff/calculate') {
        return { success: true, data: { tariff: { cajapaquetem: 15.5 }, price: 15.5 } };
      }
      if (path === '/envia_ya/service_order/save') {
        return { success: true, data: { guia: 103149077, codigo: 'HC7N', serie: 'V207', precio: 15.5 } };
      }
      return { success: false, message: `endpoint inesperado: ${path}` };
    });
  });

  it('SIN FUSE_SENDER_* configurados → error honesto ANTES de la primera llamada al portal (cero POST y cero GET)', async () => {
    clearSenderEnv();

    const result = await adapter.createShipment(INPUT);

    expect(result.success).toBe(false);
    expect(result.guideNumber).toBe('');
    expect(result.error).toContain('FUSE_SENDER_CONFIG_MISSING');
    expect(result.error).toContain('Falta configurar el remitente real de FUSE (FUSE_SENDER_*)');
    expect(result.error).toContain('no se emiten guías con datos inventados');
    for (const key of ['FUSE_SENDER_NAME', 'FUSE_SENDER_DOCUMENT', 'FUSE_SENDER_PHONE']) {
      expect(result.error).toContain(key);
    }
    // CERO llamadas al portal: ni destinatario, ni catálogo, ni tarifa, ni save
    expect(mockHttpClient.post).not.toHaveBeenCalled();
    expect(mockHttpClient.get).not.toHaveBeenCalled();
  });

  it('CON FUSE_SENDER_* completos → save lleva remitente_* EXACTO de la config (los campos salen del ENV, no del caller)', async () => {
    const result = await adapter.createShipment({
      ...INPUT,
      // caller hostil / desactualizado: la identidad NO sale del input
      senderDocument: '11111111111',
      senderPhone: '111111111',
    });

    expect(result.success).toBe(true);
    const saveCall = mockHttpClient.post.mock.calls.find(
      (c) => c[0] === '/envia_ya/service_order/save',
    );
    expect(saveCall).toBeTruthy();
    const payload = saveCall![1];
    expect(payload.remitente_nombre).toBe('EMPRESA DE PRUEBA');
    expect(payload.remitente_documento).toBe('00000000000');
    expect(payload.remitente_telefono).toBe('000000000');
    expect(payload.remitente_apellido_paterno).toBe('APELLIDO PATERNO PRUEBA');
    expect(payload.remitente_apellido_materno).toBe('APELLIDO MATERNO PRUEBA');
    // los defaults fabricados que IMPRESIONARON en la guía real 46003610-26
    expect(payload.remitente_nombre).not.toBe('FUSE APPAREL');
    const raw = JSON.stringify(payload);
    expect(raw).not.toContain('20601234567');
    expect(raw).not.toContain('969165044');
  });

  it('sin apellidos configurados → van VACÍOS en el payload (nunca inventados) y el nombre obligatorio sí viaja', async () => {
    delete process.env.FUSE_SENDER_LAST_NAME;
    delete process.env.FUSE_SENDER_MIDDLE_NAME;

    const result = await adapter.createShipment(INPUT);

    expect(result.success).toBe(true);
    const saveCall = mockHttpClient.post.mock.calls.find(
      (c) => c[0] === '/envia_ya/service_order/save',
    );
    const payload = saveCall![1];
    expect(payload.remitente_apellido_paterno).toBe('');
    expect(payload.remitente_apellido_materno).toBe('');
    expect(payload.remitente_nombre).toBe('EMPRESA DE PRUEBA');
    expect(payload.remitente_documento).toBe('00000000000');
    expect(payload.remitente_telefono).toBe('000000000');
  });

  it('un valor en BLANCO no cuenta como configurado (FUSE_SENDER_NAME vacío → cero POST y cero GET)', async () => {
    clearSenderEnv();
    process.env.FUSE_SENDER_NAME = '   ';
    process.env.FUSE_SENDER_DOCUMENT = '00000000000';
    process.env.FUSE_SENDER_PHONE = '000000000';

    const result = await adapter.createShipment(INPUT);

    expect(result.success).toBe(false);
    expect(result.error).toContain('FUSE_SENDER_CONFIG_MISSING');
    expect(result.error).toContain('FUSE_SENDER_NAME');
    expect(mockHttpClient.post).not.toHaveBeenCalled();
    expect(mockHttpClient.get).not.toHaveBeenCalled();
  });

  it('emisión masiva SIN FUSE_SENDER_* → cero peticiones al portal', async () => {
    clearSenderEnv();

    const result = await adapter.createShipmentBulk([INPUT]);

    expect(result.success).toBe(false);
    expect(result.orders[0]?.error ?? result.success === false).toBeTruthy();
    expect(mockHttpClient.post).not.toHaveBeenCalled();
  });
});

describe('Regla de PIN Shalom (revisión técnica externa)', () => {
  let adapter: ShalomShippingAdapter;
  let mockHttpClient: ReturnType<typeof createMockHttpClient>;

  beforeEach(() => {
    mockHttpClient = createMockHttpClient();
    adapter = new ShalomShippingAdapter(mockHttpClient as any);
  });

  it('isValidShalomPin: 4 dígitos, no todos iguales, no consecutivos y no año 1900-2100', () => {
    // Cumplen
    expect(isValidShalomPin('7135')).toBe(true);
    expect(isValidShalomPin('9482')).toBe(true);
    expect(isValidShalomPin('1899')).toBe(true); // fuera del rango de año
    expect(isValidShalomPin('2101')).toBe(true); // fuera del rango de año
    // Incumplen
    expect(isValidShalomPin('123')).toBe(false); // no son 4 dígitos
    expect(isValidShalomPin('12345')).toBe(false);
    expect(isValidShalomPin('abcd')).toBe(false);
    expect(isValidShalomPin('')).toBe(false);
    expect(isValidShalomPin(undefined)).toBe(false);
    expect(isValidShalomPin('1111')).toBe(false); // todos iguales
    expect(isValidShalomPin('1234')).toBe(false); // consecutivo ascendente
    expect(isValidShalomPin('4321')).toBe(false); // consecutivo descendente
    expect(isValidShalomPin('1900')).toBe(false); // año
    expect(isValidShalomPin('1999')).toBe(false); // año
    expect(isValidShalomPin('2026')).toBe(false); // año
    expect(isValidShalomPin('2100')).toBe(false); // año
  });

  it('generateShalomPin siempre produce un PIN que cumple la regla', () => {
    for (let i = 0; i < 200; i++) {
      expect(isValidShalomPin(generateShalomPin())).toBe(true);
    }
  });

  it('createShipment regenera la clave cuando el PIN de origen incumple la regla (nunca envía un PIN inválido)', async () => {
    mockHttpClient.post.mockImplementation(async (path: string) => {
      if (path === '/service-orders/recipients/search') {
        return { success: true, data: { uuid: 'recipient-uuid-9' } };
      }
      if (path === '/service-orders/recipients/save') {
        return { success: true, data: { uuid: 'recipient-uuid-9' } };
      }
      if (path === '/envia_ya/products') {
        return {
          success: true,
          data: [
            {
              id: 1093,
              title: 'Caja Paquete M',
              content: 'Caja mediana (40 x 30 x 30)',
              measurements: { width: 0.4, height: 0.3, length: 0.3, weight: 5 },
            },
          ],
        };
      }
      if (path === '/envia_ya/tariff/calculate') {
        return {
          success: true,
          data: {
            tariff: { sobre: 8 },
            price: 8,
            type: 'SOBRE',
          },
        };
      }
      if (path === '/envia_ya/service_order/save') {
        return { success: true, data: { guia: 103149078, codigo: '', serie: 'V207', precio: 8 } };
      }
      return { success: false, message: `endpoint inesperado: ${path}` };
    });

    // '2026' es un año prohibido → se regenera un PIN válido
    const result = await adapter.createShipment({
      senderDocument: '00000000000',
      senderPhone: '000000000',
      receiverDocument: '74986739',
      receiverFullName: 'Jair Puescas',
      receiverPhone: '935024407',
      originAgencyId: 1,
      destinationAgencyId: 102,
      contentDescription: 'Prenda FUSE',
      declaredValuePen: 20,
      packageCount: 1,
      pickupCode: '2026',
    });

    const saveCall = mockHttpClient.post.mock.calls.find(
      (c) => c[0] === '/envia_ya/service_order/save',
    );
    expect(saveCall).toBeTruthy();
    const clave = saveCall![1].clave;
    expect(clave).not.toBe('2026');
    expect(isValidShalomPin(clave)).toBe(true);
    expect(result.success).toBe(true);
    // El securityCode de respaldo (sin código del portal) también cumple la regla
    expect(isValidShalomPin(result.securityCode)).toBe(true);
  });

  it('updatePickupCode rechaza un PIN que incumple la regla sin llamar al portal', async () => {
    const ok = await adapter.updatePickupCode('103149077', 'HC7N', '1234');
    expect(ok).toBe(false);
    expect(mockHttpClient.post).not.toHaveBeenCalled();
  });
});
