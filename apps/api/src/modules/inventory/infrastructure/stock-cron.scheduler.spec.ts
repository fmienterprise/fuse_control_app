import { Logger } from '@nestjs/common';
import { StockCronScheduler } from './stock-cron.scheduler';

/**
 * Modo de ejecución del cron de stock.
 *
 * Un default ausente no puede habilitar escrituras en Shopify: si
 * EXECUTION_MODE no está configurado, el cron debe quedarse en "shadow"
 * (solo lectura) y avisar, no escribir por omisión.
 */
describe('StockCronScheduler (modo de ejecución seguro)', () => {
  const originalMode = process.env.EXECUTION_MODE;

  let useCase: { execute: jest.Mock };
  let scheduler: StockCronScheduler;

  beforeEach(() => {
    useCase = {
      execute: jest.fn().mockResolvedValue({
        executionTimeMs: 1,
        officeId: 1,
        totalEvaluated: 0,
        liveWritesExecuted: 0,
        omittedCount: 0,
      }),
    };
    scheduler = new StockCronScheduler(useCase as any);
  });

  afterEach(() => {
    if (originalMode === undefined) delete process.env.EXECUTION_MODE;
    else process.env.EXECUTION_MODE = originalMode;
  });

  it('queda en shadow si EXECUTION_MODE no está configurado (no escribir en Shopify por omisión)', async () => {
    delete process.env.EXECUTION_MODE;

    await scheduler.handleCron();

    expect(useCase.execute).toHaveBeenCalledWith({ mode: 'shadow' });
  });

  it('queda en shadow si EXECUTION_MODE tiene un valor desconocido', async () => {
    process.env.EXECUTION_MODE = 'production-ish';

    await scheduler.handleCron();

    expect(useCase.execute).toHaveBeenCalledWith({ mode: 'shadow' });
  });

  it('respeta EXECUTION_MODE=shadow', async () => {
    process.env.EXECUTION_MODE = 'shadow';

    await scheduler.handleCron();

    expect(useCase.execute).toHaveBeenCalledWith({ mode: 'shadow' });
  });

  it('respeta EXECUTION_MODE=live', async () => {
    process.env.EXECUTION_MODE = 'live';

    await scheduler.handleCron();

    expect(useCase.execute).toHaveBeenCalledWith({ mode: 'live' });
  });

  it('la ejecución manual también parte de shadow si el modo no está configurado', async () => {
    delete process.env.EXECUTION_MODE;

    await scheduler.triggerManualSync();

    expect(useCase.execute).toHaveBeenCalledWith({ mode: 'shadow' });
  });

  it('registra la oficina que realmente se consultó, sin inventar un nombre', async () => {
    process.env.EXECUTION_MODE = 'shadow';
    const logSpy = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);

    await scheduler.handleCron();

    const mensajes = logSpy.mock.calls.map((c) => String(c[0])).join('\n');
    expect(mensajes).toContain('Oficina 1');
    expect(mensajes).not.toContain('Oficina 3');
    expect(mensajes).not.toContain('Lima Norte');
    logSpy.mockRestore();
  });
});
