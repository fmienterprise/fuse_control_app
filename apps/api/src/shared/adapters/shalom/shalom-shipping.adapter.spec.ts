import { createCipheriv, randomBytes } from 'node:crypto';
import {
  ShalomShippingAdapter,
  SHALOM_DEFAULT_SWORN_DECLARATION,
  resolveShalomSwornDeclaration,
  isValidShalomPin,
  generateShalomPin,
  decryptShalomRastreaPayload,
  normalizePeruMobilePhone,
  unwrapRastreaResponse,
} from './shalom-shipping.adapter';
import { BadGatewayException, BadRequestException } from '@nestjs/common';

/**
 * Remitente REAL de FUSE: ÚNICAMENTE desde FUSE_SENDER_* (runtime del
 * servidor). Valores de test sintéticos y obviamente falsos — nunca un RUC o
 * teléfono con forma real.
 */
const FUSE_SENDER_TEST_ENV = {
  FUSE_SENDER_NAME: 'EMPRESA DE PRUEBA',
  FUSE_SENDER_DOCUMENT: '00000000000',
  FUSE_SENDER_PHONE: '000000000',
  FUSE_SENDER_LAST_NAME: 'APELLIDO PATERNO PRUEBA',
  FUSE_SENDER_MIDDLE_NAME: 'APELLIDO MATERNO PRUEBA',
} as const;

const applySenderEnv = (): void => {
  Object.assign(process.env, FUSE_SENDER_TEST_ENV);
};
const clearSenderEnv = (): void => {
  for (const key of Object.keys(FUSE_SENDER_TEST_ENV)) delete process.env[key];
};

beforeEach(() => applySenderEnv());
afterEach(() => clearSenderEnv());

const createMockHttpClient = () => ({
  get: jest.fn(),
  post: jest.fn(),
  delete: jest.fn(),
  checkSessionStatus: jest.fn(),
  getSession: jest.fn(),
  isAuthenticated: jest.fn(),
  onModuleInit: jest.fn().mockResolvedValue(undefined),
  initializeSession: jest.fn().mockResolvedValue(undefined),
  refreshSession: jest.fn().mockResolvedValue(undefined),
  ensureValidSession: jest.fn().mockResolvedValue(undefined),
  onModuleDestroy: jest.fn(),
});

