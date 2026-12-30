import 'reflect-metadata';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { AuthUser, UserRole } from '@fuse/shared-types';

import { createValidationPipe } from '../../main';
import { AuthController } from '../../modules/auth/infrastructure/controllers/auth.controller';
import { LoginUseCase } from '../../modules/auth/application/use-cases/login.use-case';
import { VerifyStepUpUseCase } from '../../modules/auth/application/use-cases/verify-step-up.use-case';
import { JwtAuthGuard } from '../../modules/auth/infrastructure/guards/jwt-auth.guard';
import { RolesGuard } from '../../modules/auth/infrastructure/guards/roles.guard';
import { JWT_TOKEN_PORT } from '../../modules/auth/domain/ports/jwt-token.port';
import { USER_REPOSITORY_PORT } from '../../modules/auth/domain/ports/user-repository.port';
import { UserEntity } from '../../modules/auth/domain/entities/user.entity';

import { SalesController } from '../../modules/sales/infrastructure/sales.controller';
import { GetSalesOrdersUseCase } from '../../modules/sales/application/use-cases/sales-queries/get-orders.query';
import { GetSalesReviewQueueUseCase } from '../../modules/sales/application/use-cases/sales-queries/get-review-queue.query';
import { GetSalesReviewQueueCountUseCase } from '../../modules/sales/application/use-cases/sales-queries/get-review-queue-count.query';
import { GetSalesOrderDetailUseCase } from '../../modules/sales/application/use-cases/sales-queries/get-order-detail.query';
import { BsaleDocumentReadsUseCase } from '../../modules/sales/application/use-cases/sales-queries/bsale-document-queries.use-case';
import { ResolveSalesReviewUseCase } from '../../modules/sales/application/use-cases/sales-queries/resolve-review.use-case';
import { ReissueSalesOrderUseCase } from '../../modules/sales/application/use-cases/sales-queries/reissue-after-void.use-case';
import { ConvertSalesOrderToShippingUseCase } from '../../modules/sales/application/use-cases/sales-queries/convert-to-shipping.use-case';
import { ConvertSalesOrderToPickupUseCase } from '../../modules/sales/application/use-cases/sales-queries/convert-to-pickup.use-case';
import { UpdateSalesCustomerAndEmitUseCase } from '../../modules/sales/application/use-cases/sales-queries/update-customer-and-emit.use-case';
import { ChangeSalesCustomerDocumentUseCase } from '../../modules/sales/application/use-cases/sales-queries/change-customer-document.use-case';
import { UpdateSalesCustomerUseCase } from '../../modules/sales/application/use-cases/sales-queries/update-customer.use-case';
import { ReconcileAmbiguousOrderUseCase } from '../../modules/sales/application/use-cases/reconcile-ambiguous-order.use-case';
import { EmitPendingOrdersUseCase } from '../../modules/sales/application/use-cases/emit-pending-orders.use-case';
import { SalesPollingScheduler } from '../../modules/sales/infrastructure/sales-polling.scheduler';
import { SalesBsalePollingScheduler } from '../../modules/sales/infrastructure/bsale-polling.scheduler';

import { InventoryController } from '../../modules/inventory/infrastructure/inventory.controller';
import { StockCronScheduler } from '../../modules/inventory/infrastructure/stock-cron.scheduler';
import { GetInventorySnapshotsUseCase } from '../../modules/inventory/application/get-inventory-snapshots.use-case';
import { GetInventoryPricesUseCase } from '../../modules/inventory/application/get-inventory-prices.use-case';
import { GetStockHistoryUseCase } from '../../modules/inventory/application/get-stock-history.use-case';
import { CreateStockAdjustmentUseCase } from '../../modules/inventory/application/create-stock-adjustment.use-case';
import { PublishStockVariantUseCase } from '../../modules/inventory/application/publish-stock-variant.use-case';

import { PromotionsController } from '../../modules/promotions/infrastructure/promotions.controller';
import { ListCampaignsUseCase } from '../../modules/promotions/application/list-campaigns.use-case';
import { UploadCampaignUseCase } from '../../modules/promotions/application/upload-campaign.use-case';
import { RollbackCampaignUseCase } from '../../modules/promotions/application/rollback-campaign.use-case';
import { ActivateCampaignUseCase } from '../../modules/promotions/application/activate-campaign.use-case';

