import { PrismaClient } from '@prisma/client';
import { EffectiveStockPolicy } from '../apps/api/src/modules/inventory/domain/effective-stock-policy';
import { DeltaCalculator } from '../apps/api/src/modules/inventory/domain/delta-calculator';

const prisma = new PrismaClient();
const policy = new EffectiveStockPolicy();
const deltaCalc = new DeltaCalculator();

/**
 * Script de Diagnóstico en Modo Shadow (Solo Lectura)
 * Calcula la política de stock sobre el ÚLTIMO SNAPSHOT guardado en la base de
 * datos y muestra los deltas que el cron aplicaría.
 *
 * Límites (a propósito, para no dar por hecho más de lo que se sabe):
 * - NO lee Shopify en vivo ni BSale en vivo: usa los snapshots guardados.
 * - NO escribe nada en ningún sistema (ni Shopify, ni BSale, ni la base).
 * - Si una variante no tiene snapshot, se omite y se cuenta: no se inventan
 *   cifras para rellenar el cuadro.
 *
 * La comprobación de que en producción no hubo escrituras en Shopify NO es
 * este script: es el log del cron ("0 deltas enviados") más la comparación de
 * las cantidades publicadas antes y después.
 */
async function main() {
  console.log('=== DIAGNOSTICO DE INVENTARIO (ultimo snapshot guardado) ===');
  console.log('Este script SOLO calcula: no lee Shopify en vivo, no lee BSale en vivo y no escribe nada.');
  console.log('Los datos son los del ultimo snapshot guardado en la base de datos.');
  console.log('La prueba de que no hubo escrituras en Shopify se hace con el log del cron');
  console.log('("0 deltas enviados") y comparando las cantidades publicadas antes y despues.\n');

  // 1. Cargar equivalencias desde PostgreSQL
  const mappings = await prisma.variantMapping.findMany({
    include: {
      sharedGroup: true,
      snapshot: true,
    },
    take: 15, // Muestra de las primeras 15 para el diagnóstico
  });

  if (mappings.length === 0) {
    console.log('[AVISO] No hay variantes sembradas en la base de datos. Ejecute primero pnpm db:seed.');
    return;
  }

  console.log(`Evaluando muestra de ${mappings.length} variantes...\n`);
  console.log(
    '| Prenda / Talla                    | SKU          | BSale snapshot | Paid Guard | Grupo   | Target min(cap) | Shopify Pub | Delta |',
  );
  console.log(
    '|-----------------------------------|--------------|-----------------|------------|---------|------------------|-------------|-------|',
  );

  const comparisons = [];
  let sinSnapshot = 0;
  let sinPublicado = 0;
  for (const m of mappings) {
    // Sin snapshot no hay dato real: la variante se omite en vez de inventar
    // una cantidad de existencias.
    if (!m.snapshot) {
      sinSnapshot++;
      continue;
    }
    const bsaleAvailable = m.snapshot.bsaleOfficeAvailable;
    const reservedPending = m.snapshot.reservedUnfulfilledQty ?? 0;

    const res = policy.calculate({
      shopifyVariantId: m.shopifyVariantId,
      bsaleVariantId: m.bsaleVariantId,
      bsaleOfficeAvailable: bsaleAvailable,
      unfulfilledPaidOrdersQty: reservedPending,
      sharedGroup: m.sharedGroup
        ? {
            groupId: m.sharedGroup.id,
            totalPhysicalAvailable: bsaleAvailable,
            totalSharedMembers: m.sharedGroup.memberCount,
            allocatedCap: 1,
          }
        : undefined,
    });

    // Sin la cantidad publicada no hay delta calculable: no se inventa.
    const lastPub = m.snapshot.shopifyPublishedQty;
    if (lastPub === null || lastPub === undefined) {
      sinPublicado++;
      continue;
    }
    const delta = res.targetShopifyStock - lastPub;

    comparisons.push({
      shopifyVariantId: m.shopifyVariantId,
      bsaleVariantId: m.bsaleVariantId,
      targetShopifyStock: res.targetShopifyStock,
      lastPublishedStock: lastPub,
    });

    const name = (m.productName + ' (' + m.size + ')').padEnd(33).slice(0, 33);
    const sku = m.bsaleSku.padEnd(12);
    const ofcStock = String(bsaleAvailable).padStart(11);
    const paidGuard = ('-' + reservedPending).padStart(10);
    const grp = (m.sharedGroup ? 'Compart.' : '1:1').padStart(7);
    const target = (res.targetShopifyStock + ' (' + res.reason.slice(0, 6) + ')').padStart(15);
    const pub = String(lastPub).padStart(11);
    const dStr = (delta > 0 ? '+' + delta : String(delta)).padStart(5);

    console.log(`| ${name} | ${sku} | ${ofcStock} | ${paidGuard} | ${grp} | ${target} | ${pub} | ${dStr} |`);
  }

  const batchDeltas = deltaCalc.filterBatchDeltas(comparisons);
  console.log(
    '\n------------------------------------------------------------------------------',
  );
  console.log(`Resumen Modo Shadow:`);
  console.log(`- Total Evaluadas: ${batchDeltas.totalEvaluated}`);
  console.log(`- Deltas Reales detectados: ${batchDeltas.deltas.length}`);
  console.log(`- Variantes Omitidas (sin cambio): ${batchDeltas.omittedCount}`);
  console.log(
    `- Eficiencia de cuota GraphQL: ${batchDeltas.efficiencyPercentage.toFixed(1)}% de llamadas ahorradas`,
  );
  console.log(
    `\n[NOTA] Este diagnóstico no envía nada a Shopify ni escribe en la base de datos.`,
  );
  console.log(`Variantes sin snapshot guardado (omitidas, sin dato real): ${sinSnapshot}`);
  console.log(`Variantes sin cantidad publicada (omitidas, sin delta calculable): ${sinPublicado}`);
  console.log('=== FIN DEL DIAGNOSTICO ===');
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