describe('ShalomShippingAdapter (TDD Suite — Integración Nativa Shalom Pro)', () => {
  let adapter: ShalomShippingAdapter;
  let mockHttpClient: ReturnType<typeof createMockHttpClient>;

  beforeEach(() => {
    mockHttpClient = createMockHttpClient();
    adapter = new ShalomShippingAdapter(mockHttpClient as any);
  });

  describe('searchPerson', () => {
    it('debe resolver la identidad del cliente por DNI correctamente', async () => {
      mockHttpClient.post.mockResolvedValueOnce({
        success: true,
        data: {
          id: 2631119,
          type_document: 'DNI',
          document: '74986739',
          name: 'Jair Guissephy',
          lastname: 'Puescas',
          surname: 'Rimarachin',
          full_name: 'Jair Guissephy Puescas Rimarachin',
          phone: '935024407',
        },
      });

      const result = await adapter.searchPerson('DNI', '74986739');

      expect(result).not.toBeNull();
      expect(result?.id).toBe(2631119);
      expect(result?.fullName).toBe('Jair Guissephy Puescas Rimarachin');
      expect(result?.phone).toBe('935024407');
      expect(mockHttpClient.post).toHaveBeenCalledWith('/person/search', {
        type_document: 'DNI',
        document: '74986739',
      });
    });

    it('debe retornar null si la persona no existe en Shalom', async () => {
      mockHttpClient.post.mockResolvedValueOnce({
        success: false,
        message: 'No encontrado',
      });

      const result = await adapter.searchPerson('DNI', '00000000');
      expect(result).toBeNull();
    });
  });

  describe('listAgencies', () => {
    it('debe listar y normalizar el catálogo de agencias de Shalom', async () => {
      mockHttpClient.get.mockResolvedValueOnce({
        success: true,
        data: [
          {
            ter_id: 101,
            ter_nombre: 'Agencia Los Olivos',
            ter_abrebiatura: 'OLV',
            departamento: 'LIMA',
            provincia: 'LIMA',
            distrito: 'LOS OLIVOS',
            direccion: 'Av. Antúnez de Mayolo 123',
            ubi_id: '150117',
          },
          {
            ter_id: 102,
            ter_nombre: 'Agencia Chiclayo Centro',
            ter_abrebiatura: 'CIX',
            departamento: 'LAMBAYEQUE',
            provincia: 'CHICLAYO',
            distrito: 'CHICLAYO',
            direccion: 'Av. Bolognesi 456',
            ubi_id: '140101',
          },
        ],
      });

      const allAgencies = await adapter.listAgencies();
      expect(allAgencies).toHaveLength(2);
      expect(allAgencies[0].name).toBe('Agencia Los Olivos');
      expect(allAgencies[0].ubigeo).toBe('150117');
    });

    it('debe filtrar agencias por departamento si se especifica', async () => {
      mockHttpClient.get.mockResolvedValueOnce({
        success: true,
        data: [
          {
            ter_id: 101,
            ter_nombre: 'Agencia Los Olivos',
            departamento: 'LIMA',
          },
          {
            ter_id: 102,
            ter_nombre: 'Agencia Chiclayo Centro',
            departamento: 'LAMBAYEQUE',
          },
        ],
      });

      const limaAgencies = await adapter.listAgencies('LIMA');
      expect(limaAgencies).toHaveLength(1);
      expect(limaAgencies[0].name).toBe('Agencia Los Olivos');
    });
  });

  describe('createShipment', () => {
    it('debe emitir la guía de envío y retornar el número de tracking', async () => {
      // Flujo real: destinatario → catálogo → tarifa → save (respuesta forma bruno/spec)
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
                // Límites en METROS: 40 × 30 × 30 cm contienen el paquete FUSE 25×8×30
                measurements: { width: 0.4, height: 0.3, length: 0.3, weight: 5 },
              },
            ],
          };
        }
        if (path === '/envia_ya/tariff/calculate') {
          return { success: true, data: { tariff: { cajapaquetem: 15.5 }, price: 15.5 } };
        }
        if (path === '/envia_ya/service_order/save') {
          return {
            success: true,
            data: {
              tracking_number: 'SHL-202611-9841',
              guide_number: '#894120',
              cost: 15.5,
              voucher_url: 'https://fileserver.shalomcontrol.com/vouchers/voucher_894120.pdf',
            },
          };
        }
        return { success: false, message: `endpoint inesperado: ${path}` };
      });

      const result = await adapter.createShipment({
        senderDocument: '00000000000',
        senderPhone: '000000000',
        receiverDocument: '74986739',
        receiverFullName: 'Jair Puescas',
        receiverPhone: '935024407',
        originAgencyId: 1,
        destinationAgencyId: 102,
        contentDescription: 'Prenda FUSE: 1x Hoodie Blackroot M',
        declaredValuePen: 159.0,
        packageCount: 1,
      });

      expect(result.success).toBe(true);
      expect(result.trackingNumber).toBe('SHL-202611-9841');
      expect(result.costPen).toBe(15.5);
    });
  });

  describe('createShipment — emisión real PREPAGADA (pro.shalom.pe /envia_ya/service_order/save)', () => {
    it('emite contra el endpoint real con tipo_pago=REMITENTE (flete pagado por la empresa) y sin cobranza en destino', async () => {
      // Formas REALES capturadas en vivo (T18d, registro de red del portal):
      // el portal envuelve TODO en {success, message, data:{success, data}}
      // (DOS capas) — p. ej. recipients/search → data.data.uuid.
      mockHttpClient.post.mockImplementation(async (path: string) => {
        if (path === '/service-orders/recipients/search') {
          return {
            success: true,
            message: 'Destinatario encontrado.',
            data: {
              success: true,
              message: 'Destinatario encontrado.',
              data: {
                uuid: 'recipient-uuid-9',
                document_masked: '7247***55',
                first_name_masked: 'Renzo F.',
              },
            },
          };
        }
        if (path === '/service-orders/recipients/save') {
          return {
            success: true,
            message: 'Destinatario actualizado correctamente.',
            data: {
              success: true,
              message: 'Destinatario actualizado correctamente.',
              data: { uuid: 'recipient-uuid-9' },
            },
          };
        }
        if (path === '/envia_ya/products') {
          return {
            success: true,
            message: '',
            data: {
              success: true,
              message: '',
              data: [
                {
                  id: 1096,
                  title: 'Sobre',
                  content: 'Sobre manila',
                  measurements: { width: 15, height: 10, length: 10, weight: 0.25 },
                },
                {
                  id: 1093,
                  title: 'Caja Paquete M',
                  content: 'Caja mediana',
                  measurements: { width: 30, height: 24, length: 20, weight: 5 },
                },
                {
                  id: 2,
                  title: 'Caja Paquete L',
                  content: 'Caja grande',
                  measurements: { width: 42, height: 30, length: 23, weight: 10 },
                },
              ],
            },
          };
        }
        if (path === '/envia_ya/tariff/calculate') {
          return {
            success: true,
            message: '',
            data: {
              success: true,
              message: '',
              data: {
                tariff: { sobre: 8, cajapaquetexs: 12, cajapaquetem: 15, cajapaquetel: 20 },
                price: 20,
                type: 'CAJA',
              },
            },
          };
        }
        if (path === '/envia_ya/service_order/save') {
          return {
            success: true,
            message: '',
            data: {
              success: true,
              message: '',
              data: { guia: 103149077, codigo: 'HC7N', serie: 'V207', ose_id: 106620694, precio: 12.0 },
            },
          };
        }
        return { success: false, message: `endpoint inesperado: ${path}` };
      });

      const result = await adapter.createShipment({
        senderDocument: '00000000000',
        senderPhone: '000000000',
        receiverDocument: '72471355',
        receiverFullName: 'Renzo Fabian Huacan Mogrovejo',
        receiverPhone: '987654321',
        originAgencyId: 71,
        destinationAgencyId: 102,
        contentDescription: 'Prenda FUSE',
        declaredValuePen: 126.65,
        packageCount: 1,
        pickupCode: '7135',
      });

      const saveCall = mockHttpClient.post.mock.calls.find(
        (c) => c[0] === '/envia_ya/service_order/save',
      );
      expect(saveCall).toBeTruthy();
      const payload = saveCall![1];
      expect(payload.tipo_pago).toBe('REMITENTE');
      expect(payload.servicio_cobranza).toBe(false);
      expect(payload.servicio_cobranza_costo).toBe(0);
      expect(payload.clave).toBe('7135');
      // jamás modo contraentrega / cobro en destino
      expect(payload.payment_type).toBeUndefined();
      // payload real del portal: destinatario_uuid + id de producto del servidor + tarifa
      expect(payload.destinatario_uuid).toBe('recipient-uuid-9');
      expect(typeof payload.tipo_producto).toBe('number');
      expect(payload.costo).toBe(20);
      expect(payload.grrs).toBe('[]');
      expect(payload.declaracion_jurada).toBe('');

      // T20 — el portal valida TAMBIÉN las dimensiones de la guía en METROS:
      // enviando los cm tal cual (25/8/30) respondía
      // «El ancho no puede ser mayor a 1.5m.» y la emisión se caía.
      // T21 — y valida POR EJE contra la categoría elegida (L = 42×30×23 cm):
      // el bulto se declara girado (mismas medidas 0.25/0.08/0.30 m, otros ejes)
      // para que cada eje quede dentro del límite del eje correspondiente.
      expect(payload.ancho).toBeCloseTo(0.3, 5);
      expect(payload.alto).toBeCloseTo(0.25, 5);
      expect(payload.largo).toBeCloseTo(0.08, 5);
      expect(
        [payload.ancho, payload.alto, payload.largo]
          .map((v: number) => Math.round(v * 100))
          .sort((a: number, b: number) => b - a),
      ).toEqual([30, 25, 8]); // sigue siendo el MISMO bulto
      // el peso sigue en KILOGRAMOS (no se convierte)
      expect(payload.peso).toBe(0.8);

      // T18d — la tarifa se pide en METROS (el portal rechaza >1.5m:
      // «El ancho no puede ser mayor a 1.5m.» con 25 en lugar de 0.25)
      const tariffCall = mockHttpClient.post.mock.calls.find(
        (c) => c[0] === '/envia_ya/tariff/calculate',
      );
      expect(tariffCall).toBeTruthy();
      const t = tariffCall![1];
      expect(t.width).toBeCloseTo(0.25, 5);
      expect(t.height).toBeCloseTo(0.08, 5);
      expect(t.length).toBeCloseTo(0.3, 5);
      expect(t.weight).toBe(0.8);

      expect(result.success).toBe(true);
      expect(result.guideNumber).toBe('103149077');
      expect(result.securityCode).toBe('HC7N');
      expect(result.oseId).toBe(106620694);
      expect(result.series).toBe('V207');
      expect(result.costPen).toBe(12.0);
    });

    it('retorna success:false con el mensaje crudo de Shalom cuando la sesión no está autenticada', async () => {
      mockHttpClient.post.mockResolvedValue({
        success: false,
        message: 'No autenticado. Inicie sesión para continuar.',
      });

      const result = await adapter.createShipment({
        senderDocument: '00000000000',
        senderPhone: '000000000',
        receiverDocument: '72471355',
        receiverFullName: 'Renzo Fabian Huacan Mogrovejo',
        receiverPhone: '987654321',
        originAgencyId: 71,
        destinationAgencyId: 102,
        contentDescription: 'Prenda FUSE',
        declaredValuePen: 126.65,
        packageCount: 1,
      });

      expect(result.success).toBe(false);
      expect(result.error).toContain('No autenticado');
      expect(result.guideNumber).toBe('');
    });
  });

  describe('quoteTariff', () => {
    it('debe calcular la tarifa exacta de flete según dimensiones', async () => {
      mockHttpClient.post.mockResolvedValueOnce({
        success: true,
        data: {
          tariff: {
            cajapaquetexs: 14.5,
          },
        },
      });

      const quote = await adapter.quoteTariff({
        originAgencyId: 7,
        destinationAgencyId: 582,
        weightKg: 0.8,
        widthM: 0.3,
        heightM: 0.1,
        lengthM: 0.35,
      });

      expect(quote.amountPen).toBe(14.5);
      expect(quote.estimatedDeliveryHours).toBe(48);
      // Las medidas que viajan a la courier son las REALES del bulto
      expect(mockHttpClient.post).toHaveBeenCalledWith(
        '/envia_ya/tariff/calculate',
        expect.objectContaining({ width: 0.3, height: 0.1, length: 0.35 }),
      );
    });

    it('SIN dimensiones reales del bulto → 400 honesto ANTES de llamar a la courier (nunca 0.30/0.10/0.35 inventadas)', async () => {
      const err: any = await adapter
        .quoteTariff({ originAgencyId: 7, destinationAgencyId: 582, weightKg: 0.8 })
        .catch((e) => e);

      expect(err).toBeInstanceOf(BadRequestException);
      expect(err.getStatus()).toBe(400);
      expect(err.message).toContain('dimensiones');
      expect(mockHttpClient.post).not.toHaveBeenCalled();
    });

    it('la courier responde SIN tarifa → 502 honesto «La courier no devolvió tarifa» (nunca S/ 12.00)', async () => {
      for (const response of [
        { success: true, data: {} },
        { success: false, message: 'Calculo realizado' },
      ]) {
        mockHttpClient.post.mockResolvedValueOnce(response);

        const err: any = await adapter
          .quoteTariff({
            originAgencyId: 7,
            destinationAgencyId: 582,
            weightKg: 0.8,
            widthM: 0.3,
            heightM: 0.1,
            lengthM: 0.35,
          })
          .catch((e) => e);

        expect(err).toBeInstanceOf(BadGatewayException);
        expect(err.getStatus()).toBe(502);
        expect(err.message).toContain('La courier no devolvió tarifa: cotiza manualmente o reintenta');
      }
    });

    it('error de red al cotizar → 502 honesto (nunca S/ 12.00 por defecto)', async () => {
      mockHttpClient.post.mockRejectedValueOnce(new Error('ECONNRESET'));

      const err: any = await adapter
        .quoteTariff({
          originAgencyId: 7,
          destinationAgencyId: 582,
          weightKg: 0.8,
          widthM: 0.3,
          heightM: 0.1,
          lengthM: 0.35,
        })
        .catch((e) => e);

      expect(err).toBeInstanceOf(BadGatewayException);
      expect(err.getStatus()).toBe(502);
      expect(err.message).toContain('La courier no devolvió tarifa: cotiza manualmente o reintenta');
      expect(err.message).toContain('ECONNRESET');
    });

    it('tarifa SIN la categoría del bulto → 502 honesto (nunca S/ 12.00 por defecto)', async () => {
      mockHttpClient.post.mockResolvedValueOnce({
        success: true,
        data: { tariff: { sobre: 9.0 } },
      });

      const err: any = await adapter
        .quoteTariff({
          originAgencyId: 7,
          destinationAgencyId: 582,
          weightKg: 20,
          widthM: 1.2,
          heightM: 1.2,
          lengthM: 1.2,
        })
        .catch((e) => e);

      expect(err).toBeInstanceOf(BadGatewayException);
      expect(err.getStatus()).toBe(502);
      expect(err.message).toContain('La courier no devolvió tarifa: cotiza manualmente o reintenta');
    });
  });

  describe('getRestrictions (catálogo de la courier)', () => {
    it('la courier devuelve el catálogo real → se devuelve tal cual', async () => {
      const data = {
        peso_maximo_kg: 30,
        volumen_maximo_m3: 1.2,
        categorias_permitidas: ['ROPA'],
        categorias_restringidas: ['ARMAS'],
        dimensiones_maximas_cm: { largo: 120, ancho: 80, alto: 80 },
      };
      mockHttpClient.get.mockResolvedValueOnce({ success: true, data });

      await expect(adapter.getRestrictions()).resolves.toEqual(data);
    });

    it('la courier NO devuelve catálogo → null honesto (nunca un catálogo de restricciones inventado)', async () => {
      mockHttpClient.get.mockResolvedValueOnce({ success: false });
      await expect(adapter.getRestrictions()).resolves.toBeNull();

      mockHttpClient.get.mockResolvedValueOnce({});
      await expect(adapter.getRestrictions()).resolves.toBeNull();
    });

    it('error de red al leer restricciones → null honesto (nunca límites inventados)', async () => {
      mockHttpClient.get.mockRejectedValueOnce(new Error('ETIMEDOUT'));
      await expect(adapter.getRestrictions()).resolves.toBeNull();
    });
  });

  describe('autogestiones y rotulado', () => {
    it('actualiza la clave con el flujo REAL del portal (validar → eco canónico → actualizar)', async () => {
      mockHttpClient.post
        .mockResolvedValueOnce({
          success: false,
          message: 'Datos inválidos',
          data: {
            success: false,
            message: 'Datos inválidos',
            data: {
              idos: 112639143,
              remitente: '48015322',
              destinatario: '73666468',
              origen: 588,
              destino: 215,
              telefono_destinatario: '927635631',
              telefono_remitente: '920593947',
              fecha: '2026-12-21 10:45:40',
            },
          },
        })
        .mockResolvedValueOnce({ success: true, data: { success: true, data: 112639143 } })
        .mockResolvedValueOnce({ success: true, data: { success: true, data: '4827' } });

      const ok = await adapter.updatePickupCode('109168251', 'PJHN', '4827', {
        emissionDate: '2026-12-20',
        destinatarioDocument: '73666468',
      });

      expect(ok).toBe(true);
      expect(mockHttpClient.post).toHaveBeenCalledTimes(3);

      // 1) validar con destino inválido DELIBERADO para que el portal devuelva los datos canónicos
      expect(mockHttpClient.post.mock.calls[0][0]).toBe(
        '/self-management/actualiza-clave/orden/validar',
      );
      expect(mockHttpClient.post.mock.calls[0][1]).toMatchObject({
        guia: '109168251',
        codigo: 'PJHN',
        destino: 999999,
      });

      // 2) revalidación con los datos canónicos devueltos por el portal
      expect(mockHttpClient.post.mock.calls[1][0]).toBe(
        '/self-management/actualiza-clave/orden/validar',
      );
      expect(mockHttpClient.post.mock.calls[1][1]).toMatchObject({
        remitente: '48015322',
        remitente_telefono: '920593947',
        destinatario: '73666468',
        destinatario_telefono: '927635631',
        origen: 588,
        destino: 215,
        fecha: '2026-12-21',
      });

      // 3) guardado de la clave con el OSE id real
      expect(mockHttpClient.post.mock.calls[2][0]).toBe(
        '/self-management/actualiza-clave/clave/actualizar',
      );
      expect(mockHttpClient.post.mock.calls[2][1]).toMatchObject({
        idose: 112639143,
        guia: '109168251',
        codigo: 'PJHN',
        clave: '4827',
        destino: 215,
      });
    });

    it('si el portal ya valida a la primera (idose numérico) guarda la clave en 2 llamadas', async () => {
      mockHttpClient.post
        .mockResolvedValueOnce({ success: true, data: { success: true, data: 112639143 } })
        .mockResolvedValueOnce({ success: true, data: { success: true, data: '9482' } });

      const ok = await adapter.updatePickupCode('103149077', 'HC7N', '9482', {
        emissionDate: '2026-12-21',
        destinatarioDocument: '12345678',
        destinatarioPhone: '999999999',
        destinationAgencyId: 394,
      });

      expect(ok).toBe(true);
      expect(mockHttpClient.post).toHaveBeenCalledTimes(2);
      expect(mockHttpClient.post.mock.calls[1][0]).toBe(
        '/self-management/actualiza-clave/clave/actualizar',
      );
      expect(mockHttpClient.post.mock.calls[1][1]).toMatchObject({ idose: 112639143, clave: '9482' });
    });

    it('si el portal NO devuelve el eco canónico → false y jamás llama a actualizar', async () => {
      mockHttpClient.post.mockResolvedValueOnce({
        success: false,
        message: 'Ingrese una fecha.',
        data: { success: false, message: 'Ingrese una fecha.' },
      });

      const ok = await adapter.updatePickupCode('109166537', '9WC7', '6254', {
        emissionDate: null,
      });

      expect(ok).toBe(false);
      expect(mockHttpClient.post).toHaveBeenCalledTimes(1);
      expect(mockHttpClient.post).not.toHaveBeenCalledWith(
        '/self-management/actualiza-clave/clave/actualizar',
        expect.anything(),
      );
    });

    it('debe ejecutar retención de entrega en caso de fraude', async () => {
      mockHttpClient.post.mockResolvedValueOnce({ success: true });
      const ok = await adapter.holdShipment('103149077', 'HC7N');
      expect(ok).toBe(true);
      expect(mockHttpClient.post).toHaveBeenCalledWith('/shipments/self-management', {
        guia: '103149077',
        codigo: 'HC7N',
        tipo: 'retencion_entrega',
      });
    });

    it('debe obtener la URL oficial del rótulo térmico', async () => {
      mockHttpClient.post.mockResolvedValueOnce({
        success: true,
        data: { url: 'https://fileserver.shalomcontrol.com/rotulo/token_1066.pdf' },
      });
      const url = await adapter.getLabelUrl('1066');
      expect(url).toBe('https://fileserver.shalomcontrol.com/rotulo/token_1066.pdf');
    });

    it('debe obtener la URL oficial del voucher', async () => {
      mockHttpClient.post.mockResolvedValueOnce({
        success: true,
        data: { url: 'https://fileserver.shalomcontrol.com/vouchers/voucher_1066.pdf' },
      });
      const url = await adapter.getVoucherUrl('1066');
      expect(url).toBe('https://fileserver.shalomcontrol.com/vouchers/voucher_1066.pdf');
    });

    it('debe cancelar una guía antes del despacho', async () => {
      mockHttpClient.delete.mockResolvedValueOnce({ success: true });
      const ok = await adapter.cancelShipment('103149077');
      expect(ok).toBe(true);
      expect(mockHttpClient.delete).toHaveBeenCalledWith('/account/orders/103149077');
    });
  });
});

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

