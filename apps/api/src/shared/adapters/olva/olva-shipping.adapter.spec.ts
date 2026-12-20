import { ConfigService } from '@nestjs/config';
import { BadGatewayException, BadRequestException, Logger } from '@nestjs/common';
import {
  OLVA_ORIGIN_DISPLAY_LABEL,
  OlvaShippingAdapter,
  OlvaWafBlockedError,
  normalizeOlvaTracking,
  parseRemitoAnio,
  resolveOlvaOriginDisplayLabel,
  sanitizeOlvaReference,
} from './olva-shipping.adapter';
import { CreateShipmentInput } from '../../ports/shipping.port';
import { OlvaRegistryPort } from './olva-registry.client';

/**
 * Remitente REAL de FUSE: SOLO desde FUSE_SENDER_* (runtime del servidor).
 * Los valores de test son sintéticos y obviamente falsos — nunca un RUC o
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

const baseEmissionInput: CreateShipmentInput = {
  senderDocument: '00000000000',
  senderPhone: '000000000',
  receiverDocument: '61137172',
  receiverFullName: 'Fabrizio Rodriguez Dominguez',
  receiverPhone: '926713548',
  originAgencyId: 133,
  destinationAgencyId: 43,
  contentDescription: 'Prendas de vestir FUSE',
  declaredValuePen: 161.44,
  packageCount: 1,
  pickupCode: '3712',
};

const baseEmissionDetails = {
  destination: {
    ubigeoId: '1399',
    street: 'Av Andromeda Oeste 180',
    reference: 'Condominio Floresta Sur Edif E Dpto 507',
    addressCard: 'Av Andromeda Oeste 180, Chorrillos, Lima, Lima, Perú',
    latitude: -12.1695115,
    longitude: -77.0092996,
    deliveryType: 'D' as const,
    cargoFlag: '1',
    polygon: '8317',
  },
  articleId: 227,
  weightKg: 0.8,
  dimensionsCm: { width: 25, height: 8, length: 30 },
  pin: '3712',
};

const createMockRegistry = (): jest.Mocked<OlvaRegistryPort> => ({
  getToken: jest.fn().mockResolvedValue('token-ok'),
  createCart: jest.fn().mockResolvedValue({
    session_id: 'cart-uuid-1',
    data: { shipment_modality: 'package', who_pays: null, items: [] },
  }),
  setOrigin: jest.fn().mockResolvedValue({ session_id: 'cart-uuid-1' }),
  setWhoPays: jest.fn().mockResolvedValue({ session_id: 'cart-uuid-1' }),
  addItem: jest.fn().mockResolvedValue({ who_receive: {} }),
  updatePin: jest.fn().mockResolvedValue({ success: true }),
  createOfflinePayment: jest.fn().mockResolvedValue({ success: true }),
  getCart: jest.fn().mockResolvedValue({
    session_id: 'cart-uuid-1',
    data: {
      pricing: { total: 7.71 },
      who_pays: 'STORE',
      presale_result: { nroPedidoPreventa: 'PRE-7788', guia: '01439999-26' },
      pin: '3712',
    },
  }),
  generatePresale: jest.fn().mockResolvedValue({ success: true }),
  downloadLabel: jest.fn().mockResolvedValue({
    pdf_base64: 'JVBERi0xLjQ=',
    filename: 'rotulo-01439999.pdf',
  }),
  deleteCart: jest.fn().mockResolvedValue({ success: true }),
  resolveDestination: jest.fn().mockResolvedValue({
    ubigeoId: '1399',
    addressCard: 'Andromeda, CHORRILLOS, LIMA, LIMA, Perú',
    latitude: -12.1731784,
    longitude: -77.00675,
    polygon: '8317',
    cargoFlag: '1',
  }),
});

describe('OlvaShippingAdapter — emisión real PREPAGADA (registro oficial Olva)', () => {
  let adapter: OlvaShippingAdapter;
  let registry: jest.Mocked<OlvaRegistryPort>;

  beforeEach(() => {
    registry = createMockRegistry();
    const config = {
      get: jest.fn((key: string) => {
        if (key === 'OLVA_USER') return 'FUSE_USER';
        if (key === 'OLVA_PASSWORD') return 'FUSE_PASS_123';
        if (key === 'OLVA_REGISTRY_BASE_URL') return 'https://service-registro-envios-prod.olvacourier.com';
        return null;
      }),
    } as unknown as ConfigService;
    adapter = new OlvaShippingAdapter(config, undefined, registry);
  });

  it('emite con who_pays=STORE (flete PREPAGADO por la empresa) y jamás DESTINATION', async () => {
    const result = await adapter.createShipmentWithDetails(baseEmissionInput, baseEmissionDetails);

    expect(registry.setWhoPays).toHaveBeenCalledWith('cart-uuid-1', 'STORE');
    const whoPaysCalls = registry.setWhoPays.mock.calls.map((c) => c[1]);
    expect(whoPaysCalls).not.toContain('DESTINATION');
    expect(result.success).toBe(true);
    expect(result.guideNumber).toBe('01439999-26');
    expect(result.securityCode).toBe('3712');
    expect(result.costPen).toBe(7.71);
    expect(result.documentUrl).toContain('data:application/pdf;base64,');
    expect(result.originHeadquarterId).toBe('133');
    expect(result.originLabel).toBe(OLVA_ORIGIN_DISPLAY_LABEL);
    expect(result.originLabel).not.toMatch(/LURIN/i);
  });

  it('S4 — expone OLVA LIMA (Independencia) como etiqueta de origen (jamás LURIN) manteniendo headquarterId 133 para pago STORE', async () => {
    const result = await adapter.createShipmentWithDetails(baseEmissionInput, baseEmissionDetails);

    expect(result.success).toBe(true);
    expect(result.originLabel).toBe('OLVA LIMA (Independencia)');
    expect(result.originLabel).not.toMatch(/LURIN/i);
    // Bajo el capó se conserva sede 133 para no romper el modo prepagado STORE
    expect(result.originHeadquarterId).toBe('133');
    expect(registry.setOrigin).toHaveBeenCalledWith(
      'cart-uuid-1',
      expect.objectContaining({ headquarterId: '133' }),
    );
    expect(registry.setWhoPays).toHaveBeenCalledWith('cart-uuid-1', 'STORE');

    expect(resolveOlvaOriginDisplayLabel()).toBe('OLVA LIMA (Independencia)');
    expect(
      resolveOlvaOriginDisplayLabel({
        headquarterId: '133',
        ubigeoId: '1410',
        headquarterName: 'SEDE LURIN - AGENTE PUNTA HERMOSA',
        address: 'JR BOLOGNESI NRO 398',
        ubigeo: 'LIMA - LIMA - LURIN',
        name: 'LURIN',
      }),
    ).toBe('OLVA LIMA (Independencia)');
    expect(
      resolveOlvaOriginDisplayLabel({
        headquarterId: '43',
        ubigeoId: '1401',
        headquarterName: 'OLVA LIMA - INDEPENDENCIA',
        address: 'AV TUPAC AMARU',
        ubigeo: 'LIMA - LIMA - INDEPENDENCIA',
        name: 'INDEPENDENCIA',
      }),
    ).toBe('OLVA LIMA - INDEPENDENCIA');
  });

  it('rechaza explícitamente paymentModality=DESTINATION antes de tocar la API (regla FUSE)', async () => {
    // Reconciliado con el adaptador: devuelve success:false con el error de
    // política (mismo contrato que el resto de los rechazos) sin tocar la API.
    const result = await adapter.createShipmentWithDetails(baseEmissionInput, {
      ...baseEmissionDetails,
      paymentModality: 'DESTINATION',
    });
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/DESTINATION/i);
    expect(registry.createCart).not.toHaveBeenCalled();
    expect(registry.setWhoPays).not.toHaveBeenCalled();
  });

  it('celular del destinatario con formato que el registro de Olva no acepta → error honesto y NO se crea el carrito', async () => {
    const result = await adapter.createShipmentWithDetails(
      { ...baseEmissionInput, receiverPhone: '+51 12345678' },
      baseEmissionDetails,
    );

    expect(result.success).toBe(false);
    expect(result.guideNumber).toBe('');
    expect(result.error).toContain('OLVA_RECEIVER_PHONE_INVALID');
    expect(registry.createCart).not.toHaveBeenCalled();
  });

  it('celular con +51 y espacios → se normaliza a 9 dígitos antes de enviarlo a Olva', async () => {
    await adapter.createShipmentWithDetails(
      { ...baseEmissionInput, receiverPhone: '+51 926 713 548' },
      baseEmissionDetails,
    );

    const itemCall = registry.addItem.mock.calls[0] as any[];
    expect(itemCall[1].whoReceive.phone).toBe('926713548');
  });

  it('no registra PII del destinatario en los logs (nombre ni documento completo)', async () => {
    const logSpy = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    try {
      await adapter.createShipmentWithDetails(baseEmissionInput, baseEmissionDetails);
      const logged = logSpy.mock.calls.map((call) => String(call[0])).join('\n');
      expect(logged).not.toContain(baseEmissionInput.receiverFullName);
      expect(logged).not.toContain(baseEmissionInput.receiverDocument);
    } finally {
      logSpy.mockRestore();
    }
  });

  it('no fabrica guías: sin cliente real retorna success:false con error honesto', async () => {
    const standalone = new OlvaShippingAdapter({ get: () => null } as unknown as ConfigService);
    const result = await standalone.createShipment(baseEmissionInput);
    expect(result.success).toBe(false);
    expect(result.guideNumber).toBe('');
    expect(result.error).toBeTruthy();
  });

  it('propaga el error crudo de la courier cuando la API rechaza el carrito', async () => {
    registry.setWhoPays.mockRejectedValueOnce(
      new Error('OLVA_REGISTRY_HTTP_422: PUT /v1/cart/x/who-pays → La modalidad de pago seleccionada no está habilitada para la sede de origen.'),
    );
    const result = await adapter.createShipmentWithDetails(baseEmissionInput, baseEmissionDetails);
    expect(result.success).toBe(false);
    expect(result.error).toContain('422');
    expect(result.error).toContain('modalidad de pago');
  });
});

describe('OlvaShippingAdapter — remitente REAL desde FUSE_SENDER_* (cero identidad inventada)', () => {
  let adapter: OlvaShippingAdapter;
  let registry: jest.Mocked<OlvaRegistryPort>;
  let httpClient: { get: jest.Mock; post: jest.Mock; delete: jest.Mock };

  beforeEach(() => {
    registry = createMockRegistry();
    httpClient = { get: jest.fn(), post: jest.fn(), delete: jest.fn() };
    const config = {
      get: jest.fn((key: string) =>
        key === 'OLVA_USER' || key === 'OLVA_PASSWORD' ? 'FUSE_USER' : null,
      ),
    } as unknown as ConfigService;
    adapter = new OlvaShippingAdapter(config, httpClient, registry);
  });

  it('SIN FUSE_SENDER_* configurados → error honesto ANTES del primer call al registro oficial (cero llamadas a la courier)', async () => {
    clearSenderEnv();

    const result = await adapter.createShipmentWithDetails(
      baseEmissionInput,
      baseEmissionDetails,
    );

    expect(result.success).toBe(false);
    expect(result.guideNumber).toBe('');
    expect(result.error).toContain('FUSE_SENDER_CONFIG_MISSING');
    expect(result.error).toContain('Falta configurar el remitente real de FUSE (FUSE_SENDER_*)');
    expect(result.error).toContain('no se emiten guías con datos inventados');
    for (const key of ['FUSE_SENDER_NAME', 'FUSE_SENDER_DOCUMENT', 'FUSE_SENDER_PHONE']) {
      expect(result.error).toContain(key);
    }
    // CERO llamadas al registro oficial de Olva
    for (const fn of [
      registry.createCart,
      registry.setOrigin,
      registry.setWhoPays,
      registry.addItem,
      registry.createOfflinePayment,
      registry.getCart,
      registry.generatePresale,
      registry.downloadLabel,
    ]) {
      expect(fn).not.toHaveBeenCalled();
    }
    expect(httpClient.post).not.toHaveBeenCalled();
  });

  it('CON FUSE_SENDER_* completos → el carrito recibe la identidad EXACTA de la config (jamás «FUSE APPAREL»/RUC de relleno)', async () => {
    const result = await adapter.createShipmentWithDetails(
      baseEmissionInput,
      baseEmissionDetails,
    );

    expect(result.success).toBe(true);
    expect(registry.createCart).toHaveBeenCalledTimes(1);
    const person = registry.createCart.mock.calls[0][0];
    expect(person.documentNumber).toBe('00000000000');
    expect(person.firstNames).toBe('EMPRESA DE PRUEBA');
    expect(person.lastName).toBe('APELLIDO PATERNO PRUEBA');
    expect(person.phone).toBe('000000000');
    expect(person.documentType).toBe('RUC'); // derivado del documento real configurado
    // los defaults fabricados que IMPRESIONARON en la guía real 46003610-26
    expect(person.firstNames).not.toBe('FUSE APPAREL');
    const raw = JSON.stringify(person);
    expect(raw).not.toContain('20601234567');
    expect(raw).not.toContain('969165044');
  });

  it('un valor en BLANCO no cuenta como configurado (FUSE_SENDER_PHONE con solo espacios → cero llamadas)', async () => {
    applySenderEnv();
    process.env.FUSE_SENDER_PHONE = '   ';

    const result = await adapter.createShipmentWithDetails(
      baseEmissionInput,
      baseEmissionDetails,
    );

    expect(result.success).toBe(false);
    expect(result.error).toContain('FUSE_SENDER_CONFIG_MISSING');
    expect(result.error).toContain('FUSE_SENDER_PHONE');
    expect(registry.createCart).not.toHaveBeenCalled();
  });

  it('sin FUSE_SENDER_LAST_NAME configurado → last_name va VACÍO en el carrito (nunca un apellido inventado)', async () => {
    delete process.env.FUSE_SENDER_LAST_NAME;

    const result = await adapter.createShipmentWithDetails(
      baseEmissionInput,
      baseEmissionDetails,
    );

    expect(result.success).toBe(true);
    const person = registry.createCart.mock.calls[0][0];
    expect(person.lastName).toBe('');
    expect(person.firstNames).toBe('EMPRESA DE PRUEBA'); // el nombre obligatorio sigue completo
  });

  it('ruta legacy POST /shipments SIN FUSE_SENDER_* → cero peticiones HTTP a la courier', async () => {
    clearSenderEnv();
    const config = {
      get: jest.fn((key: string) =>
        key === 'OLVA_USER' || key === 'OLVA_PASSWORD' ? 'FUSE_USER' : null,
      ),
    } as unknown as ConfigService;
    const legacy = new OlvaShippingAdapter(config, httpClient); // sin registro → ruta legacy

    const result = await legacy.createShipment(baseEmissionInput);

    expect(result.success).toBe(false);
    expect(result.error).toContain('FUSE_SENDER_CONFIG_MISSING');
    expect(httpClient.post).not.toHaveBeenCalled();
  });

  it('ruta legacy POST /shipments CON config → el payload.sender sale SOLO de FUSE_SENDER_* (ignora lo que pase el caller)', async () => {
    httpClient.post.mockResolvedValueOnce({
      success: true,
      guide_number: '01433489-26',
      tracking_number: '01433489-26',
      cost: 16.0,
    });
    const config = {
      get: jest.fn((key: string) =>
        key === 'OLVA_USER' || key === 'OLVA_PASSWORD' ? 'FUSE_USER' : null,
      ),
    } as unknown as ConfigService;
    const legacy = new OlvaShippingAdapter(config, httpClient);

    const result = await legacy.createShipment({
      ...baseEmissionInput,
      // caller hostil / desactualizado: la identidad NO sale del input
      senderDocument: '11111111111',
      senderPhone: '111111111',
    });

    expect(result.success).toBe(true);
    const [path, payload] = httpClient.post.mock.calls[0];
    expect(path).toBe('/shipments');
    expect(payload.sender).toEqual({
      document_number: '00000000000',
      phone: '000000000',
    });
  });
});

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

describe('OlvaShippingAdapter — seguimiento REAL (T19: jamás eventos inventados)', () => {
  const trackingConfig = {
    get: jest.fn((key: string) =>
      key === 'OLVA_TRACKING_URL' ? 'https://tracking.olvacourier.com' : null,
    ),
  } as unknown as ConfigService;

  const originalFetch = global.fetch;
  let fetchMock: jest.Mock;

  const okJson = (body: unknown) => ({
    ok: true,
    status: 200,
    text: async () => JSON.stringify(body),
  });
  const notFoundHtml = () => ({
    ok: false,
    status: 404,
    text: async () => '<!DOCTYPE html><html lang="es"><body>404</body></html>',
  });

  beforeEach(() => {
    fetchMock = jest.fn();
    global.fetch = fetchMock as unknown as typeof fetch;
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it('consulta el endpoint documentado GET /v1/tracking y devuelve los eventos reales', async () => {
    fetchMock.mockResolvedValueOnce(
      okJson({
        success: true,
        carrier: 'olva',
        tracking_number: '46003610-26',
        remito: '46003610',
        year: 2026,
        status: 'in_transit',
        status_raw: 'EN RUTA A SEDE DESTINO',
        estimated_delivery: '2026-11-23T08:30:00-05:00',
        events: [
          {
            timestamp: '2026-11-22T09:45:00-05:00',
            description: 'Carga despachada hacia Chiclayo',
            location: 'PANAMERICANA NORTE',
          },
        ],
      }),
    );

    const adapter = new OlvaShippingAdapter(trackingConfig);
    const tracking = await adapter.trackShipment('46003610-26');

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const url = String(fetchMock.mock.calls[0][0]);
    expect(url).toContain('https://tracking.olvacourier.com/v1/tracking?');
    expect(url).toContain('carrier=olva');
    expect(url).toContain('number=46003610-26');
    expect(tracking).not.toBeNull();
    expect(tracking.status).toBe('in_transit');
    expect(tracking.status_raw).toBe('EN RUTA A SEDE DESTINO');
    expect(tracking.estimated_delivery).toBe('2026-11-23T08:30:00-05:00');
    expect(tracking.events).toHaveLength(1);
    expect(tracking.events[0].timestamp).toBe('2026-11-22T09:45:00-05:00');
    expect(tracking.events[0].description).toBe('Carga despachada hacia Chiclayo');
    expect(tracking.events[0].location).toBe('PANAMERICANA NORTE');
  });

  it('si el endpoint documentado no existe, usa el endpoint público real del portal de tracking', async () => {
    fetchMock
      .mockResolvedValueOnce(notFoundHtml())
      .mockResolvedValueOnce(
        okJson({
          success: true,
          data: {
            estado: 'ENTREGADO',
            historial: [
              { fecha: '22/11/2026 10:15', titulo: 'Entregado en destino', sede: 'CHICLAYO' },
            ],
          },
        }),
      );

    const adapter = new OlvaShippingAdapter(trackingConfig);
    const tracking = await adapter.trackShipment('46003610-26');

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const liveUrl = String(fetchMock.mock.calls[1][0]);
    expect(liveUrl).toContain('action=olva_get_tracking');
    expect(liveUrl).toContain('tracking=46003610');
    expect(liveUrl).toContain('emision=26');
    expect(tracking).not.toBeNull();
    expect(tracking.status).toBe('ENTREGADO');
    expect(tracking.events[0].description).toBe('Entregado en destino');
    expect(tracking.events[0].location).toBe('CHICLAYO');
    expect(tracking.events[0].timestamp).toBe('22/11/2026 10:15');
  });

  it('sin datos reales devuelve null (la vista oculta la tarjeta): cero eventos inventados', async () => {
    fetchMock
      .mockResolvedValueOnce(notFoundHtml())
      .mockResolvedValueOnce(
        okJson({ success: false, data: { msg: 'No se encontró información para el criterio.' } }),
      );

    const adapter = new OlvaShippingAdapter(trackingConfig);
    const tracking = await adapter.trackShipment('46003610-26');

    expect(tracking).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('un cliente HTTP inyectado sin datos reales también devuelve null (nunca el fallback fabricado)', async () => {
    const mockClient = {
      get: jest.fn().mockResolvedValue({}),
      post: jest.fn(),
      delete: jest.fn(),
    };
    const adapter = new OlvaShippingAdapter(trackingConfig, mockClient);

    expect(await adapter.trackShipment('46003610-26')).toBeNull();
    expect(mockClient.get).toHaveBeenCalledWith(expect.stringContaining('number=46003610-26'));
  });

  it('T33 (S29): parsea el payload REAL de admin-ajax olva_get_tracking (currentStatus + timeline[].name/legend/macro.detail) para 3275316 -> 3275316-26', async () => {
    const shortYear = new Date().getFullYear().toString().slice(-2);
    fetchMock
      .mockResolvedValueOnce(notFoundHtml())
      .mockResolvedValueOnce(
        okJson({
          success: true,
          data: {
            tracking: {
              number: '26-03275316',
              destinationAddress: 'LINCE, LIMA',
            },
            currentStatus: {
              code: 'RECEPCIONADO',
              name: 'Recepcionado',
              date: '2026-12-04T19:55:36+00:00',
            },
            timeline: [
              {
                code: 'ORIGEN',
                name: 'Origen',
                legend: 'En curso',
                order: 1,
                completed: false,
                macro: { code: 'ORIGEN', name: 'Origen', detail: 'LIMA' },
              },
              {
                code: 'DESTINO',
                name: 'Destino',
                legend: 'Pendiente',
                order: 2,
                completed: false,
                macro: { code: 'DESTINO', name: 'Destino', detail: 'LINCE' },
              },
            ],
          },
        }),
      );

    const adapter = new OlvaShippingAdapter(trackingConfig);
    const tracking = await adapter.trackShipment('3275316');

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const liveUrl = String(fetchMock.mock.calls[1][0]);
    expect(liveUrl).toContain('action=olva_get_tracking');
    expect(liveUrl).toContain('tracking=3275316');
    expect(liveUrl).toContain(`emision=${shortYear}`);

    expect(tracking).not.toBeNull();
    expect(tracking.tracking_number).toBe(`3275316-${shortYear}`);
    expect(tracking.status).toBe('Recepcionado');
    expect(tracking.status_raw).toBe('RECEPCIONADO');
    expect(tracking.events.length).toBeGreaterThanOrEqual(2);
    expect(tracking.events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          timestamp: '2026-12-04T19:55:36+00:00',
          description: 'Recepcionado',
          status: 'RECEPCIONADO',
        }),
        expect.objectContaining({
          description: 'Origen · En curso',
          location: 'LIMA',
          status: 'ORIGEN',
        }),
      ]),
    );
    // La etapa futura puramente pendiente no se muestra como evento ocurrido
    expect(tracking.events.some((e: any) => e.description.includes('Destino · Pendiente'))).toBe(false);
  });

  it('T33 (S29): normalizeOlvaTracking soporta timeline con eventos anidados (events/details) y currentStatus sin timeline', () => {
    const withNested = normalizeOlvaTracking(
      {
        success: true,
        data: {
          currentStatus: { code: 'EN_RUTA', name: 'En ruta', date: '2026-12-05T10:00:00+00:00' },
          timeline: [
            {
              code: 'ORIGEN',
              name: 'Origen',
              legend: 'Completado',
              completed: true,
              macro: { code: 'ORIGEN', name: 'Origen', detail: 'LIMA' },
              details: [
                {
                  date: '2026-12-04T19:55:36+00:00',
                  description: 'Recepcionado en sede Lima',
                },
              ],
            },
          ],
        },
      },
      '3275316-26',
      '3275316',
      '26',
    );
    expect(withNested).not.toBeNull();
    expect(withNested!.status).toBe('En ruta');
    expect(withNested!.status_raw).toBe('EN_RUTA');
    expect(withNested!.events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          timestamp: '2026-12-04T19:55:36+00:00',
          description: 'Recepcionado en sede Lima',
          location: 'LIMA',
        }),
      ]),
    );

    const statusOnly = normalizeOlvaTracking(
      {
        success: true,
        data: {
          currentStatus: {
            code: 'RECEPCIONADO',
            name: 'Recepcionado',
            date: '2026-12-04T19:55:36+00:00',
          },
          timeline: [],
        },
      },
      '3275316-26',
      '3275316',
      '26',
    );
    expect(statusOnly).not.toBeNull();
    expect(statusOnly!.status).toBe('Recepcionado');
    expect(statusOnly!.events).toEqual([
      {
        timestamp: '2026-12-04T19:55:36+00:00',
        description: 'Recepcionado',
        location: null,
        status: 'RECEPCIONADO',
      },
    ]);
  });

  it('S35-API: detecta bloqueo SiteGround WAF (HTTP 202 o /.well-known/sgcaptcha/) lanzando OlvaWafBlockedError sin reintentar ni resolver CAPTCHA', async () => {
    fetchMock
      .mockResolvedValueOnce(notFoundHtml())
      .mockResolvedValueOnce({
        ok: true,
        status: 202,
        text: async () =>
          '<html><head><meta http-equiv="refresh" content="0;/.well-known/sgcaptcha/"></head></html>',
      } as unknown as Response);

    const adapter = new OlvaShippingAdapter(trackingConfig);

    await expect(adapter.trackShipment('3287402-26')).rejects.toThrow(OlvaWafBlockedError);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe('sanitizeOlvaReference', () => {
  it('extrae solo coordenadas cuando address2 trae ruido de checkout (OLVA - DOMICILIO | coords | @usuario)', () => {
    expect(
      sanitizeOlvaReference(
        'OLVA - DOMICILIO | -12.10266898477465,-77.00157458099646 | @roro_srw San borja',
        'San Borja',
      ),
    ).toBe('-12.10266898477465,-77.00157458099646');
  });

  it('limpia prefijo OLVA y @usuario cuando no hay coordenadas, o cae al distrito', () => {
    expect(sanitizeOlvaReference('OLVA - DOMICILIO | @cliente', 'San Borja')).toBe('San Borja');
    expect(
      sanitizeOlvaReference('OLVA - DOMICILIO | Frente al parque central | @cliente', 'Miraflores'),
    ).toBe('Frente al parque central');
  });

  it('conserva intacta una referencia normal escrita por el cliente', () => {
    expect(sanitizeOlvaReference('Condominio Floresta Sur Edif E Dpto 507', 'Surco')).toBe(
      'Condominio Floresta Sur Edif E Dpto 507',
    );
  });
});
