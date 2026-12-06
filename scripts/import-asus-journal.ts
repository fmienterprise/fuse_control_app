import { PrismaClient, OrderState } from '@prisma/client';
import * as fs from 'fs';
import * as path from 'path';

const prisma = new PrismaClient();

/**
 * Script de Migración del Journal Histórico de la ASUS (Procedimiento de Cutover)
 * Carga las órdenes procesadas por la laptop ASUS hacia PostgreSQL en estado COMPLETED.
 * Garantiza que fuse_app_web jamás re-emita un documento histórico.
 */
async function main() {
  const filePath = process.argv[2];

  if (!filePath) {
    console.log('Uso: ts-node scripts/import-asus-journal.ts <ruta-archivo-exportacion-asus.json>');
    console.log('Ejemplo: ts-node scripts/import-asus-journal.ts /tmp/shopify-bsale-orders.json');
    return;
  }

  if (!fs.existsSync(filePath)) {
    console.error(`[ERROR] Archivo no encontrado: ${filePath}`);
    process.exit(1);
  }

  console.log(`[CUTOVER] Leyendo exportación de la ASUS desde: ${filePath}...`);
  const rawData = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
  const orders = rawData.orders || rawData;

  const entries = Array.isArray(orders) ? orders : Object.values(orders);
  console.log(`Detectadas ${entries.length} órdenes históricas para migración.`);

  let imported = 0;
  for (const o of entries as any[]) {
    const shopifyOrderId = String(o.shopifyOrderId || o.order_id || o.id);
    const bsaleDocId = Number(o.bsaleDocumentId || o.document_id || o.bsaleDocId || 0);
    const salesId = o.salesId || `SHOPIFY-${shopifyOrderId}`;

    if (!shopifyOrderId || !bsaleDocId) {
      continue;
    }

    await prisma.orderJournal.upsert({
      where: { shopifyOrderId },
      update: {
        state: OrderState.COMPLETED,
        bsaleDocumentId: bsaleDocId,
        salesId,
      },
      create: {
        shopifyOrderId,
        orderNumber: o.orderNumber || `#${shopifyOrderId.slice(-4)}`,
        salesId,
        state: OrderState.COMPLETED,
        documentTypeId: Number(o.documentTypeId || 50),
        bsaleDocumentId: bsaleDocId,
        customerDniRuc: o.customerDniRuc || o.dni || '',
        customerName: o.customerName || 'Cliente Histórico ASUS',
        grossTotalPen: o.grossTotalPen || o.total || '0.00',
        paidAt: o.paidAt ? new Date(o.paidAt) : new Date(),
      },
    });
    imported++;
  }

  console.log(`✓ ${imported} órdenes históricas migradas exitosamente a PostgreSQL en estado COMPLETED.`);
  console.log('[CUTOVER] El servidor está listo para encender como Único Escritor 24/7 sin riesgo de duplicados.');
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
