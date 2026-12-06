import Decimal from 'decimal.js';
import { OrderState } from '@fuse/shared-types';
import {
  EmitPendingOrdersUseCase,
  IEmissionJournalRepository,
  EmissionOrder,
} from '../../../modules/sales/application/use-cases/emit-pending-orders.use-case';
import { AuditLogWriter } from '../../infrastructure/audit-log.writer';
import { BsaleErpAdapter, BsaleHttpClient } from './bsale-erp.adapter';
import { BsaleEmissionProfile, BsaleEmissionProfileResolver } from './bsale-emission-profile';

/**
 * GOLDEN PARITY — Paridad campo por campo con el payload de los scripts de
 * referencia (mcp-bsale-fuse/src/bsale_fuse/shopify_sale.py, método
 * SaleService.prepare → POST /documents.json).
 *
 * El fixture esperado se deriva de la LÓGICA PROPIA del script:
 *  - line_amounts(): net = round(price/1.18, 12), percent = round(discount/gross*100, 12),
 *    invariantes al centavo (ROUNDING_UNREPRESENTABLE si no cuadra).
 *  - emissionDate = UTC midnight de la fecha de paid_at en Lima (UTC-5).
 *  - payments[0].recordDate = paid_at en unix.
 *  - taxId como string "[1]", dispatch 0, salesId "SHOPIFY-<order_id>".
 * Los IDS (doc type/office/seller/price list/payment type) provienen del
 * resolvedor de perfil (instancia descubierta/configurada), NO de constantes.
 */

// ── Lógica del script replicada en el fixture (shopify_sale.py: line_amounts) ──
Decimal.set({ precision: 50, rounding: Decimal.ROUND_HALF_UP });

function scriptLineAmounts(
  original: string,
  quantity: number,
  allocatedDiscount: string,
): { netUnitValue: number; discount: number } {
  const cent = (v: Decimal) => v.toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
  const price = new Decimal(original);
  const discount = new Decimal(allocatedDiscount);
  const gross = price.mul(quantity);
  const precision = new Decimal('0.000000000001');
  const net = price.div(new Decimal('1.18')).toDecimalPlaces(12, Decimal.ROUND_HALF_UP);
  const percent = gross.gt(0)
    ? discount.div(gross).mul(100).toDecimalPlaces(12, Decimal.ROUND_HALF_UP)
    : new Decimal(0);
  const netUnitValue = net.toNumber();
  const discountPercent = percent.toNumber();
  const wireNet = new Decimal(netUnitValue);
  const wirePercent = new Decimal(discountPercent);
  const wireGross = wireNet.mul(quantity).mul(new Decimal('1.18'));
  const total = cent(
    wireNet.mul(quantity).mul(new Decimal(1).minus(wirePercent.div(100))).mul(new Decimal('1.18')),
  );
  const representable =
    cent(wireGross).equals(cent(gross)) &&
    cent(wireGross.mul(wirePercent).div(100)).equals(cent(discount)) &&
    total.equals(cent(gross.minus(discount)));
  if (!representable) throw new Error('FIXTURE_NOT_REPRESENTABLE');
  return { netUnitValue, discount: discountPercent };
}

/** paid_at → emissionDate BSale: fecha en Lima (UTC-5) a medianoche UTC. */
function scriptEmissionTimestamp(paidAt: Date): number {
  const lima = new Date(paidAt.getTime() - 5 * 3600 * 1000);
  return Math.floor(
    Date.UTC(lima.getUTCFullYear(), lima.getUTCMonth(), lima.getUTCDate()) / 1000,
  );
}

// ── Fixture de instancia (ids del mundo en que los scripts YA emitieron) ──
const INSTANCE_PROFILE: BsaleEmissionProfile = {
  docTypeRecojo: 49, // VENTA WEB RT LN
  docTypeEnvio: 50, // VENTA WEB ENVIO
  officeId: 3, // LIMA NORTE
  sellerId: 8, // VENDEDOR WEB WEB
  priceListId: 4,
  paymentTypeId: 14, // WEB POS
  taxId: '[1]',
};

const profileResolver: BsaleEmissionProfileResolver = {
  resolve: async () => INSTANCE_PROFILE,
};

const PAID_AT = new Date('2026-11-10T16:45:00.000Z');

function fixtureOrder(): EmissionOrder {
  return {
    id: 'parity-order-1',
    shopifyOrderId: '19007617106020',
    orderNumber: '#1735',
    salesId: 'SHOPIFY-19007617106020',
    state: OrderState.VALIDATED,
    documentTypeId: 50, // clasificación FUSE: ENVIO
    shippingServiceVariantId: 454,
    bsaleDocumentId: null,
    customerDniRuc: '60749888',
    customerName: 'María Fernanda Ríos',
    grossTotalPen: '332.20', // 260.30 + 59.90 + 12.00 de flete
    paidAt: PAID_AT,
    lines: [
      {
        id: 'line-1',
        shopifyVariantId: '49085196468324',
        bsaleVariantId: 0, // el webhook persiste 0; se resuelve por SKU en la capa de mapeo
        quantity: 2,
        shopifyUnitPricePen: '135.15',
        allocatedDiscountPen: '10.00',
      },
      {
        id: 'line-2',
        shopifyVariantId: '47890498420836',
        bsaleVariantId: 0,
        quantity: 1,
        shopifyUnitPricePen: '59.90',
        allocatedDiscountPen: '0.00',
      },
    ],
  };
}

