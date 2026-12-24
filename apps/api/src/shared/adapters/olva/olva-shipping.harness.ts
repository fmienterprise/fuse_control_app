/**
 * Harness compartido por los specs split de olva-shipping.adapter (G-06):
 * entorno FUSE_SENDER_* sintético, payload base de emisión y mock del
 * registro oficial Olva — cero lógica, solo datos de test.
 */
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

export const applySenderEnv = (): void => {
  Object.assign(process.env, FUSE_SENDER_TEST_ENV);
};
export const clearSenderEnv = (): void => {
  for (const key of Object.keys(FUSE_SENDER_TEST_ENV)) delete process.env[key];
};

export const baseEmissionInput: CreateShipmentInput = {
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

export const baseEmissionDetails = {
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

export const createMockRegistry = (): jest.Mocked<OlvaRegistryPort> => ({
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
