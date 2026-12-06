import {
  CapsolverCompatibleSolver,
  SHALOM_PORTAL_SITE_KEY,
} from './captcha-solver';

/**
 * T15 (scope C) — Reglas de corrección del solver tras la revisión técnica:
 * (a) los tokens reCAPTCHA son de USO ÚNICO y expiran ~120 s: el cache por
 *     clave NUNCA entrega un token ya usado ni uno con más de 90 s (solo
 *     suprime duplicados concurrentes);
 * (b) tipos de tarea ReCaptchaV3TaskProxyLess vs ReCaptchaV3EnterpriseTaskProxyLess
 *     según la página cargue api.js o enterprise.js (override
 *     CAPTCHA_V3_ENTERPRISE=true|false);
 * (c) la solicitud usa pageAction:'login', la URL de login de pro.shalom.pe,
 *     la site key oficial y devuelve solution.gRecaptchaResponse (que el
 *     cliente mapea a recaptcha_token en el login).
 */
const okRes = (body: any) => ({
  ok: true,
  status: 200,
  json: async () => body,
  text: async () => JSON.stringify(body),
});

const pageRes = (html: string) => ({
  ok: true,
  status: 200,
  json: async () => ({}),
  text: async () => html,
});

describe('CapsolverCompatibleSolver — tokens de uso único (cache solo anti-duplicados)', () => {
  let fetchMock: jest.Mock;
  const savedEnterprise = process.env.CAPTCHA_V3_ENTERPRISE;

  beforeEach(() => {
    delete process.env.CAPTCHA_V3_ENTERPRISE;
    fetchMock = jest.fn();
  });

  afterEach(() => {
    if (savedEnterprise === undefined) delete process.env.CAPTCHA_V3_ENTERPRISE;
    else process.env.CAPTCHA_V3_ENTERPRISE = savedEnterprise;
  });

  const solverWith = () =>
    new CapsolverCompatibleSolver('test-key', {
      fetchImpl: fetchMock as any,
      pollIntervalMs: 1,
    });

  const createTaskCalls = () =>
    fetchMock.mock.calls.filter((c) => String(c[0]).includes('createTask'));

  it('dos solves SECUENCIALES crean dos tareas: nunca se reutiliza un token ya entregado', async () => {
    fetchMock
      .mockResolvedValueOnce(pageRes('<script src="https://www.google.com/recaptcha/api.js"></script>'))
      .mockResolvedValueOnce(okRes({ taskId: 1 }))
      .mockResolvedValueOnce(okRes({ status: 'ready', solution: { gRecaptchaResponse: 'tok-1' } }))
      .mockResolvedValueOnce(okRes({ taskId: 2 }))
      .mockResolvedValueOnce(okRes({ status: 'ready', solution: { gRecaptchaResponse: 'tok-2' } }));

    const solver = solverWith();
    const t1 = await solver.solve('login');
    const t2 = await solver.solve('login');

    expect(t1).toBe('tok-1');
    expect(t2).toBe('tok-2'); // jamás el token usado 'tok-1'
    expect(createTaskCalls()).toHaveLength(2);
  });

  it('dos solves CONCURRENTES suprimen el duplicado: una sola createTask para el mismo desafío', async () => {
    fetchMock
      .mockResolvedValueOnce(pageRes('<script src="https://www.google.com/recaptcha/api.js"></script>'))
      .mockResolvedValueOnce(okRes({ taskId: 1 }))
      .mockResolvedValueOnce(okRes({ status: 'ready', solution: { gRecaptchaResponse: 'tok-1' } }));

    const solver = solverWith();
    const [a, b] = await Promise.all([solver.solve('login'), solver.solve('login')]);

    expect(a).toBe('tok-1');
    expect(b).toBe('tok-1');
    expect(createTaskCalls()).toHaveLength(1);
  });

  it('un token cacheado con más de 90 s NUNCA se entrega: se crea una tarea nueva', async () => {
    const solver = solverWith();
    (solver as any).cache.set('global:login', {
      token: 'viejo-91s',
      createdAt: Date.now() - 91_000,
      handedOut: false,
    });

    fetchMock
      .mockResolvedValueOnce(pageRes('<script src="https://www.google.com/recaptcha/api.js"></script>'))
      .mockResolvedValueOnce(okRes({ taskId: 7 }))
      .mockResolvedValueOnce(okRes({ status: 'ready', solution: { gRecaptchaResponse: 'fresco' } }));

    const token = await solver.solve('login');
    expect(token).toBe('fresco');
    expect(createTaskCalls()).toHaveLength(1);
  });

  it('un token cacheado YA ENTREGADO nunca se vuelve a entregar', async () => {
    const solver = solverWith();
    (solver as any).cache.set('global:login', {
      token: 'usado',
      createdAt: Date.now(),
      handedOut: true,
    });

    fetchMock
      .mockResolvedValueOnce(pageRes('<script src="https://www.google.com/recaptcha/api.js"></script>'))
      .mockResolvedValueOnce(okRes({ taskId: 8 }))
      .mockResolvedValueOnce(okRes({ status: 'ready', solution: { gRecaptchaResponse: 'nuevo' } }));

    const token = await solver.solve('login');
    expect(token).toBe('nuevo');
    expect(createTaskCalls()).toHaveLength(1);
  });
});