describe('GOLDEN PARITY — payload de emisión idéntico al script shopify_sale.py', () => {
  let posted: any;
  let http: jest.Mocked<BsaleHttpClient>;
  let useCase: EmitPendingOrdersUseCase;

  beforeEach(() => {
    posted = undefined;
    http = {
      get: jest.fn(async (path: string) => {
        if (path.startsWith('/clients.json')) {
          return { items: [{ id: 9012, code: '60749888', state: 0, commerciallyBlocked: 0 }] };
        }
        throw new Error(`UNEXPECTED_GET ${path}`);
      }),
      post: jest.fn(async (path: string, body: any) => {
        if (path === '/documents.json') {
          posted = body;
          return { id: 70001, number: 330 };
        }
        throw new Error(`UNEXPECTED_POST ${path}`);
      }),
    } as any;

    const repo: jest.Mocked<IEmissionJournalRepository> = {
      findPendingEmission: jest.fn(async () => [fixtureOrder()]),
      findReviewRequired: jest.fn(async () => []),
      resolveBsaleVariantIds: jest.fn(async () => ({
        '49085196468324': 1519,
        '47890498420836': 1140,
      })),
      persistComputedLines: jest.fn(async () => undefined),
      saveState: jest.fn(async () => undefined),
      listObservations: jest.fn(async () => []),
    } as any;
    const audit = { write: jest.fn(async () => ({ id: 'audit-1' })) } as any;

    const adapter = new BsaleErpAdapter(http, profileResolver);
    useCase = new EmitPendingOrdersUseCase(adapter, repo, audit, profileResolver);
  });

  it('POST /documents.json es campo por campo idéntico a la estructura del script', async () => {
    const result = await useCase.execute({ actorRole: 'Ow' });

    expect(result.emitted).toBe(1);
    expect(posted).toBeDefined();

    // 1) Conjunto EXACTO de campos del payload del script (+ declareSii del
    //    script sandbox, probado en el DEMO; shopify_sale.py lo omite).
    expect(Object.keys(posted).sort()).toEqual(
      [
        'clientId',
        'declareSii',
        'details',
        'dispatch',
        'documentTypeId',
        'emissionDate',
        'officeId',
        'payments',
        'priceListId',
        'salesId',
        'sellerId',
      ].sort(),
    );

    // 2) Ids de la instancia (descubiertos/configurados, no hardcodeados).
    expect(posted.documentTypeId).toBe(50); // modality 50 → docTypeEnvio de la instancia
    expect(posted.officeId).toBe(3);
    expect(posted.sellerId).toBe(8);
    expect(posted.priceListId).toBe(4);
    expect(posted.dispatch).toBe(0);
    expect(posted.salesId).toBe('SHOPIFY-19007617106020');
    expect(posted.clientId).toBe(9012);
    expect(posted.declareSii).toBe(0);

    // 3) Fechas exactas del script (no "ahora").
    expect(posted.emissionDate).toBe(scriptEmissionTimestamp(PAID_AT)); // 1794268800
    expect(posted.emissionDate).toBe(1794268800);
    expect(posted.payments[0].recordDate).toBe(Math.floor(PAID_AT.getTime() / 1000)); // 1794329100
    expect(posted.payments[0].recordDate).toBe(1794329100);

    // 4) Líneas: neto/descuento calculados con la matemática DEL SCRIPT.
    expect(posted.details).toEqual([
      {
        variantId: 1519,
        quantity: 2,
        netUnitValue: scriptLineAmounts('135.15', 2, '10.00').netUnitValue, // 114.533898305085
        discount: scriptLineAmounts('135.15', 2, '10.00').discount, // 3.699593044765
        taxId: '[1]',
      },
      {
        variantId: 1140,
        quantity: 1,
        netUnitValue: scriptLineAmounts('59.90', 1, '0.00').netUnitValue, // 50.762711864407
        discount: 0,
        taxId: '[1]',
      },
      {
        // Flete: 1× envío, sin descuento (shopify_sale.py flow() → services[title])
        variantId: 454,
        quantity: 1,
        netUnitValue: scriptLineAmounts('12.00', 1, '0.00').netUnitValue, // 10.169491525424
        discount: 0,
        taxId: '[1]',
      },
    ]);

    // 5) Pagos: un solo pago, tipo de la instancia, importe total Shopify.
    expect(posted.payments).toEqual([
      {
        paymentTypeId: 14,
        amount: 332.2,
        recordDate: Math.floor(PAID_AT.getTime() / 1000),
      },
    ]);

    // 6) Invariante de total del script: suma de líneas == total cobrado.
    const lineTotals = posted.details.map((d: any) =>
      new Decimal(d.netUnitValue)
        .mul(d.quantity)
        .mul(new Decimal(1).minus(new Decimal(d.discount).div(100)))
        .mul(new Decimal('1.18'))
        .toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
        .toNumber(),
    );
    const sum = lineTotals.reduce((a: number, b: number) => a + b, 0);
    expect(Math.round(sum * 100)).toBe(33220);
  });
});
