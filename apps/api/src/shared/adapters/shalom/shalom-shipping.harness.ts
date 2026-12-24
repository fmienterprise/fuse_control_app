/**
 * Harness compartido por los specs split de shalom-shipping.adapter (G-06):
 * entorno FUSE_SENDER_* sintético (aplicar/limpiar por test) y fábrica del
 * cliente HTTP mockeado — cero lógica, solo datos de test.
 */
/**
 * Remitente REAL de FUSE: ÚNICAMENTE desde FUSE_SENDER_* (runtime del
 * servidor). Valores de test sintéticos y obviamente falsos — nunca un RUC o
 * teléfono con forma real.
 */
const FUSE_SENDER_TEST_ENV = {
  FUSE_SENDER_NAME: 'EMPRESA DE PRUEBA',
  FUSE_SENDER_DOCUMENT: '00000000000',
  FUSE_SENDER_PHONE: '000000000',
  FUSE_SENDER_LAST_NAME: 'APELLIDO PATERNO PRUEBA',
  FUSE_SENDER_MIDDLE_NAME: 'APELLIDO MATERNO PRUEBA',
} as const;

export const applySenderEnv = (): void => {
  Object.assign(process.env, FUSE_SENDER_TEST_ENV);
};
export const clearSenderEnv = (): void => {
  for (const key of Object.keys(FUSE_SENDER_TEST_ENV)) delete process.env[key];
};

export const createMockHttpClient = () => ({
  get: jest.fn(),
  post: jest.fn(),
  delete: jest.fn(),
  checkSessionStatus: jest.fn(),
  getSession: jest.fn(),
  isAuthenticated: jest.fn(),
  onModuleInit: jest.fn().mockResolvedValue(undefined),
  initializeSession: jest.fn().mockResolvedValue(undefined),
  refreshSession: jest.fn().mockResolvedValue(undefined),
  ensureValidSession: jest.fn().mockResolvedValue(undefined),
  onModuleDestroy: jest.fn(),
});
