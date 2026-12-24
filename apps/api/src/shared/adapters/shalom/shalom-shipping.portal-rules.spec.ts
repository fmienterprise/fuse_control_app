import {
  SHALOM_DEFAULT_SWORN_DECLARATION,
  ShalomShippingAdapter,
  normalizePeruMobilePhone,
  resolveShalomSwornDeclaration,
} from './shalom-shipping.adapter';
import { applySenderEnv, clearSenderEnv, createMockHttpClient } from './shalom-shipping.harness';

beforeEach(() => applySenderEnv());
afterEach(() => clearSenderEnv());

describe('S36-PHONE — Normalización de celular Perú (9 dígitos) en ShalomShippingAdapter', () => {
  it('normalizePeruMobilePhone limpia espacios, guiones, +51/51 y 0 inicial dejando 9 dígitos', () => {
    expect(normalizePeruMobilePhone('+51 903 147 673')).toBe('903147673');
    expect(normalizePeruMobilePhone('51903147673')).toBe('903147673');
    expect(normalizePeruMobilePhone('0903147673')).toBe('903147673');
    expect(normalizePeruMobilePhone('903-147-673')).toBe('903147673');
    expect(normalizePeruMobilePhone('903147673')).toBe('903147673');
    expect(normalizePeruMobilePhone(null)).toBe('');
    expect(normalizePeruMobilePhone(undefined)).toBe('');
  });

  it('createShipment normaliza receiverPhone y senderPhone antes de recipients/save y service_order/save', async () => {
    process.env.FUSE_SENDER_PHONE = '+51 997 556 605';
    const mockHttpClient = createMockHttpClient();
    const adapter = new ShalomShippingAdapter(mockHttpClient as any);

    mockHttpClient.post.mockImplementation(async (path: string) => {
      if (path === '/service-orders/recipients/search') {
        return { success: false, data: null };
      }
      if (path === '/service-orders/recipients/save') {
        return { success: true, data: { uuid: 'recipient-uuid-new' } };
      }
      if (path === '/envia_ya/products') {
        return {
          success: true,
          data: [
            {
              id: 1093,
              title: 'Caja Paquete M',
              measurements: { width: 0.4, height: 0.3, length: 0.3, weight: 5 },
            },
          ],
        };
      }
      if (path === '/envia_ya/tariff/calculate') {
        return { success: true, data: { tariff: { cajapaquetem: 12 }, price: 12 } };
      }
      if (path === '/envia_ya/service_order/save') {
        return { success: true, data: { guia: 106612405, codigo: 'PTT7', ose_id: 108614515, precio: 12 } };
      }
      return { success: false };
    });

    const result = await adapter.createShipment({
      senderDocument: '00000000000',
      senderPhone: '+51 997 556 605',
      receiverDocument: '72471355',
      receiverFullName: 'Cliente Prueba',
      receiverPhone: '+51 903 147 673',
      originAgencyId: 532,
      destinationAgencyId: 102,
      contentDescription: 'Prenda FUSE',
      declaredValuePen: 120,
      packageCount: 1,
      pickupCode: '4827',
    });

    expect(result.success).toBe(true);
    const recipientSaveCall = mockHttpClient.post.mock.calls.find(
      (c) => c[0] === '/service-orders/recipients/save',
    );
    expect(recipientSaveCall![1].phone).toBe('903147673');

    const saveCall = mockHttpClient.post.mock.calls.find(
      (c) => c[0] === '/envia_ya/service_order/save',
    );
    expect(saveCall![1].destinatario_telefono).toBe('903147673');
    expect(saveCall![1].remitente_telefono).toBe('997556605');
  });
});

