// Backfill idempotente: copia el atributo AGENCIA de BSale a
// orders_journal.customer_carrier_hint ("Shalom…" u "Olva…").
//
// Por qué existe: el hint decide el courier preseleccionado cuando el pedido
// todavía no tiene una cotización confirmada. Los pedidos ingeridos antes de
// esta corrección no lo tienen guardado y el listado caía al método de envío
// de Shopify (variante 453/454), que puede contradecir a BSale.
//
// Corre DENTRO del contenedor api, que tiene el cliente Prisma y salida a BSale:
//   ssh fuse-prod 'sudo docker exec -i fuse-control-api node -' < deploy/backfill-carrier-hint.js
//   ssh fuse-prod 'sudo docker exec -i -e DRY_RUN=0 fuse-control-api node -' < deploy/backfill-carrier-hint.js
//
// Seguridad: SOLO rellena customer_carrier_hint cuando está NULL. Jamás pisa
// una cotización confirmada (shipping_carrier) ni un hint ya guardado, y no
// toca ninguna otra columna.
const DRY_RUN = process.env.DRY_RUN !== '0';
const PAUSE_MS = 150;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const normalize = (value) =>
  String(value ?? '')
    .trim()
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '');

function readAttribute(attributes, name) {
  for (const attr of attributes ?? []) {
    const attrName = attr?.dynamicAttribute?.name ?? attr?.name ?? '';
    if (normalize(attrName) !== normalize(name)) continue;
    const value = String(attr?.value ?? '').trim();
    return value || null;
  }
  return null;
}

async function fetchAgencia(token, base, documentId) {
  // BSale exige el token en el header `access_token`; en query responde 401.
  const url = `${base}/documents/${documentId}/attributes.json`;
  const res = await fetch(url, { headers: { access_token: token, Accept: 'application/json' } });
  if (!res.ok) throw new Error(`BSALE_HTTP_${res.status}`);
  const body = await res.json();
  return readAttribute(body?.items, 'AGENCIA');
}

async function main() {
  const { PrismaClient } = require('@prisma/client');
  const prisma = new PrismaClient();

  const token = String(process.env.BSALE_ACCESS_TOKEN || '').trim();
  const base = String(process.env.BSALE_API_BASE || 'https://api.bsale.io/v1').replace(/\/$/, '');
  if (!token) throw new Error('Falta BSALE_ACCESS_TOKEN');

  let rows;
  try {
    rows = await prisma.$queryRaw`
      SELECT id, "orderNumber" AS "orderNumber", "bsaleDocumentId" AS "bsaleDocumentId",
             state, "errorCode" AS "errorCode"
        FROM orders_journal
       WHERE "bsaleDocumentId" IS NOT NULL
         AND customer_carrier_hint IS NULL
         AND shipping_carrier IS NULL
       ORDER BY "orderNumber"
    `;
  } catch (error) {
    console.error('No se pudo leer customer_carrier_hint. ¿Falta desplegar la API que agrega la columna?');
    throw error;
  }

  console.log(`modo: ${DRY_RUN ? 'DRY RUN (sin escribir)' : 'APLICAR'}`);
  console.log(`candidatos: ${rows.length}`);

  let updated = 0;
  let skipped = 0;
  let failed = 0;

  for (const row of rows) {
    const label = `${row.orderNumber} (doc ${row.bsaleDocumentId})`;
    try {
      const agencia = await fetchAgencia(token, base, row.bsaleDocumentId);
      const normalized = normalize(agencia);
      const courier = /\bshalom\b/.test(normalized)
        ? 'shalom'
        : /\bolva\b/.test(normalized)
          ? 'olva'
          : null;

      if (!courier) {
        skipped += 1;
        console.log(`SKIP ${label}: AGENCIA=${JSON.stringify(agencia)}`);
        continue;
      }

      if (DRY_RUN) {
        console.log(`PLAN ${label}: hint=${JSON.stringify(agencia)} → ${courier}`);
      } else {
        const count = await prisma.$executeRaw`
          UPDATE orders_journal
             SET customer_carrier_hint = ${agencia}
           WHERE id = ${row.id}::uuid
             AND customer_carrier_hint IS NULL
        `;
        if (count === 1) {
          updated += 1;
          console.log(`OK   ${label}: hint=${JSON.stringify(agencia)} → ${courier}`);
        } else {
          skipped += 1;
          console.log(`SKIP ${label}: cambió entre lectura y escritura`);
        }
      }
    } catch (error) {
      failed += 1;
      console.error(`FAIL ${label}: ${error?.message ?? error}`);
    }
    await sleep(PAUSE_MS);
  }

  if (!DRY_RUN) {
    console.log(`actualizados: ${updated}`);
  }
  console.log(`omitidos: ${skipped}`);
  console.log(`fallidos: ${failed}`);

  await prisma.$disconnect();
  if (failed > 0) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
