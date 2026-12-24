import { EnvStockSyncConfig } from './env-stock-sync-config';

/**
 * G-07 — la configuración del sync de stock (BSALE_OFFICE_ID) se resuelve en
 * infraestructura y llega al caso de uso por el puerto, con exactamente la
 * misma lectura y defaults que tenía antes de la remediación.
 */
describe('EnvStockSyncConfig (G-07 — BSALE_OFFICE_ID)', () => {
  const originalOfficeId = process.env.BSALE_OFFICE_ID;

  afterEach(() => {
    if (originalOfficeId === undefined) {
      delete process.env.BSALE_OFFICE_ID;
    } else {
      process.env.BSALE_OFFICE_ID = originalOfficeId;
    }
  });

  it('default 1 cuando BSALE_OFFICE_ID no está definida', () => {
    delete process.env.BSALE_OFFICE_ID;

    expect(new EnvStockSyncConfig().getOfficeId()).toBe(1);
  });

  it('lee el override numérico de BSALE_OFFICE_ID', () => {
    process.env.BSALE_OFFICE_ID = '3';

    expect(new EnvStockSyncConfig().getOfficeId()).toBe(3);
  });

  it('valor no numérico cae al default (misma lectura Number(...) || 1)', () => {
    process.env.BSALE_OFFICE_ID = 'abc';

    expect(new EnvStockSyncConfig().getOfficeId()).toBe(1);
  });

  it('el string vacío cae al default (Number vacío es 0, misma lectura que antes)', () => {
    process.env.BSALE_OFFICE_ID = '';

    expect(new EnvStockSyncConfig().getOfficeId()).toBe(1);
  });
});
