import { ListShipmentsUseCase } from './list-shipments.use-case';

/**
 * T45 (S1) — BURRADA #1 (remate, sobre 6dd72a2): `fetchQuoteBultoTiers`
 * (`ports/shipping-data.port.ts`) ganó el parámetro opcional `orderNumber`
 * en el adaptador Prisma (lecturas de `orders_journal`/`orders` acotadas al
 * UN pedido), pero NINGÚN llamador de producción lo pasaba: el caso de uso
 * lo invocaba sin argumentos, así que la rama acotada era código muerto.
 *
 * Este spec prueba por la interfaz pública (`execute`) que el `orderNumber`
 * que llega al caso de uso (GET /shipping/shipments?orderNumber=… y la
 * cadena del historial) se hilvana hasta el puerto de datos, y que SIN él el
 * alcance sigue siendo la lista completa previa.
 */

const shipmentItem = (overrides: Record<string, unknown> = {}) => ({
  id: 'uuid-1727',
  carrier: 'olva',
  orderNumber: '#1727',
  originAgencyId: 175,
  destinationAgencyId: 8,
  packageType: 'Lima y Callao (Olva)',
  ...overrides,
});

const buildUseCase = () => {
  const mapper = {
    listShipments: jest
      .fn()
      .mockResolvedValue({ total: 1, items: [shipmentItem()] }),
  };
  const packageFit = {
    snapshot: jest
      .fn()
      .mockResolvedValue({ products: [], restrictions: null }),
    defaultPackage: jest.fn().mockReturnValue({ id: 'default' }),
    tierLabel: jest.fn().mockReturnValue(null),
  };
  const data = {
    fetchQuoteBultoTiers: jest.fn().mockResolvedValue([]),
  };
  const settings = {
    shalomOriginAgencyId: jest.fn().mockReturnValue(175),
    shalomProductId: jest.fn().mockReturnValue(1),
  };
  const uc = new ListShipmentsUseCase(
    mapper as any,
    packageFit as any,
    data as any,
    settings as any,
  );
  return { uc, mapper, packageFit, data };
};

describe('T45 — list-shipments.use-case hilvana orderNumber al puerto de datos', () => {
  it('(3) execute(#1727) → fetchQuoteBultoTiers recibe el orderNumber (la rama acotada del adaptador se ejecuta)', async () => {
    const { uc, mapper, data } = buildUseCase();

    await uc.execute('#1727');

    expect(mapper.listShipments).toHaveBeenCalledWith('#1727');
    // Defecto: el caso de uso llamaba fetchQuoteBultoTiers SIN argumentos.
    expect(data.fetchQuoteBultoTiers).toHaveBeenCalledWith('#1727');
  });

  it('(3-PRESERVE) execute() sin orderNumber → fetchQuoteBultoTiers sin alcance (lista completa previa)', async () => {
    const { uc, data } = buildUseCase();

    await uc.execute();

    const arg = data.fetchQuoteBultoTiers.mock.calls[0]?.[0];
    expect(arg == null).toBe(true);
  });
});
