import { BadRequestException, HttpException } from '@nestjs/common';
import { ShippingController } from './shipping.controller';
import { QuoteOlvaUseCase } from '../application/quote-shipment.use-case';
import { OlvaCatalogsUseCase } from '../application/olva-catalogs.use-case';

/**
 * T28 — POST /shipping/quote: el cotizador REAL de Olva en la superficie que
 * el cliente web ya llama (`shippingApi.quoteTariff` → /api/shipping/quote,
 * que hasta ahora respondía 404).
 *
 * Contrato:
 *  · destino resuelto desde la ciudad/provincia REALES contra el catálogo
 *    oficial de ubigeos de Olva (sin destino único → 400 honesto);
 *  · precio leído del cotizador OFICIAL de Olva (olva_calculate_shipping);
 *  · courier no alcanzable → 502 con el error VERBATIM (la cotización queda
 *    pendiente: FUSE jamás sustituye la tarifa por una interna).
 */

const REAL_CATALOG = [
  { ubigeo_code: '180101', department: 'MOQUEGUA', province: 'MARISCAL NIETO', district: 'MOQUEGUA', ubigeo_id: '1648' },
  { ubigeo_code: '150119', department: 'LIMA', province: 'LIMA', district: 'LURIN', ubigeo_id: '1410' },
  { ubigeo_code: '150117', department: 'LIMA', province: 'LIMA', district: 'LOS OLIVOS', ubigeo_id: '1408' },
  { ubigeo_code: '150101', department: 'LIMA', province: 'LIMA', district: 'LIMA', ubigeo_id: '1392' },
  { ubigeo_code: '150125', department: 'LIMA', province: 'LIMA', district: 'PUENTE PIEDRA', ubigeo_id: '1416' },
];

const jsonResponse = (body: any, ok = true, status = 200) => ({
  ok,
  status,
  text: async () => JSON.stringify(body),
  json: async () => body,
});

const makeController = (catalog: any[] = REAL_CATALOG) => {
  const olvaRegistry = { ubigeos: jest.fn().mockResolvedValue({ data: catalog }) };
  const controller = new ShippingController(
    {
      quoteOlva: new QuoteOlvaUseCase(olvaRegistry as any),
      olvaCatalogs: new OlvaCatalogsUseCase(olvaRegistry as any),
    } as any,
    {} as any,
    {} as any,
  );
  return { controller, olvaRegistry };
};