describe('CapsolverCompatibleSolver — tipo de tarea enterprise vs clásico (api.js / enterprise.js)', () => {
  let fetchMock: jest.Mock;
  const saved = process.env.CAPTCHA_V3_ENTERPRISE;

  beforeEach(() => {
    delete process.env.CAPTCHA_V3_ENTERPRISE;
    fetchMock = jest.fn();
  });

  afterEach(() => {
    if (saved === undefined) delete process.env.CAPTCHA_V3_ENTERPRISE;
    else process.env.CAPTCHA_V3_ENTERPRISE = saved;
  });

  const solverWith = () =>
    new CapsolverCompatibleSolver('test-key', {
      fetchImpl: fetchMock as any,
      pollIntervalMs: 1,
    });

  const taskTypeOf = () => {
    const create = fetchMock.mock.calls.find((c) => String(c[0]).includes('createTask'));
    return JSON.parse(create![1].body).task.type;
  };

  it('detecta enterprise.js en la página de login → ReCaptchaV3EnterpriseTaskProxyLess', async () => {
    fetchMock
      .mockResolvedValueOnce(
        pageRes('<script src="https://www.gstatic.com/recaptcha/enterprise.js"></script>'),
      )
      .mockResolvedValueOnce(okRes({ taskId: 1 }))
      .mockResolvedValueOnce(okRes({ status: 'ready', solution: { gRecaptchaResponse: 'tok' } }));

    await solverWith().solve('login');
    expect(taskTypeOf()).toBe('ReCaptchaV3EnterpriseTaskProxyLess');
  });

  it('detecta api.js (sin enterprise) → ReCaptchaV3TaskProxyLess', async () => {
    fetchMock
      .mockResolvedValueOnce(pageRes('<script src="https://www.google.com/recaptcha/api.js"></script>'))
      .mockResolvedValueOnce(okRes({ taskId: 1 }))
      .mockResolvedValueOnce(okRes({ status: 'ready', solution: { gRecaptchaResponse: 'tok' } }));

    await solverWith().solve('login');
    expect(taskTypeOf()).toBe('ReCaptchaV3TaskProxyLess');
  });

  it('el override CAPTCHA_V3_ENTERPRISE=true|false gana sobre la detección', async () => {
    process.env.CAPTCHA_V3_ENTERPRISE = 'false';
    fetchMock
      .mockResolvedValueOnce(
        pageRes('<script src="https://www.gstatic.com/recaptcha/enterprise.js"></script>'),
      )
      .mockResolvedValueOnce(okRes({ taskId: 1 }))
      .mockResolvedValueOnce(okRes({ status: 'ready', solution: { gRecaptchaResponse: 'tok' } }));
    await solverWith().solve('login');
    expect(taskTypeOf()).toBe('ReCaptchaV3TaskProxyLess'); // enterprise.js presente pero el override manda

    fetchMock.mockClear();
    process.env.CAPTCHA_V3_ENTERPRISE = 'true';
    fetchMock
      .mockResolvedValueOnce(pageRes('<script src="https://www.google.com/recaptcha/api.js"></script>'))
      .mockResolvedValueOnce(okRes({ taskId: 2 }))
      .mockResolvedValueOnce(okRes({ status: 'ready', solution: { gRecaptchaResponse: 'tok2' } }));
    await solverWith().solve('login');
    expect(taskTypeOf()).toBe('ReCaptchaV3EnterpriseTaskProxyLess');
  });
});

describe('CapsolverCompatibleSolver — campos oficiales de la solicitud (revisión externa c)', () => {
  let fetchMock: jest.Mock;
  const saved = process.env.CAPTCHA_V3_ENTERPRISE;

  beforeEach(() => {
    delete process.env.CAPTCHA_V3_ENTERPRISE;
    fetchMock = jest.fn();
  });

  afterEach(() => {
    if (saved === undefined) delete process.env.CAPTCHA_V3_ENTERPRISE;
    else process.env.CAPTCHA_V3_ENTERPRISE = saved;
  });

  it('usa pageAction login, la URL de login de pro.shalom.pe, la site key oficial y devuelve gRecaptchaResponse', async () => {
    fetchMock
      .mockResolvedValueOnce(pageRes('<script src="https://www.google.com/recaptcha/api.js"></script>'))
      .mockResolvedValueOnce(okRes({ taskId: 42 }))
      .mockResolvedValueOnce(
        okRes({ status: 'ready', solution: { gRecaptchaResponse: 'token-oficial' } }),
      );

    const solver = new CapsolverCompatibleSolver('test-key', {
      fetchImpl: fetchMock as any,
      pollIntervalMs: 1,
    });
    const token = await solver.solve('login');

    // solution.gRecaptchaResponse es lo que el cliente mapea a recaptcha_token
    expect(token).toBe('token-oficial');

    const create = fetchMock.mock.calls.find((c) => String(c[0]).includes('createTask'));
    const body = JSON.parse(create![1].body);
    expect(body.task.pageAction).toBe('login');
    expect(body.task.websiteURL).toContain('pro.shalom.pe/login');
    expect(body.task.websiteKey).toBe(SHALOM_PORTAL_SITE_KEY);
    expect(body.task.websiteKey).toBe('6LeGp5EtAAAAADF5427odqjDKEoxPudnerojGTt2');
    expect(body.clientKey).toBe('test-key');

    // La página consultada para detectar el tipo es la misma del task
    expect(String(fetchMock.mock.calls[0][0])).toContain('pro.shalom.pe/login');
  });
});
