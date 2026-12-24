import { EnvSalesEmitConfig } from '../../../../shared/ports/sales-emit-config.port';

/**
 * G-07 — EMISSION_AUTO_RETRY se resuelve fuera de la aplicación: el caso de
 * uso recibe el puerto y este espécimen fija la lectura exacta del entorno
 * (mismo comparador y default de apagado que antes de la remediación).
 */
describe('EnvSalesEmitConfig (G-07 — EMISSION_AUTO_RETRY)', () => {
  const originalAutoRetry = process.env.EMISSION_AUTO_RETRY;

  afterEach(() => {
    if (originalAutoRetry === undefined) {
      delete process.env.EMISSION_AUTO_RETRY;
    } else {
      process.env.EMISSION_AUTO_RETRY = originalAutoRetry;
    }
  });

  it('default apagado: sin EMISSION_AUTO_RETRY el auto-retry queda desactivado', () => {
    delete process.env.EMISSION_AUTO_RETRY;

    expect(new EnvSalesEmitConfig().isAutoRetryEnabled()).toBe(false);
  });

  it('override: EMISSION_AUTO_RETRY=on habilita el auto-retry', () => {
    process.env.EMISSION_AUTO_RETRY = 'on';

    expect(new EnvSalesEmitConfig().isAutoRetryEnabled()).toBe(true);
  });

  it('cualquier valor distinto de "on" sigue apagado (comparación exacta)', () => {
    process.env.EMISSION_AUTO_RETRY = 'off';
    expect(new EnvSalesEmitConfig().isAutoRetryEnabled()).toBe(false);

    process.env.EMISSION_AUTO_RETRY = 'ON';
    expect(new EnvSalesEmitConfig().isAutoRetryEnabled()).toBe(false);
  });
});