describe('POST /shipping/quote — cotizador oficial de Olva (T28)', () => {
  let fetchSpy: jest.SpyInstance;

  afterEach(() => {
    fetchSpy?.mockRestore();
  });

  it('cotiza con la ciudad/provincia reales resueltas al ubigeo del catálogo (S/ reales, cero tarifas internas)', async () => {
    const { controller } = makeController();
    fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValue(
      jsonResponse({ success: true, data: { status: true, amount: '17.61', delivery_type: 'D' } }) as any,
    );

    const res = await controller.quote({
      carrier: 'olva',
      city: 'SAN ANTONIO',
      province: 'Moquegua',
    });

    expect(res).toEqual({
      success: true,
      carrier: 'olva',
      amountPen: 17.61,
      deliveryType: 'D',
      // Origen real de FUSE para Olva: Independencia (150112)
      originUbigeo: '150112',
      destinationUbigeo: '180101',
      source: 'https://www.olvacourier.com/cotizar/ (olva_calculate_shipping)',
      // L17 HIGH #1 — alcance server-owned; sin zona declarada → nacional.
      olvaScope: 'national',
    });

    // Payload REAL del cotizador oficial (action + partner_rate + ubigeos + medidas)
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url, init] = fetchSpy.mock.calls[0];
    expect(String(url)).toContain('olvacourier.com/wp-admin/admin-ajax.php');
    const params = new URLSearchParams(String(init.body));
    expect(params.get('action')).toBe('olva_calculate_shipping');
    expect(params.get('partner_rate')).toBe('true');
    expect(params.get('ubigeo_code_origin')).toBe('150112');
    expect(params.get('ubigeo_code_destiny')).toBe('180101');
    expect(params.get('delivery_type')).toBe('D');
    expect(params.get('shipment_type')).toBe('2');
    expect(params.get('weight')).toBe('0.6');
  });

  it('usa el ubigeo REAL del origen Olva FUSE (Independencia 150112), jamás Lurín', async () => {
    const { controller } = makeController();
    fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValue(
      jsonResponse({ success: true, data: { status: true, amount: '7.50' } }) as any,
    );

    const res = await controller.quote({ destinationUbigeo: '150125' });

    expect(res.originUbigeo).toBe('150112');
    expect(res.amountPen).toBe(7.5);
    const [, init] = fetchSpy.mock.calls[0];
    const params = new URLSearchParams(String(init.body));
    expect(params.get('ubigeo_code_origin')).toBe('150112');
    expect(params.get('partner_rate')).toBe('true');
  });

  it('soporta shipmentType=1 (Documentos) con peso 0.2kg y dimensiones 0 como olvacourier.com/cotizar/', async () => {
    const { controller } = makeController();
    fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValue(
      jsonResponse({ success: true, data: { status: true, amount: '7.50' } }) as any,
    );

    const res = await controller.quote({
      destinationUbigeo: '150125',
      shipmentType: '1',
      deliveryType: 'D',
    });

    expect(res.amountPen).toBe(7.5);
    const [, init] = fetchSpy.mock.calls[0];
    const params = new URLSearchParams(String(init.body));
    expect(params.get('shipment_type')).toBe('1');
    expect(params.get('weight')).toBe('0.2');
    expect(params.get('length')).toBe('0');
    expect(params.get('width')).toBe('0');
    expect(params.get('height')).toBe('0');
  });

  it('acepta el ubigeo de destino ya resuelto y respeta el origen indicado', async () => {
    const { controller } = makeController();
    fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValue(
      jsonResponse({ success: true, data: { status: true, amount: '7.00' } }) as any,
    );

    const res = await controller.quote({
      originUbigeo: '150117',
      destinationUbigeo: '150101',
    });

    expect(res.amountPen).toBe(7);
    expect(res.originUbigeo).toBe('150117');
    expect(res.destinationUbigeo).toBe('150101');
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it('sin destino resoluble → 400 honesto y NO se llama al cotizador', async () => {
    const { controller } = makeController();
    fetchSpy = jest.spyOn(global, 'fetch');

    await expect(
      controller.quote({ city: 'Ciudad de Narnia', province: 'Narnia' }),
    ).rejects.toThrow(BadRequestException);
    await expect(controller.quote({})).rejects.toThrow(/ciudad\/provincia reales/);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('la courier responde un error → 502 con el texto VERBATIM (la cotización queda pendiente)', async () => {
    const { controller } = makeController();
    fetchSpy = jest
      .spyOn(global, 'fetch')
      .mockResolvedValue(jsonResponse({ success: false, data: { message: 'Información incorrecta' } }, false, 500) as any);

    const err = await controller
      .quote({ destinationUbigeo: '180101' })
      .catch((e) => e);

    expect(err).toBeInstanceOf(HttpException);
    expect(err.getStatus()).toBe(502);
    expect(err.message).toContain('Información incorrecta');
  });

  it('S9: addressCard + Lima/Lima resuelve Puente Piedra, no el ubigeo genérico de Lima', async () => {
    const { controller } = makeController();
    fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValue(
      jsonResponse({ success: true, data: { status: true, amount: '12.50' } }) as any,
    );

    const res = await controller.quote({
      carrier: 'olva',
      addressCard: 'Mz A Lt 5 Urb. El Trebol, Puente Piedra, Lima',
      city: 'Lima',
      province: 'Lima',
    });

    expect(res.destinationUbigeo).toBe('150125');
    const [, init] = fetchSpy.mock.calls[0];
    expect(new URLSearchParams(String(init.body)).get('ubigeo_code_destiny')).toBe('150125');
  });

  it('S9: destinationUbigeo explícito conserva prioridad aunque addressCard indique otro distrito', async () => {
    const { controller, olvaRegistry } = makeController();
    fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValue(
      jsonResponse({ success: true, data: { status: true, amount: '12.50' } }) as any,
    );

    const res = await controller.quote({
      destinationUbigeo: '150101',
      addressCard: 'Puente Piedra, Lima',
      city: 'Lima',
      province: 'Lima',
    });

    expect(res.destinationUbigeo).toBe('150101');
    expect(olvaRegistry.ubigeos).not.toHaveBeenCalled();
  });

  it('S9: addressCard ambigua → 400 y no llama al cotizador', async () => {
    const { controller } = makeController();
    fetchSpy = jest.spyOn(global, 'fetch');

    await expect(
      controller.quote({
        addressCard: 'Entre Puente Piedra y Los Olivos, Lima',
        city: 'Lima',
        province: 'Lima',
      }),
    ).rejects.toThrow(BadRequestException);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('S9: la sugerencia usa addressCard para distinguir Puente Piedra de Lima', async () => {
    const { controller } = makeController();

    const res = await controller.getOlvaUbigeos(
      'Lima',
      'Lima',
      'Mz A Lt 5 Urb. El Trebol, Puente Piedra, Lima',
    );

    expect(res.suggestedUbigeoId).toBe('1416');
    expect(res.suggestedLabel).toContain('PUENTE PIEDRA');
  });

  it('courier sin cotizador expuesto → 400 honesto (la tarifa jamás se finge)', async () => {
    const { controller } = makeController();
    fetchSpy = jest.spyOn(global, 'fetch');

    await expect(controller.quote({ carrier: 'dhl' })).rejects.toThrow(/OLVA/i);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

/**
 * Auditoría L17 hallazgo HIGH #1 — el alcance Lima/Callao se impone en el
 * SERVIDOR: una cotización Olva declarada con `zona='lima'` que resuelve un
 * destino fuera de Lima/Callao se rechaza con 400 honesto (antes solo el
 * navegador filtraba el dropdown de distritos). Sin zona declarada el
 * alcance es `national` (método 454 / provincia: cobertura nacional de Olva).
 */
describe('POST /shipping/quote — alcance Olva Lima/Callao en el servidor (L17 HIGH #1)', () => {
  let fetchSpy: jest.SpyInstance;

  afterEach(() => {
    fetchSpy?.mockRestore();
  });

  it('zona=lima + ubigeo FUERA de Lima/Callao → 400 OLVA_SCOPE_LIMA_CALLAO y NO se cotiza', async () => {
    const { controller } = makeController();
    fetchSpy = jest.spyOn(global, 'fetch');

    await expect(
      controller.quote({ carrier: 'olva', destinationUbigeo: '180101', zona: 'lima' }),
    ).rejects.toThrow(/OLVA_SCOPE_LIMA_CALLAO/);
    await expect(
      controller.quote({ carrier: 'olva', destinationUbigeo: '150201', zona: 'lima' }),
    ).rejects.toThrow(/OLVA_SCOPE_LIMA_CALLAO/);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('zona=lima + destino EN cobertura → cotiza y declara olvaScope=lima_callao', async () => {
    const { controller } = makeController();
    fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValue(
      jsonResponse({ success: true, data: { status: true, amount: '7.50' } }) as any,
    );

    const res = await controller.quote({
      carrier: 'olva',
      destinationUbigeo: '150112',
      zona: 'lima',
    });

    expect(res.amountPen).toBe(7.5);
    expect(res.olvaScope).toBe('lima_callao');
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it('zona=lima + ciudad resuelta del catálogo a provincia → 400 (manda el catálogo), sin cotizar', async () => {
    const { controller } = makeController();
    fetchSpy = jest.spyOn(global, 'fetch');

    await expect(
      controller.quote({
        carrier: 'olva',
        city: 'SAN ANTONIO',
        province: 'Moquegua',
        zona: 'lima',
      }),
    ).rejects.toThrow(/OLVA_SCOPE_LIMA_CALLAO/);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('sin zona o con zona=provincia → alcance national: los destinos nacionales se cotizan igual', async () => {
    const { controller } = makeController();
    fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValue(
      jsonResponse({ success: true, data: { status: true, amount: '17.61' } }) as any,
    );

    const sinZona = await controller.quote({ carrier: 'olva', destinationUbigeo: '180101' });
    const provincia = await controller.quote({
      carrier: 'olva',
      destinationUbigeo: '180101',
      zona: 'provincia',
    });

    expect(sinZona.olvaScope).toBe('national');
    expect(provincia.olvaScope).toBe('national');
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it('las respuestas Shalom no llevan olvaScope (contrato Shalom intacto)', async () => {
    const { controller } = makeController();

    const res: any = await controller.quote({ carrier: 'shalom', bulto: 'caja_xs', zona: 'lima' });

    expect(res.olvaScope).toBeUndefined();
  });
});

/**
 * F5 hallazgo #2 — POST /shipping/quote con carrier='shalom' sirve la
 * tarifa oficial de `domain/courier-tariffs` (bulto+zona): la misma tabla
 * que posee el backend, sin red y sin monto inventado. El badge de
 * cotización del front (sales/view/page.tsx) muestra EXACTAMENTE este
 * `tariffPen` — los números del badge no cambian.
 */
describe('POST /shipping/quote — tarifa oficial Shalom desde courier-tariffs (F5 hallazgo #2)', () => {
  let fetchSpy: jest.SpyInstance;

  afterEach(() => {
    fetchSpy?.mockRestore();
  });

  it('responde el contrato {success, carrier, tariffPen, bulto, zona} sin llamar al cotizador de Olva', async () => {
    const { controller } = makeController();
    fetchSpy = jest.spyOn(global, 'fetch');

    const res = await controller.quote({ carrier: 'shalom', bulto: 'caja_xs', zona: 'lima' });

    expect(res).toEqual({
      success: true,
      carrier: 'shalom',
      tariffPen: 'S/ 12.00',
      bulto: 'caja_xs',
      zona: 'lima',
    });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('fija la tarifa de cada bulto Shalom (los números del badge no cambian)', async () => {
    const { controller } = makeController();

    await expect(
      controller.quote({ carrier: 'shalom', bulto: 'sobre', zona: 'lima' }),
    ).resolves.toEqual(expect.objectContaining({ tariffPen: 'S/ 8.00' }));
    await expect(
      controller.quote({ carrier: 'shalom', bulto: 'caja_s', zona: 'provincia' }),
    ).resolves.toEqual(expect.objectContaining({ tariffPen: 'S/ 13.00 – 18.00' }));
    await expect(
      controller.quote({ carrier: 'shalom', bulto: 'caja_m', zona: 'lima' }),
    ).resolves.toEqual(expect.objectContaining({ tariffPen: 'S/ 18.00 – 25.00' }));
    // Shalom no tiene dimensión de zona: la fila es igual en ambas zonas
    await expect(
      controller.quote({ carrier: 'shalom', bulto: 'caja_xs', zona: 'provincia' }),
    ).resolves.toEqual(expect.objectContaining({ tariffPen: 'S/ 12.00' }));
  });

  it('bulto desconocido o faltante → 400 honesto con el listado de bultos oficiales', async () => {
    const { controller } = makeController();

    await expect(
      controller.quote({ carrier: 'shalom', bulto: 'paquete', zona: 'lima' }),
    ).rejects.toThrow(/bulto inválido para shalom/);
    await expect(controller.quote({ carrier: 'shalom', zona: 'lima' })).rejects.toThrow(
      /bulto inválido para shalom/,
    );
  });

  it('zona faltante o inválida → 400 honesto', async () => {
    const { controller } = makeController();

    await expect(controller.quote({ carrier: 'shalom', bulto: 'caja_xs' })).rejects.toThrow(
      /zona inválida/,
    );
    await expect(
      controller.quote({ carrier: 'shalom', bulto: 'caja_xs', zona: 'narnia' }),
    ).rejects.toThrow(/zona inválida/);
  });
});
