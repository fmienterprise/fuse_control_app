import { ShalomShippingAdapter } from './shalom-shipping.adapter';
import { BadGatewayException, BadRequestException } from '@nestjs/common';
import { applySenderEnv, clearSenderEnv, createMockHttpClient } from './shalom-shipping.harness';

beforeEach(() => applySenderEnv());
afterEach(() => clearSenderEnv());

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