describe('Shalom Pro — declaracion_jurada (sworn declaration rule)', () => {
  const stubCreateShipmentFlow = (mockHttpClient: ReturnType<typeof createMockHttpClient>) => {
    mockHttpClient.post.mockImplementation(async (path: string) => {
      if (path === '/service-orders/recipients/search') {
        return { success: true, data: { uuid: 'recipient-uuid-1' } };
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
        return { success: true, data: { tariff: { cajapaquetem: 12 }, price: 12 } };
      }
      if (path === '/envia_ya/service_order/save') {
        return {
          success: true,
          data: { guia: 106612406, codigo: 'ABCD', ose_id: 108614516, precio: 12 },
        };
      }
      return { success: false, message: `endpoint inesperado: ${path}` };
    });
  };

  it('resolveShalomSwornDeclaration trims documents and requires sworn declaration only when neither party has an 11-digit RUC', () => {
    expect(resolveShalomSwornDeclaration(' 74986739 ', ' 72471355 ')).toBe(
      SHALOM_DEFAULT_SWORN_DECLARATION,
    );
    expect(resolveShalomSwornDeclaration('74986739', ' 20123456789 ')).toBe('');
    expect(resolveShalomSwornDeclaration(' 20123456789 ', '72471355')).toBe('');
    expect(resolveShalomSwornDeclaration('20123456789', '20987654321')).toBe('');
  });

  it('sends declaracion_jurada="Ropa (Uso personal)" when sender is DNI (8 digits) and receiver is DNI (8 digits)', async () => {
    process.env.FUSE_SENDER_DOCUMENT = '74986739';
    const mockHttpClient = createMockHttpClient();
    const adapter = new ShalomShippingAdapter(mockHttpClient as any);
    stubCreateShipmentFlow(mockHttpClient);

    const result = await adapter.createShipment({
      senderDocument: '74986739',
      senderPhone: '900000001',
      receiverDocument: '72471355',
      receiverFullName: 'Cliente Prueba',
      receiverPhone: '987654321',
      originAgencyId: 71,
      destinationAgencyId: 102,
      contentDescription: 'Prenda FUSE',
      declaredValuePen: 120,
      packageCount: 1,
      pickupCode: '4827',
    });

    expect(result.success).toBe(true);
    const saveCall = mockHttpClient.post.mock.calls.find(
      (c) => c[0] === '/envia_ya/service_order/save',
    );
    expect(saveCall![1].declaracion_jurada).toBe('Ropa (Uso personal)');
  });

  it('sends declaracion_jurada="" when sender is DNI (8 digits) and receiver is RUC (11 digits)', async () => {
    process.env.FUSE_SENDER_DOCUMENT = '74986739';
    const mockHttpClient = createMockHttpClient();
    const adapter = new ShalomShippingAdapter(mockHttpClient as any);
    stubCreateShipmentFlow(mockHttpClient);

    const result = await adapter.createShipment({
      senderDocument: '74986739',
      senderPhone: '900000001',
      receiverDocument: '20123456789',
      receiverFullName: 'Empresa Receptora SAC',
      receiverPhone: '987654321',
      originAgencyId: 71,
      destinationAgencyId: 102,
      contentDescription: 'Prenda FUSE',
      declaredValuePen: 120,
      packageCount: 1,
      pickupCode: '4827',
    });

    expect(result.success).toBe(true);
    const saveCall = mockHttpClient.post.mock.calls.find(
      (c) => c[0] === '/envia_ya/service_order/save',
    );
    expect(saveCall![1].declaracion_jurada).toBe('');
  });

  it('sends declaracion_jurada="" when sender is RUC (11 digits) and receiver is DNI (8 digits)', async () => {
    process.env.FUSE_SENDER_DOCUMENT = '20123456789';
    const mockHttpClient = createMockHttpClient();
    const adapter = new ShalomShippingAdapter(mockHttpClient as any);
    stubCreateShipmentFlow(mockHttpClient);

    const result = await adapter.createShipment({
      senderDocument: '20123456789',
      senderPhone: '900000001',
      receiverDocument: '72471355',
      receiverFullName: 'Cliente Prueba',
      receiverPhone: '987654321',
      originAgencyId: 71,
      destinationAgencyId: 102,
      contentDescription: 'Prenda FUSE',
      declaredValuePen: 120,
      packageCount: 1,
      pickupCode: '4827',
    });

    expect(result.success).toBe(true);
    const saveCall = mockHttpClient.post.mock.calls.find(
      (c) => c[0] === '/envia_ya/service_order/save',
    );
    expect(saveCall![1].declaracion_jurada).toBe('');
  });

  it('retries once with "Ropa (Uso personal)" if Shalom rejects empty declaracion_jurada even for RUC sender', async () => {
    process.env.FUSE_SENDER_DOCUMENT = '20123456789';
    const mockHttpClient = createMockHttpClient();
    const adapter = new ShalomShippingAdapter(mockHttpClient as any);
    stubCreateShipmentFlow(mockHttpClient);

    let saveAttempts = 0;
    const baseImpl = mockHttpClient.post.getMockImplementation()!;
    mockHttpClient.post.mockImplementation(async (path: string, body?: any) => {
      if (path === '/envia_ya/service_order/save') {
        saveAttempts++;
        if (saveAttempts === 1) {
          return {
            success: false,
            message: 'Debe seleccionar una opción de declaración jurada para continuar',
          };
        }
        return {
          success: true,
          data: { guia: 106612499, codigo: 'WXYZ', ose_id: 108614599, precio: 12 },
        };
      }
      return baseImpl(path, body);
    });

    const result = await adapter.createShipment({
      senderDocument: '20123456789',
      senderPhone: '900000001',
      receiverDocument: '72471355',
      receiverFullName: 'Cliente Prueba',
      receiverPhone: '987654321',
      originAgencyId: 71,
      destinationAgencyId: 102,
      contentDescription: 'Prenda FUSE',
      declaredValuePen: 120,
      packageCount: 1,
      pickupCode: '4827',
    });

    expect(result.success).toBe(true);
    expect(result.guideNumber).toBe('106612499');
    expect(saveAttempts).toBe(2);
    const saveCalls = mockHttpClient.post.mock.calls.filter(
      (c) => c[0] === '/envia_ya/service_order/save',
    );
    expect(saveCalls[1][1].declaracion_jurada).toBe(SHALOM_DEFAULT_SWORN_DECLARATION);
  });
});