/**
 * T21 — Selección de categoría del catálogo /envia_ya/products.
 *
 * Regla viva del bug: el paquete FUSE real mide 25 × 8 × 30 cm y pesa 0.8 kg,
 * y la emisión se caía con «Supera las dimensiones de la categoría de la
 * agencia» porque la selección elegía (o hacía caer en) una categoría que NO
 * contiene el paquete. Regla correcta: la categoría más pequeña cuyos límites
 * CONTIENEN el paquete; si ninguna lo contiene → error honesto con las
 * dimensiones del paquete vs. los límites del catálogo (jamás una categoría
 * que el portal rechazará).
 */
describe('Selección de categoría del catálogo Shalom (T21)', () => {
  let adapter: ShalomShippingAdapter;
  let mockHttpClient: ReturnType<typeof createMockHttpClient>;

  /** Medidas en METROS (forma real capturada del portal, ver catálogo HAR). */
  const catalogInMeters = () => [
    { id: 3, title: 'Sobre', content: 'Documentos simples en sobre manila', measurements: { width: 0.15, height: 0.1, length: 0.1, weight: 0.25 } },
    { id: 1096, title: 'Caja Paquete XXS', content: '15 x 10 x 10', measurements: { width: 0.15, height: 0.1, length: 0.1, weight: 0.25 } },
    { id: 1090, title: 'Caja Paquete XS', content: '15 x 20 x 12', measurements: { width: 0.15, height: 0.2, length: 0.12, weight: 0.5 } },
    { id: 1091, title: 'Caja Paquete S', content: '25 x 20 x 20', measurements: { width: 0.25, height: 0.2, length: 0.2, weight: 2 } },
    { id: 1093, title: 'Caja Paquete M', content: '40 x 30 x 30', measurements: { width: 0.4, height: 0.3, length: 0.3, weight: 5 } },
    { id: 1094, title: 'Caja Paquete L', content: '60 x 40 x 40', measurements: { width: 0.6, height: 0.4, length: 0.4, weight: 10 } },
    { id: 4, title: 'Otra medida', content: '', measurements: { width: 1, height: 1, length: 1, weight: 30 } },
  ];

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
    pickupCode: '7135',
  };

  beforeEach(() => {
    mockHttpClient = createMockHttpClient();
    adapter = new ShalomShippingAdapter(mockHttpClient as any);
    delete process.env.SHALOM_PRODUCT_ID;
  });

  afterEach(() => {
    delete process.env.SHALOM_PRODUCT_ID;
  });

  /** Stub del flujo completo con el catálogo indicado. */
  const stubFlow = (products: any[]) => {
    mockHttpClient.post.mockImplementation(async (path: string) => {
      if (path === '/service-orders/recipients/search') {
        return { success: true, data: { uuid: 'recipient-uuid-9' } };
      }
      if (path === '/envia_ya/products') {
        return { success: true, message: '', data: { success: true, message: '', data: products } };
      }
      if (path === '/envia_ya/tariff/calculate') {
        return { success: true, data: { tariff: { cajapaquetem: 15, sobre: 8 }, price: 15 } };
      }
      if (path === '/envia_ya/service_order/save') {
        return { success: true, data: { guia: 103149077, codigo: 'HC7N', serie: 'V207', ose_id: 106620694, precio: 15 } };
      }
      return { success: false, message: `endpoint inesperado: ${path}` };
    });
  };

  const savePayload = () => {
    const call = mockHttpClient.post.mock.calls.find((c) => c[0] === '/envia_ya/service_order/save');
    return call ? call[1] : undefined;
  };

  it('elige la categoría MÁS PEQUEÑA que contiene el paquete real (25×8×30 cm / 0.8 kg), nunca la última de la lista', async () => {
    stubFlow(catalogInMeters());

    const result = await adapter.createShipment(INPUT);

    expect(result.success).toBe(true);
    const payload = savePayload();
    expect(payload).toBeTruthy();
    // S (25×20×20 cm) no contiene 30×25×8 → M (40×30×30) es la más pequeña que sí
    expect(payload.tipo_producto).toBe(1093);
    // jamás una categoría que NO contiene el paquete (Sobre/XXS/XS/S ni «Otra medida»)
    expect([3, 1096, 1090, 1091, 4]).not.toContain(payload.tipo_producto);
  });

  it('lee los límites del catálogo en METROS aunque superen 1 m (la regla vieja «máx < 1 → ×100» los trataba como cm y elegía otra categoría)', async () => {
    stubFlow([
      // 150 × 120 × 100 cm (expresados en metros): ES la categoría correcta
      { id: 900, title: 'Caja Paquete XL', content: '100 x 120 x 150', measurements: { width: 1.5, height: 1.2, length: 1, weight: 25 } },
      // 50 × 50 × 5 cm: NO contiene el paquete (5 cm de alto < 8 cm) pero es
      // la de MAYOR peso del catálogo → la vieja regla caía aquí por fallback
      { id: 901, title: 'Caja Paquete Plana', content: '50 x 50 x 5', measurements: { width: 0.5, height: 0.5, length: 0.05, weight: 30 } },
    ]);

    const result = await adapter.createShipment(INPUT);

    expect(result.success).toBe(true);
    expect(savePayload()?.tipo_producto).toBe(900);
    expect(savePayload()?.tipo_producto).not.toBe(901);
  });

  it('orienta el bulto real a los ejes de la categoría elegida (mismo paquete girado): el portal valida ancho/alto/largo POR EJE', async () => {
    // Catálogo con la FORMA REAL capturada del portal (medidas en metros).
    // La única categoría que contiene 25×8×30 cm es L (42×30×23) y su eje
    // «largo» mide 23 cm < 30 cm: sin girar el bulto el portal responde
    // «Supera las dimensiones de la categoría de la agencia».
    stubFlow([
      { id: 3, title: 'Sobre', content: 'A4', measurements: { width: 0.15, height: 0.1, length: 0.1, weight: 0.25 } },
      { id: 1090, title: 'Caja Paquete XS', content: '15 x 20 x 12', measurements: { width: 0.15, height: 0.2, length: 0.2, weight: 0.5 } },
      { id: 5, title: 'Caja Paquete S', content: '20 x 30 x 12', measurements: { width: 0.2, height: 0.3, length: 0.12, weight: 2 } },
      { id: 1093, title: 'Caja Paquete M', content: '24 x 30 x 20', measurements: { width: 0.24, height: 0.3, length: 0.2, weight: 5 } },
      { id: 2, title: 'Caja Paquete L', content: '42 x 30 x 23', measurements: { width: 0.42, height: 0.3, length: 0.23, weight: 10 } },
    ]);

    const result = await adapter.createShipment(INPUT);

    expect(result.success).toBe(true);
    const payload = savePayload();
    expect(payload.tipo_producto).toBe(2); // Caja Paquete L
    // Cada eje declarado DENTRO del límite del eje correspondiente
    expect(payload.ancho).toBeLessThanOrEqual(0.42 + 1e-9);
    expect(payload.alto).toBeLessThanOrEqual(0.30 + 1e-9);
    expect(payload.largo).toBeLessThanOrEqual(0.23 + 1e-9);
    // …y sigue siendo el MISMO bulto (permutación de 0.25 / 0.08 / 0.30 m)
    const dims = [payload.ancho, payload.alto, payload.largo].map((v: number) => Math.round(v * 100)).sort((a: number, b: number) => b - a);
    expect(dims).toEqual([30, 25, 8]);
    expect(payload.peso).toBe(0.8);
  });

  it('si la categoría que contiene el paquete NO está permitida por las agencias de la ruta → 400 honesto y NO llama a service_order/save', async () => {
    // Forma real de GET /envia_ya/service_order/restricciones-categorias:
    // claves = id de agencia; paquetes.envia/recibe = ids que la sucursal admite.
    const restrictions = {
      '175': {
        envia: { nombre: 'HASTA PAQUETE S', desde: { kg: 0, m3: 0 }, hasta: { kg: 2, m3: 0.2 } },
        // NO admite 1093 (M) ni 1094 (L): las dos categorías que SÍ contienen el paquete
        paquetes: { envia: [3, 1096, 1090, 5] },
        dimensiones: {},
      },
      '102': {
        recibe: { nombre: 'HASTA PAQUETE S', desde: { kg: 0, m3: 0 }, hasta: { kg: 2, m3: 0.2 } },
        paquetes: { recibe: [3, 1096, 1090, 5] },
        dimensiones: {},
      },
    };
    mockHttpClient.get.mockImplementation(async (path: string) => {
      if (path === '/envia_ya/service_order/restricciones-categorias') {
        return { success: true, data: { success: true, data: restrictions } };
      }
      return { success: false, message: `GET inesperado: ${path}` };
    });
    stubFlow(catalogInMeters());

    const result = await adapter.createShipment(INPUT);

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/SHALOM_CATEGORY_NOT_ALLOWED/);
    // nombra el paquete real y lo que la ruta SÍ admite
    expect(result.error).toContain('25');
    expect(result.error).toContain('Las agencias de la ruta admiten: 3, 1096, 1090, 5');
    expect(result.error).toContain('Caja Paquete M'); // una categoría que sí contiene el paquete
    expect(savePayload()).toBeUndefined();
  });

  it('elige la categoría más pequeña que contiene el paquete Y que las agencias de la ruta admiten', async () => {
    const restrictions = {
      '175': {
        envia: { nombre: 'PAQUETES', desde: { kg: 0, m3: 0 }, hasta: { kg: 30, m3: 1 } },
        paquetes: { envia: [3, 1096, 1090, 5, 1093, 2] },
        dimensiones: {},
      },
      '102': {
        recibe: { nombre: 'PAQUETES', desde: { kg: 0, m3: 0 }, hasta: { kg: 30, m3: 1 } },
        paquetes: { recibe: [3, 1096, 1090, 5, 1093, 2] },
        dimensiones: {},
      },
    };
    mockHttpClient.get.mockImplementation(async (path: string) => {
      if (path === '/envia_ya/service_order/restricciones-categorias') {
        return { success: true, data: { success: true, data: restrictions } };
      }
      return { success: false, message: `GET inesperado: ${path}` };
    });
    stubFlow(catalogInMeters());

    const result = await adapter.createShipment(INPUT);

    expect(result.success).toBe(true);
    expect(savePayload()?.tipo_producto).toBe(1093); // la más pequeña que contiene Y está permitida
  });

  it('si NINGUNA categoría contiene el paquete → error honesto con el paquete vs. los límites del catálogo y NO llama a service_order/save', async () => {
    stubFlow(catalogInMeters().slice(0, 3)); // Sobre, XXS, XS: ninguno contiene 30×25×8

    const result = await adapter.createShipment(INPUT);

    expect(result.success).toBe(false);
    expect(result.guideNumber).toBe('');
    expect(result.error).toMatch(/SHALOM_PACKAGE_EXCEEDS_CATALOG/);
    // nombra el paquete real…
    expect(result.error).toContain('25');
    expect(result.error).toContain('0.8');
    expect(result.error).toContain('30');
    // …y los límites reales del catálogo (nunca una categoría que el portal rechazará)
    expect(result.error).toContain('Sobre');
    expect(savePayload()).toBeUndefined();
  });

  it('SHALOM_PRODUCT_ID fija la categoría cuando existe en el catálogo; si no existe → error honesto (nunca otra categoría)', async () => {
    stubFlow(catalogInMeters());

    process.env.SHALOM_PRODUCT_ID = '1094';
    const forced = await adapter.createShipment(INPUT);
    expect(forced.success).toBe(true);
    expect(savePayload()?.tipo_producto).toBe(1094);

    mockHttpClient.post.mockClear();
    stubFlow(catalogInMeters());
    process.env.SHALOM_PRODUCT_ID = '999999';
    const unknown = await adapter.createShipment(INPUT);
    expect(unknown.success).toBe(false);
    expect(unknown.error).toMatch(/SHALOM_PRODUCT_ID/);
    expect(savePayload()).toBeUndefined();
  });
});

