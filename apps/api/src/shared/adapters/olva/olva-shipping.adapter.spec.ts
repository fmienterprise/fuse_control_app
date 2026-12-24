import { ConfigService } from '@nestjs/config';
import { Logger } from '@nestjs/common';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  OLVA_ORIGIN_DISPLAY_LABEL,
  OlvaShippingAdapter,
  resolveOlvaOriginDisplayLabel,
  sanitizeOlvaReference,
} from './olva-shipping.adapter';
import { OlvaRegistryPort } from './olva-registry.client';
import {
  baseEmissionDetails,
  baseEmissionInput,
  createMockRegistry,
} from './olva-shipping.harness';
import { DocumentStorageService } from '../../infrastructure/document-storage.service';

import { applySenderEnv, clearSenderEnv } from './olva-shipping.harness';

beforeEach(() => applySenderEnv());
afterEach(() => clearSenderEnv());

// Fase 1 (DB-02): el rótulo del harness vive en el storage; la columna solo
// recibe `shipping-docs/{guideNumber}/{sha256}.pdf`.
const HARNESS_LABEL_SHA = crypto
  .createHash('sha256')
  .update(Buffer.from('JVBERi0xLjQ=', 'base64'))
  .digest('hex');
const HARNESS_LABEL_REF = `shipping-docs/01439999-26/${HARNESS_LABEL_SHA}.pdf`;

async function makeStorageDir(): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), 'fuse-olva-adapter-spec-'));
}

describe('OlvaShippingAdapter — emisión real PREPAGADA (registro oficial Olva)', () => {
  let adapter: OlvaShippingAdapter;
  let registry: jest.Mocked<OlvaRegistryPort>;
  let storageTmpDir: string;
  let storage: DocumentStorageService;

  beforeEach(async () => {
    storageTmpDir = await makeStorageDir();
    storage = new DocumentStorageService(storageTmpDir);
    registry = createMockRegistry();
    const config = {
      get: jest.fn((key: string) => {
        if (key === 'OLVA_USER') return 'FUSE_USER';
        if (key === 'OLVA_PASSWORD') return 'FUSE_PASS_123';
        if (key === 'OLVA_REGISTRY_BASE_URL') return 'https://service-registro-envios-prod.olvacourier.com';
        return null;
      }),
    } as unknown as ConfigService;
    adapter = new OlvaShippingAdapter(config, undefined, registry, storage);
  });

  afterEach(async () => {
    await fs.rm(storageTmpDir, { recursive: true, force: true });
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
    // Fase 1: la columna lleva la referencia al storage, jamás el binario.
    expect(result.documentUrl).toBe(HARNESS_LABEL_REF);
    expect(result.documentUrl).not.toContain('data:');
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
  let storageTmpDir: string;
  let storage: DocumentStorageService;

  beforeEach(async () => {
    storageTmpDir = await makeStorageDir();
    storage = new DocumentStorageService(storageTmpDir);
    registry = createMockRegistry();
    httpClient = { get: jest.fn(), post: jest.fn(), delete: jest.fn() };
    const config = {
      get: jest.fn((key: string) =>
        key === 'OLVA_USER' || key === 'OLVA_PASSWORD' ? 'FUSE_USER' : null,
      ),
    } as unknown as ConfigService;
    adapter = new OlvaShippingAdapter(config, httpClient, registry, storage);
  });

  afterEach(async () => {
    await fs.rm(storageTmpDir, { recursive: true, force: true });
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