/**
 * R2.1 — EL ValidationPipe GLOBAL ERA UN NO-OP: `main.ts` registraba
 * `ValidationPipe({ whitelist, transform, forbidNonWhitelisted })`, pero los DTO
 * de estas rutas eran interfaces de TypeScript (se borran en runtime), así que
 * el metatype que el pipe recibía era `Object` y Nest saltaba la validación:
 * cualquier campo desconocido, tipo incorrecto u obligatorio ausente llegaba
 * intacto al caso de uso (mass assignment sin whitelist real).
 *
 * Este spec ejercita las 4 rutas con `@Body()` del request path contra los
 * controladores REALES y el pipe con la MISMA configuración que `main.ts`
 * (`createValidationPipe()`), y fija dos invariantes:
 *   1. campos desconocidos / tipos incorrectos / obligatorios ausentes → 400
 *      y el caso de uso NO se invoca;
 *   2. los bodies que el panel (apps/web) envía de verdad a estos endpoints
 *      siguen pasando y sus campos legítimos NO se recortan.
 */

/** Doble genérico para los casos de uso que esta ruta no ejercita. */
const okUseCase = () => ({ execute: jest.fn().mockResolvedValue({ ok: true }) });

const OWNER: AuthUser = {
  id: 'u-owner-1',
  email: 'owner@fuse.pe',
  fullName: 'Owner FUSE',
  role: UserRole.OWNER,
};

/** Token falso: el payload es el usuario codificado en base64url. */
const tokenFor = (user: AuthUser) => Buffer.from(JSON.stringify(user)).toString('base64url');

const fakeJwtPort = {
  generateToken: jest.fn(async () => ''),
  verifyToken: jest.fn(async (token: string) =>
    JSON.parse(Buffer.from(token, 'base64url').toString('utf8')) as AuthUser,
  ),
};

const fakeUserRepo = {
  findById: jest.fn(
    async (id: string) =>
      new UserEntity(id, OWNER.email, OWNER.fullName, 'hash', UserRole.OWNER, null, 0, null, true, new Date()),
  ),
  findByEmail: jest.fn(async () => null),
  incrementFailedAttempts: jest.fn(async () => 0),
  resetFailedAttempts: jest.fn(async () => {}),
  lockUser: jest.fn(async () => {}),
};

/** Body que apps/web envía de verdad a POST /api/auth/login (sign-in/page.tsx). */
const FRONT_LOGIN_BODY = { email: 'owner@fuse.pe', password: 'Secret123!' };

/**
 * Body que apps/web envía de verdad a POST /api/sales/orders/:id/update-customer
 * (`validateCustomerEditForm().normalized`, sales/view/page.tsx:4920): siempre
 * incluye `customerDocumentType` (aunque vacío), que el caso de usa vía
 * `(body as any)?.customerDocumentType` (update-customer.use-case.ts:91).
 */
const FRONT_UPDATE_CUSTOMER_BODY = {
  customerName: 'Ana Torres',
  customerDocumentType: 'DNI',
  customerDniRuc: '44556677',
  customerPhone: '987654321',
  customerAddress: 'Av. Siempreviva 742',
  customerDistrict: 'Lima',
  customerProvince: 'Lima',
  salesChannel: 'REDES',
  sellerName: 'Vendedor Redes',
};

/** Body que apps/web envía de verdad a POST /api/inventory/adjustments (ManagePanel.tsx:313). */
const FRONT_ADJUSTMENT_BODY = {
  sku: 'BCK-BURG-S',
  variantId: '',
  sizeLabel: 'S',
  newQuantity: 2,
  reason: 'Conteo físico',
};

/** Body del contrato de POST /api/promotions/campaigns/upload (sin caller en el panel V1). */
const CAMPAIGN_BODY = {
  name: 'CYBER 1',
  startAt: '2026-11-26T00:00:00.000Z',
  endAt: '2026-11-27T00:00:00.000Z',
  rows: [{ sku: '787879156301', salePrice: 119, originalPrice: 159 }],
};

