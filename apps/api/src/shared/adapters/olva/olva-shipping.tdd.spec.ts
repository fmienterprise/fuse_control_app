import { ConfigService } from '@nestjs/config';
import { OlvaShippingAdapter, parseRemitoAnio } from './olva-shipping.adapter';
import { baseEmissionInput } from './olva-shipping.harness';

import { applySenderEnv, clearSenderEnv } from './olva-shipping.harness';

beforeEach(() => applySenderEnv());
afterEach(() => clearSenderEnv());

describe('OlvaShippingAdapter (TDD Suite — Integración Nativa Olva Courier)', () => {
  let adapter: OlvaShippingAdapter;
  let mockConfigService: jest.Mocked<Partial<ConfigService>>;
  let mockHttpClient: {
    get: jest.Mock;
    post: jest.Mock;
    delete: jest.Mock;
  };

  beforeEach(() => {
    mockConfigService = {
      get: jest.fn((key: string) => {
        if (key === 'OLVA_USER') return 'FUSE_USER';
        if (key === 'OLVA_PASSWORD') return 'FUSE_PASS_123';
        if (key === 'OLVA_BASE_URL') return 'https://sandbox.tracking-peru.com/v1';
        if (key === 'OLVA_TRACKING_URL') return 'https://tracking.olvacourier.com';
        return null;
      }),
    } as any;

    mockHttpClient = {
      get: jest.fn(),
      post: jest.fn(),
      delete: jest.fn(),
    };

    adapter = new OlvaShippingAdapter(mockConfigService as unknown as ConfigService, mockHttpClient);
  });

  describe('Remito-Año Parser Helper', () => {
    it('debe parsear correctamente el formato Remito-Año con guion corto (ej. 01433489-26 -> remito 01433489, anio 2026)', () => {
      const parsed = parseRemitoAnio('01433489-26');
      expect(parsed.remito).toBe('01433489');
      expect(parsed.anio).toBe('2026');
    });

    it('debe parsear año de 4 dígitos si viene completo (ej. 01433489-2026)', () => {
      const parsed = parseRemitoAnio('01433489-2026');
      expect(parsed.remito).toBe('01433489');
      expect(parsed.anio).toBe('2026');
    });

    it('debe manejar códigos sin guion asignando el año actual por defecto y formattedCode con año de 2 dígitos', () => {
      const currentYear = new Date().getFullYear().toString();
      const shortYear = currentYear.slice(-2);
      const parsed = parseRemitoAnio('01433489');
      expect(parsed.remito).toBe('01433489');
      expect(parsed.anio).toBe(currentYear);
      expect(parsed.formattedCode).toBe(`01433489-${shortYear}`);

      const parsedReal = parseRemitoAnio('3275316');
      expect(parsedReal.remito).toBe('3275316');
      expect(parsedReal.anio).toBe(currentYear);
      expect(parsedReal.formattedCode).toBe(`3275316-${shortYear}`);
    });

    it('debe manejar entradas con espacios y entradas vacías elegantemente', () => {
      const currentYear = new Date().getFullYear().toString();
      const parsedWithSpaces = parseRemitoAnio('  01433489 - 26  ');
      expect(parsedWithSpaces.remito).toBe('01433489');
      expect(parsedWithSpaces.anio).toBe('2026');

      const empty = parseRemitoAnio('');
      expect(empty.remito).toBe('');
      expect(empty.anio).toBe(currentYear);
    });
  });

  describe('listAgencies', () => {
    it('debe listar todas las agencias de Olva Courier normalizadas', async () => {
      mockHttpClient.get.mockResolvedValueOnce({
        agencies: [
          {
            id: '948',
            name: 'AGENTE OLVA MIRAFLORES - BENAVIDES C18',
            department: 'LIMA',
            province: 'LIMA',
            district: 'MIRAFLORES',
            address: 'AV ALFREDO BENAVIDES NRO 1851',
            ubigeo: '150122',
          },
          {
            id: '102',
            name: 'OFICINA OLVA CHICLAYO',
            department: 'LAMBAYEQUE',
            province: 'CHICLAYO',
            district: 'CHICLAYO',
            address: 'AV BOLOGNESI 456',
            ubigeo: '140101',
          },
        ],
      });

      const agencies = await adapter.listAgencies();
      expect(agencies).toHaveLength(2);
      expect(agencies[0].name).toBe('AGENTE OLVA MIRAFLORES - BENAVIDES C18');
      expect(agencies[0].department).toBe('LIMA');
      expect(agencies[0].ubigeo).toBe('150122');
      expect(agencies[1].department).toBe('LAMBAYEQUE');
    });

    it('debe filtrar agencias por departamento si se especifica', async () => {
      mockHttpClient.get.mockResolvedValueOnce({
        agencies: [
          {
            id: '948',
            name: 'AGENTE OLVA MIRAFLORES - BENAVIDES C18',
            department: 'LIMA',
            province: 'LIMA',
            district: 'MIRAFLORES',
            address: 'AV ALFREDO BENAVIDES NRO 1851',
            ubigeo: '150122',
          },
          {
            id: '102',
            name: 'OFICINA OLVA CHICLAYO',
            department: 'LAMBAYEQUE',
            province: 'CHICLAYO',
            district: 'CHICLAYO',
            address: 'AV BOLOGNESI 456',
            ubigeo: '140101',
          },
        ],
      });

      const limaAgencies = await adapter.listAgencies('LIMA');
      expect(limaAgencies).toHaveLength(1);
      expect(limaAgencies[0].name).toContain('MIRAFLORES');
      expect(limaAgencies[0].department).toBe('LIMA');
    });
  });

  describe('respuestas incompletas de la courier (cero datos inventados)', () => {
    let httpClient: { get: jest.Mock; post: jest.Mock; delete: jest.Mock };
    let legacy: OlvaShippingAdapter;

    beforeEach(() => {
      httpClient = { get: jest.fn(), post: jest.fn(), delete: jest.fn() };
      const config = {
        get: jest.fn((key: string) =>
          key === 'OLVA_USER' || key === 'OLVA_PASSWORD' ? 'FUSE_USER' : null,
        ),
      } as unknown as ConfigService;
      // Sin registro oficial → ruta legacy POST /shipments
      legacy = new OlvaShippingAdapter(config, httpClient);
    });

    it('POST /shipments responde success SIN número de guía → success:false honesto, cero guía aleatoria', async () => {
      httpClient.post.mockResolvedValueOnce({ success: true, cost: 16.0 });

      const result = await legacy.createShipment(baseEmissionInput);

      expect(httpClient.post).toHaveBeenCalledTimes(1);
      expect(result.success).toBe(false);
      expect(result.guideNumber).toBe('');
      expect(result.trackingNumber).toBe('');
      expect(result.costPen).toBe(0);
      expect(result.error).toContain('OLVA_NO_GUIDE_NUMBER');
      expect(result.error).toMatch(/no se registra.*gu[ií]a inventada/i);
    });

    it('POST /shipments responde success SIN costo → success:false honesto, cero precio por defecto (la guía real se nombra en el error)', async () => {
      httpClient.post.mockResolvedValueOnce({
        success: true,
        guide_number: '01439999-26',
        tracking_number: '01439999-26',
      });

      const result = await legacy.createShipment(baseEmissionInput);

      expect(result.success).toBe(false);
      expect(result.costPen).toBe(0);
      expect(result.error).toContain('OLVA_NO_COST');
      expect(result.error).toContain('01439999-26');
      expect(result.error).toMatch(/no se guarda.*precio inventado/i);
    });

    it('trackBatch SIN datos de la courier → [] honesto (nunca «En tránsito» ni ubicación fabricada)', async () => {
      httpClient.post.mockResolvedValueOnce({});
      expect(await legacy.trackBatch(['01439999-26'])).toEqual([]);

      const standalone = new OlvaShippingAdapter(mockConfigService as unknown as ConfigService);
      expect(await standalone.trackBatch(['01439999-26'])).toEqual([]);
    });

    it('trackByOse SIN datos de la courier → null honesto (nunca guía ni estado inventados)', async () => {
      httpClient.get.mockResolvedValueOnce({});
      expect(await legacy.trackByOse(1439999)).toBeNull();

      const standalone = new OlvaShippingAdapter(mockConfigService as unknown as ConfigService);
      expect(await standalone.trackByOse(1439999)).toBeNull();
    });
  });

  describe('createShipment', () => {
    it('debe emitir guía de envío con número de guía formateado en Remito-Año', async () => {
      mockHttpClient.post.mockResolvedValueOnce({
        success: true,
        tracking_number: '01433489-26',
        guide_number: '01433489-26',
        remito: '01433489',
        anio: '26',
        cost: 16.0,
        voucher_url: 'https://wap.olvacourier.com/voucher/01433489',
        label_url: 'https://wap.olvacourier.com/rotulo/01433489',
        security_code: '9482',
        ose_id: 1433489,
        series: '26',
      });

      const result = await adapter.createShipment({
        senderDocument: '00000000000',
        senderPhone: '000000000',
        receiverDocument: '74986739',
        receiverFullName: 'Jair Puescas',
        receiverPhone: '935024407',
        originAgencyId: 71,
        destinationAgencyId: 102,
        contentDescription: 'Prenda FUSE',
        declaredValuePen: 135.0,
        packageCount: 1,
        pickupCode: '9482',
      });

      expect(result.success).toBe(true);
      expect(result.guideNumber).toBe('01433489-26');
      expect(result.trackingNumber).toBe('01433489-26');
      expect(result.costPen).toBe(16.0);
      expect(result.labelUrl).toContain('rotulo');
      expect(result.securityCode).toBe('9482');
    });
  });

  describe('trackShipment', () => {
    it('debe invocar tracking separando Remito y Año usando el parser', async () => {
      mockHttpClient.get.mockResolvedValueOnce({
        carrier: 'olva',
        number: '01433489-26',
        remito: '01433489',
        anio: '2026',
        status: 'in_transit',
        status_raw: 'EN TRÁNSITO A CHICLAYO',
        events: [
          { date: '2026-11-14 10:00', description: 'Recepción en Almacén Lima' },
          { date: '2026-11-14 14:00', description: 'En tránsito' },
        ],
      });

      const tracking = await adapter.trackShipment('01433489-26');

      expect(tracking).not.toBeNull();
      expect(tracking.remito).toBe('01433489');
      expect(mockHttpClient.get).toHaveBeenCalledWith(
        expect.stringContaining('number=01433489-26'),
      );
    });
  });

  describe('holdShipment y releaseShipment', () => {
    it('debe retener el envío por motivos de fraude o prevención', async () => {
      mockHttpClient.post.mockResolvedValueOnce({ success: true, message: 'Guía retenida' });

      const success = await adapter.holdShipment('01433489-26', '9482');
      expect(success).toBe(true);
      expect(mockHttpClient.post).toHaveBeenCalledWith(
        expect.stringContaining('shipments'),
        expect.objectContaining({
          guia: '01433489-26',
          codigo: '9482',
          tipo: 'retencion_entrega',
        }),
      );
    });

    it('debe liberar el envío retenido para continuar despacho', async () => {
      mockHttpClient.post.mockResolvedValueOnce({ success: true, message: 'Carga liberada' });

      const success = await adapter.releaseShipment('01433489-26', '9482');
      expect(success).toBe(true);
      expect(mockHttpClient.post).toHaveBeenCalledWith(
        expect.stringContaining('shipments'),
        expect.objectContaining({
          guia: '01433489-26',
          codigo: '9482',
          tipo: 'liberacion_carga',
        }),
      );
    });
  });

  describe('updatePickupCode y getLabelUrl', () => {
    it('debe actualizar la clave secreta / PIN de recojo', async () => {
      mockHttpClient.post.mockResolvedValueOnce({ success: true });

      const updated = await adapter.updatePickupCode('01433489-26', '9482', '5566');
      expect(updated).toBe(true);
      expect(mockHttpClient.post).toHaveBeenCalledWith(
        expect.stringContaining('pickup-code'),
        expect.objectContaining({
          guia: '01433489-26',
          codigo: '9482',
          clave: '5566',
        }),
      );
    });

    it('debe retornar la URL del rótulo oficial para impresión térmica', async () => {
      mockHttpClient.post.mockResolvedValueOnce({
        success: true,
        url: 'https://wap.olvacourier.com/rotulo/token?ose=1433489',
      });

      const labelUrl = await adapter.getLabelUrl('1433489');
      expect(labelUrl).toBe('https://wap.olvacourier.com/rotulo/token?ose=1433489');
    });
  });

  describe('Salud de la sesión y restricciones', () => {
    it('debe verificar salud de sesión como healthy cuando OLVA_USER y OLVA_PASSWORD están presentes', async () => {
      const health = await adapter.checkSessionHealth();
      expect(health.healthy).toBe(true);
      expect(health.ttlSeconds).toBeGreaterThan(0);
    });

    it('debe reportar unhealthy si faltan credenciales', async () => {
      const unauthConfig = {
        get: jest.fn().mockReturnValue(''),
      } as unknown as ConfigService;
      const unauthAdapter = new OlvaShippingAdapter(unauthConfig);

      const health = await unauthAdapter.checkSessionHealth();
      expect(health.healthy).toBe(false);
    });

    it('debe proveer las restricciones oficiales de Olva Courier', async () => {
      const restrictions = await adapter.getRestrictions();
      expect(restrictions.peso_maximo_kg).toBe(50);
      expect(restrictions.volumen_maximo_m3).toBe(1.5);
      expect(restrictions.categorias_permitidas).toContain('ROPA');
    });
  });
});