describe('T26 (S22) — Tracking Shalom autenticado (/api/v1/web/rastrea/estados) y descifrado AES-CBC', () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
    delete process.env.SHALOM_RASTREA_TOKEN;
    delete process.env.SHALOM_RASTREA_SESSION_KEY;
    delete process.env.SHALOM_RASTREA_PROXY_TOKEN;
    delete process.env.SHALOM_RASTREA_COOKIE;
  });

  const encryptAesCbc = (data: unknown, keyBase64: string): string => {
    const key = Buffer.from(keyBase64, 'base64');
    const iv = randomBytes(16);
    const cipher = createCipheriv('aes-256-cbc', key, iv);
    const body = Buffer.from(typeof data === 'string' ? data : JSON.stringify(data), 'utf8');
    const enc = Buffer.concat([cipher.update(body), cipher.final()]);
    return Buffer.concat([iv, enc]).toString('base64');
  };

  it('decryptShalomRastreaPayload y unwrapRastreaResponse descifran payload {encrypted:true, data} con clave de sesión AES-256-CBC', () => {
    const key = randomBytes(32).toString('base64');
    const plain = { success: true, message: 'En tránsito', data: { origen: { fecha: '2026-12-01 10:00' } } };
    const encrypted = encryptAesCbc(plain, key);

    expect(decryptShalomRastreaPayload(encrypted, key)).toEqual(plain);
    expect(unwrapRastreaResponse({ encrypted: true, data: encrypted }, key)).toEqual(plain);
    expect(unwrapRastreaResponse(plain, key)).toEqual(plain);
  });

  it('trackByOse autentica contra /api/local/session + POST /api/v1/web/rastrea/estados con ose_id y descifra la respuesta', async () => {
    const sessionKey = randomBytes(32).toString('base64');
    process.env.SHALOM_RASTREA_SESSION_KEY = sessionKey;
    process.env.SHALOM_RASTREA_TOKEN = 'synthetic-web-token';

    const payload = {
      success: true,
      message: 'En destino',
      data: {
        numero_orden: '106612405',
        origen: { fecha: '2026-12-01 08:00' },
        destino: { fecha: '2026-12-03 11:20' },
      },
    };
    const encrypted = encryptAesCbc(payload, sessionKey);

    global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/api/local/session')) {
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          json: async () => ({ csrf: 'csrf-tok-1', expiresAt: Math.floor(Date.now() / 1000) + 600 }),
          text: async () => JSON.stringify({ csrf: 'csrf-tok-1' }),
        } as unknown as Response;
      }
      if (url === 'https://shalom.com.pe/api/v1/web/rastrea/estados') {
        const headers = init?.headers as Record<string, string>;
        expect(headers['X-Proxy-Token']).toBe('csrf-tok-1');
        expect(headers['X-Session-Key']).toBe(sessionKey);
        expect(headers['X-Auth-Token']).toBe('synthetic-web-token');
        expect(JSON.parse(String(init?.body))).toEqual({ ose_id: 108614515 });
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          json: async () => ({ encrypted: true, data: encrypted }),
          text: async () => JSON.stringify({ encrypted: true, data: encrypted }),
        } as unknown as Response;
      }
      throw new Error(`URL inesperada: ${url}`);
    }) as any;

    const mockHttpClient = createMockHttpClient();
    const adapter = new ShalomShippingAdapter(mockHttpClient as any);

    const tracked = await adapter.trackByOse(108614515);

    expect(tracked).toEqual({
      oseId: 108614515,
      trackingNumber: '106612405',
      guideNumber: '106612405',
      status: 'En destino',
    });
  });

  it('trackByOse devuelve null honesto cuando Shalom responde 401 o payload inválido (nunca datos inventados)', async () => {
    process.env.SHALOM_RASTREA_PROXY_TOKEN = 'csrf-tok-2';
    global.fetch = jest.fn(async () => ({
      ok: false,
      status: 401,
      headers: new Headers(),
      json: async () => ({ success: false, message: 'No autorizado' }),
      text: async () => JSON.stringify({ success: false, message: 'No autorizado' }),
    })) as any;

    const mockHttpClient = createMockHttpClient();
    const adapter = new ShalomShippingAdapter(mockHttpClient as any);

    await expect(adapter.trackByOse(108614515)).resolves.toBeNull();
  });
});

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