describe('ValidationPipe real sobre las 4 rutas con @Body() (R2.1)', () => {
  let app: INestApplication;
  let base: string;

  const loginExecute = jest.fn();
  const verifyStepUpExecute = jest.fn();
  const updateCustomerExecute = jest.fn();
  const adjustmentExecute = jest.fn();
  const uploadExecute = jest.fn();

  const SALES_TOKENS = [
    GetSalesOrdersUseCase,
    GetSalesReviewQueueUseCase,
    GetSalesReviewQueueCountUseCase,
    GetSalesOrderDetailUseCase,
    BsaleDocumentReadsUseCase,
    ResolveSalesReviewUseCase,
    ReissueSalesOrderUseCase,
    ConvertSalesOrderToShippingUseCase,
    ConvertSalesOrderToPickupUseCase,
    UpdateSalesCustomerAndEmitUseCase,
    ChangeSalesCustomerDocumentUseCase,
    ReconcileAmbiguousOrderUseCase,
    SalesPollingScheduler,
    SalesBsalePollingScheduler,
    EmitPendingOrdersUseCase,
  ];

  const INVENTORY_TOKENS = [
    StockCronScheduler,
    GetInventorySnapshotsUseCase,
    GetInventoryPricesUseCase,
    GetStockHistoryUseCase,
    PublishStockVariantUseCase,
  ];

  const PROMOTIONS_TOKENS = [
    ListCampaignsUseCase,
    RollbackCampaignUseCase,
    ActivateCampaignUseCase,
  ];

  const post = (path: string, body: unknown) =>
    fetch(`${base}${path}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${tokenFor(OWNER)}`,
      },
      body: JSON.stringify(body),
    });

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [AuthController, SalesController, InventoryController, PromotionsController],
      providers: [
        { provide: LoginUseCase, useValue: { execute: loginExecute } },
        { provide: VerifyStepUpUseCase, useValue: { execute: verifyStepUpExecute } },
        { provide: UpdateSalesCustomerUseCase, useValue: { execute: updateCustomerExecute } },
        { provide: CreateStockAdjustmentUseCase, useValue: { execute: adjustmentExecute } },
        { provide: UploadCampaignUseCase, useValue: { execute: uploadExecute } },
        ...SALES_TOKENS.map((token) => ({ provide: token, useValue: okUseCase() })),
        ...INVENTORY_TOKENS.map((token) => ({ provide: token, useValue: okUseCase() })),
        ...PROMOTIONS_TOKENS.map((token) => ({ provide: token, useValue: okUseCase() })),
        JwtAuthGuard,
        RolesGuard,
        { provide: JWT_TOKEN_PORT, useValue: fakeJwtPort },
        { provide: USER_REPOSITORY_PORT, useValue: fakeUserRepo },
      ],
    }).compile();

    app = moduleRef.createNestApplication();
    app.setGlobalPrefix('api');
    // Mismo pipe que bootstrap(): createValidationPipe() de main.ts
    // (whitelist + transform + forbidNonWhitelisted).
    app.useGlobalPipes(createValidationPipe());
    await app.listen(0, '127.0.0.1');
    base = await app.getUrl();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    loginExecute.mockReset().mockResolvedValue({ user: OWNER, token: 'jwt.token' });
    verifyStepUpExecute.mockReset().mockResolvedValue({ verified: true });
    updateCustomerExecute.mockReset().mockResolvedValue({ ok: true });
    adjustmentExecute.mockReset().mockResolvedValue({ ok: true });
    uploadExecute.mockReset().mockResolvedValue({ ok: true });
  });

  describe('POST /api/auth/login', () => {
    it('rechaza un campo desconocido con 400 y NO invoca el caso de uso', async () => {
      const res = await post('/api/auth/login', { ...FRONT_LOGIN_BODY, rememberMe: true });
      expect(res.status).toBe(400);
      expect(loginExecute).not.toHaveBeenCalled();
    });

    it('rechaza un tipo incorrecto (email numérico) con 400 y NO invoca el caso de uso', async () => {
      const res = await post('/api/auth/login', { email: 123, password: 'x' });
      expect(res.status).toBe(400);
      expect(loginExecute).not.toHaveBeenCalled();
    });

    it('rechaza la ausencia del campo obligatorio `password` con 400 y NO invoca el caso de uso', async () => {
      const res = await post('/api/auth/login', { email: 'owner@fuse.pe' });
      expect(res.status).toBe(400);
      expect(loginExecute).not.toHaveBeenCalled();
    });

    it('control: el body real del panel sigue autenticando (200) y llega completo al caso de uso', async () => {
      const res = await post('/api/auth/login', FRONT_LOGIN_BODY);
      expect(res.status).toBe(200);
      expect(loginExecute).toHaveBeenCalledTimes(1);
      expect(loginExecute.mock.calls[0][0]).toEqual(FRONT_LOGIN_BODY);
    });
  });

  describe('POST /api/sales/orders/:id/update-customer', () => {
    it('rechaza un campo fuera del DTO (mass assignment) con 400 y NO invoca el caso de uso', async () => {
      const res = await post('/api/sales/orders/o-1/update-customer', {
        ...FRONT_UPDATE_CUSTOMER_BODY,
        role: 'Sa',
      });
      expect(res.status).toBe(400);
      expect(updateCustomerExecute).not.toHaveBeenCalled();
    });

    it('rechaza un tipo incorrecto con 400 y NO invoca el caso de uso', async () => {
      const res = await post('/api/sales/orders/o-1/update-customer', {
        ...FRONT_UPDATE_CUSTOMER_BODY,
        customerPhone: 987654321,
      });
      expect(res.status).toBe(400);
      expect(updateCustomerExecute).not.toHaveBeenCalled();
    });

    it('control: el body real del panel pasa y la whitelist conserva customerDocumentType', async () => {
      const res = await post('/api/sales/orders/o-1/update-customer', FRONT_UPDATE_CUSTOMER_BODY);
      expect(res.status).toBe(200);
      expect(updateCustomerExecute).toHaveBeenCalledTimes(1);
      const received = updateCustomerExecute.mock.calls[0][0].body;
      expect(received.customerDocumentType).toBe('DNI');
      expect(received.customerName).toBe('Ana Torres');
    });
  });

  describe('POST /api/inventory/adjustments', () => {
    it('rechaza un campo fuera del DTO con 400 y NO invoca el caso de uso', async () => {
      const res = await post('/api/inventory/adjustments', {
        ...FRONT_ADJUSTMENT_BODY,
        force: true,
      });
      expect(res.status).toBe(400);
      expect(adjustmentExecute).not.toHaveBeenCalled();
    });

    it('rechaza un tipo incorrecto (newQuantity texto) con 400 y NO invoca el caso de uso', async () => {
      const res = await post('/api/inventory/adjustments', {
        ...FRONT_ADJUSTMENT_BODY,
        newQuantity: 'abc',
      });
      expect(res.status).toBe(400);
      expect(adjustmentExecute).not.toHaveBeenCalled();
    });

    it('control: el body real del panel sigue aceptándose (200)', async () => {
      const res = await post('/api/inventory/adjustments', FRONT_ADJUSTMENT_BODY);
      expect(res.status).toBe(200);
      expect(adjustmentExecute).toHaveBeenCalledTimes(1);
      expect(adjustmentExecute.mock.calls[0][0]).toEqual(FRONT_ADJUSTMENT_BODY);
    });
  });

  describe('POST /api/promotions/campaigns/upload', () => {
    it('rechaza un campo fuera del DTO con 400 y NO invoca el caso de uso', async () => {
      const res = await post('/api/promotions/campaigns/upload', {
        ...CAMPAIGN_BODY,
        activateNow: true,
      });
      expect(res.status).toBe(400);
      expect(uploadExecute).not.toHaveBeenCalled();
    });

    it('rechaza un tipo incorrecto anidado en rows con 400 y NO invoca el caso de uso', async () => {
      const res = await post('/api/promotions/campaigns/upload', {
        ...CAMPAIGN_BODY,
        rows: [{ sku: '787879156301', salePrice: 'gratis', originalPrice: 159 }],
      });
      expect(res.status).toBe(400);
      expect(uploadExecute).not.toHaveBeenCalled();
    });

    it('rechaza la ausencia del campo obligatorio `name` con 400 y NO invoca el caso de uso', async () => {
      const { name: _name, ...withoutName } = CAMPAIGN_BODY;
      const res = await post('/api/promotions/campaigns/upload', withoutName);
      expect(res.status).toBe(400);
      expect(uploadExecute).not.toHaveBeenCalled();
    });

    it('control: el body del contrato sigue aceptándose (201)', async () => {
      const res = await post('/api/promotions/campaigns/upload', CAMPAIGN_BODY);
      expect(res.status).toBe(201);
      expect(uploadExecute).toHaveBeenCalledTimes(1);
      expect(uploadExecute.mock.calls[0][0].rows).toEqual(CAMPAIGN_BODY.rows);
    });
  });
});
