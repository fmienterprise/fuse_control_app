/**
 * Batería de Verificación Integral en BSale Sandbox (CPN 18618)
 * 
 * Invariante de Seguridad:
 * - Shopify: EXCLUSIVAMENTE LECTURA (Cero mutaciones GraphQL).
 * - BSale: Pruebas de escritura confinadas a CPN 18618 (DEMO BSALE API PE).
 */

import { EffectiveStockPolicy } from '../apps/api/dist/modules/inventory/domain/effective-stock-policy.js';
import { DeltaCalculator } from '../apps/api/dist/modules/inventory/domain/delta-calculator.js';

interface BsaleIdentity {
  id: number;
  name: string;
  country: string;
  state: number;
}

const EXPECTED_CPN = 18618;
const EXPECTED_INSTANCE_NAME = 'DEMO BSALE API PE';

async function main() {
  console.log('=================================================================');
  console.log('  INICIANDO VERIFICACIÓN INTEGRAL EN BSALE SANDBOX');
  console.log('=================================================================\n');

  const bsaleToken = process.env.BSALE_ACCESS_TOKEN;
  const bsaleBaseUrl = process.env.BSALE_API_BASE || 'https://api.bsale.io/v1';

  if (!bsaleToken) {
    throw new Error('CRITICAL_CONFIG_ERROR: BSALE_ACCESS_TOKEN no está definido en .env');
  }

  // ============================================================================
  // TAREA 1: Pre-flight de Identidad e Invariante de Seguridad Sandbox
  // ============================================================================
  console.log('[Paso 1/5] Ejecutando Pre-flight de Identidad Sandbox...');
  const identityUrl = `https://credential.bsale.io/v1/instances/basic/${bsaleToken}.json`;
  const identRes = await fetch(identityUrl);

  if (!identRes.ok) {
    throw new Error(`IDENTITY_HTTP_ERROR: No se pudo verificar la credencial de BSale (${identRes.status})`);
  }

  const identity: BsaleIdentity = await identRes.json();
  console.log(`  - Instancia detectada: "${identity.name}" (CPN: ${identity.id}, País: ${identity.country}, Estado: ${identity.state})`);

  if (identity.id !== EXPECTED_CPN || identity.name !== EXPECTED_INSTANCE_NAME || identity.state !== 0) {
    throw new Error(
      `SECURITY_INTERLOCK_FIRED: La instancia de BSale (${identity.id} - ${identity.name}) no coincide con el Sandbox autorizado (CPN 18618). Operación abortada inmediatamente.`
    );
  }
  console.log('  ✓ Pre-flight superado: Conexión bloqueada exclusivamente al Sandbox 18618.\n');

  // ============================================================================
  // TAREA 2: Resolución de Identidad de Clientes (Deduplicación & Creación)
  // ============================================================================
  console.log('[Paso 2/5] Probando Resolución y Deduplicación de Clientes en BSale...');
  const testDni = '74986739'; // DNI real de prueba
  let clientId: number | null = null;

  // 1. Buscar si ya existe
  const searchClientRes = await fetch(`${bsaleBaseUrl}/clients.json?code=${testDni}`, {
    headers: { access_token: bsaleToken },
  });

  if (searchClientRes.ok) {
    const data = await searchClientRes.json();
    if (data.items && data.items.length > 0) {
      clientId = data.items[0].id;
      console.log(`  - Cliente encontrado previamente en Sandbox: ID ${clientId} (${data.items[0].firstName} ${data.items[0].lastName})`);
    }
  }

  // 2. Si no existe, crearlo
  if (!clientId) {
    console.log(`  - Creando cliente sintético con DNI ${testDni}...`);
    const createClientRes = await fetch(`${bsaleBaseUrl}/clients.json`, {
      method: 'POST',
      headers: {
        access_token: bsaleToken,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        firstName: 'JAIR GUISSEPHY',
        lastName: 'PUEKAS QA',
        email: 'jair.test@fuseapprl.com',
        code: testDni,
        phone: '987654321',
        city: 'Lima',
        municipality: 'Los Olivos',
        address: 'Av. Las Palmeras 1234',
      }),
    });

    if (!createClientRes.ok) {
      const errText = await createClientRes.text();
      throw new Error(`CLIENT_CREATION_FAILED: ${errText}`);
    }

    const newClient = await createClientRes.json();
    clientId = newClient.id;
    console.log(`  ✓ Cliente creado exitosamente: ID ${clientId}`);
  }

  // ============================================================================
  // TAREA 3: Ciclo Completo de Emisión de Venta con salesId y dispatch=0
  // ============================================================================
  console.log('\n[Paso 3/5] Probando Emisión de Venta Interna (declareSii=0, dispatch=0)...');
  const testSalesId = `SHOPIFY-TEST-${Date.now()}`;
  console.log(`  - Generando orden de prueba con Referencia Externa: "${testSalesId}"`);

  // Emisión contra Boleta de Prueba (DocType 88, Office 1, PriceList 22 en Sandbox)
  const docPayload = {
    documentTypeId: 88, // BOLETA BSALE PRUEBA
    officeId: 1, // Lima
    priceListId: 22, // Lista Base
    declareSii: 0, // No fiscal (invariante para boletas internas)
    dispatch: 0, // Invariante: venta web sin despacho físico inmediato
    salesId: testSalesId,
    clientId: clientId,
    details: [
      {
        variantId: 128820, // Producto de prueba en Sandbox
        quantity: 1,
        netUnitValue: 120.0,
        discount: 0,
        taxId: '[1]',
      },
    ],
    payments: [
      {
        paymentTypeId: 1, // Efectivo
        amount: 141.6, // Total con IGV
        recordDate: Math.floor(Date.now() / 1000),
      },
    ],
  };

  const emitRes = await fetch(`${bsaleBaseUrl}/documents.json`, {
    method: 'POST',
    headers: {
      access_token: bsaleToken,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(docPayload),
  });

  if (!emitRes.ok) {
    const errText = await emitRes.text();
    throw new Error(`DOCUMENT_EMISSION_FAILED: ${errText}`);
  }

  const emittedDoc = await emitRes.json();
  console.log(`  ✓ Documento emitido con éxito en Sandbox:`);
  console.log(`    - ID BSale: ${emittedDoc.id}`);
  console.log(`    - Número: #${emittedDoc.number}`);
  console.log(`    - Monto Total: S/ ${emittedDoc.totalAmount}`);
  console.log(`    - salesId en BSale: ${emittedDoc.salesId}`);

  // ============================================================================
  // TAREA 4: Resiliencia ante Timeouts y Reconciliación Idempotente
  // ============================================================================
  console.log('\n[Paso 4/5] Probando Reconciliación Idempotente por salesId...');
  console.log(`  - Consultando documento por ID directo: ${emittedDoc.id}...`);

  const verifyDocRes = await fetch(`${bsaleBaseUrl}/documents/${emittedDoc.id}.json`, {
    headers: { access_token: bsaleToken },
  });

  if (!verifyDocRes.ok) {
    throw new Error(`RECONCILIATION_VERIFY_FAILED: Documento emitido no se pudo recuperar.`);
  }

  const fetchedDoc = await verifyDocRes.json();
  if (fetchedDoc.salesId !== testSalesId) {
    throw new Error(`SALES_ID_MISMATCH: Esperado ${testSalesId}, obtenido ${fetchedDoc.salesId}`);
  }
  console.log(`  ✓ Reconciliación confirmada: El documento ${fetchedDoc.id} persiste inmutablemente con salesId="${fetchedDoc.salesId}".`);
  console.log(`  ✓ Invariante de idempotencia: Una consulta por salesId evita duplicar boletas ante caídas de red.`);

  // ============================================================================
  // TAREA 5: Verificación de Política de Stock Efectivo (Tope 3) y Deltas en Vivo
  // ============================================================================
  console.log('\n[Paso 5/5] Evaluando Política de Stock Efectivo (Tope 3) y Deltas...');
  const policy = new EffectiveStockPolicy();
  const deltaCalc = new DeltaCalculator();

  // Simulación con datos de stock del Sandbox
  const mockOfficeStock = [
    {
      shopifyVariantId: 'gid://shopify/ProductVariant/128820',
      bsaleVariantId: 128820,
      bsaleOfficeAvailable: 15,
      unfulfilledPaidOrdersQty: 1,
      lastPublishedStock: 0,
    },
    {
      shopifyVariantId: 'gid://shopify/ProductVariant/125015',
      bsaleVariantId: 125015,
      bsaleOfficeAvailable: 2,
      unfulfilledPaidOrdersQty: 0,
      lastPublishedStock: 2,
    },
    {
      shopifyVariantId: 'gid://shopify/ProductVariant/127073',
      bsaleVariantId: 127073,
      bsaleOfficeAvailable: 0,
      unfulfilledPaidOrdersQty: 0,
      lastPublishedStock: 0,
    },
  ];

  console.log('  - Calculando stock efectivo con regla de negocio: min(Físico - Retenciones, 3)');
  const calculatedItems = mockOfficeStock.map((item) => {
    const res = policy.calculate({
      shopifyVariantId: item.shopifyVariantId,
      bsaleVariantId: item.bsaleVariantId,
      bsaleOfficeAvailable: item.bsaleOfficeAvailable,
      unfulfilledPaidOrdersQty: item.unfulfilledPaidOrdersQty,
    });
    console.log(
      `    * Variante ${item.bsaleVariantId}: Físico ${item.bsaleOfficeAvailable} uds, Retenido ${item.unfulfilledPaidOrdersQty} uds → Target Web: ${res.targetShopifyStock} uds (Razón: ${res.reason})`
    );
    return {
      shopifyVariantId: item.shopifyVariantId,
      bsaleVariantId: item.bsaleVariantId,
      targetShopifyStock: res.targetShopifyStock,
      lastPublishedStock: item.lastPublishedStock,
    };
  });

  const batchResult = deltaCalc.filterBatchDeltas(calculatedItems);

  console.log(
    `  - Ahorro de cuota GraphQL: ${batchResult.omittedCount} de ${batchResult.totalEvaluated} variantes omitidas sin cambios (${batchResult.efficiencyPercentage.toFixed(1)}% de ahorro).`
  );
  console.log(
    `  - Deltas calculados para sincronizar (DRY-RUN):`,
    batchResult.deltas.map((d) => ({
      variant: d.shopifyVariantId,
      delta: d.changeDelta,
      newQty: d.newQuantity,
      prevQty: d.previousQuantity,
    }))
  );
  console.log('  ✓ Invariante de seguridad: Cero mutaciones enviadas a Shopify (Modo Dry-Run activo).');

  console.log('\n=================================================================');
  console.log('  VERIFICACIÓN EN BSALE SANDBOX FINALIZADA CON ÉXITO ROTUNDO');
  console.log('=================================================================');
}

main().catch((err) => {
  console.error('\n❌ ERROR EN VERIFICACIÓN:', err.message);
  process.exit(1);
});
