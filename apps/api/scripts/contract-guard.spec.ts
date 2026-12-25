import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  CONTRACT_DROP_COLUMNS,
  CONTRACT_KEEP_COLUMNS,
  buildContractGuards,
  generateContractGuardSql,
} from '../src/modules/sales/application/dual-write-orders.service';

/**
 * Fase 4 (T6) — PARIDAD DEL CONTRACT: prueba de la lógica de las guardias
 * del DROP de `orders_journal` (§4.2) SIN ejecutar la migración.
 *
 * La migración `prisma/migrations/20261224000001_orders_journal_contract`
 * NUNCA corre en tests: aquí se unitiza la GENERACIÓN del SQL de guardia
 * (DO block con RAISE) contra fixtures de la lista §4.2, y se exige que el
 * archivo de migración commiteado contenga ese mismo DO block y dropee
 * exactamente las 44 columnas de la fixture (ni una más, ni una menos).
 */

const MIGRATION_DIR = join(
  __dirname,
  '../../../prisma/migrations/20261224000001_orders_journal_contract',
);

const readFile = (name: string): string => readFileSync(join(MIGRATION_DIR, name), 'utf8');

/** Fixture §4.2 — las 44 columnas ADD-ONLY que el DROP retira (§4.2 = 68 − 24
 * conservadas; el ALTER de prisma.service.ts sumaba 45 y `customer_phone`
 * se conserva). Orden = orden del ALTER original. */
const EXPECTED_DROP: readonly string[] = [
  'customer_address', 'customer_district', 'customer_province', 'customer_carrier_hint',
  'sales_channel', 'seller_name', 'fraud_hold', 'fraud_hold_reason', 'fraud_hold_by',
  'fraud_hold_at', 'fraud_hold_released_by', 'fraud_hold_released_at', 'shipping_flow_state',
  'shipping_tracking_snapshot', 'shipping_carrier', 'shipping_guide_number',
  'shipping_dispatch_serial', 'shipping_dispatch_retry', 'shipping_security_code',
  'shipping_document_url', 'shipping_emitted_at', 'shipping_emission_source',
  'shipping_ose_id', 'shipping_shalom_clave', 'quote_bulto', 'quote_zona',
  'quote_tariff_pen', 'delivery_mode', 'delivery_courier', 'delivery_branch_id',
  'delivery_branch_name', 'delivery_branch_address', 'delivery_branch_department',
  'delivery_choice_source', 'delivery_choice_conflict', 'delivery_branch_found',
  'delivery_address2_raw', 'delivery_latitude', 'delivery_longitude', 'customer_instagram',
  'delivery_zip', 'delivery_region', 'responsibleName', 'responsibleAt',
];

/** Fixture §4.2 — las 24 columnas que SIGUEN en `orders_journal` tras el
 * DROP: el núcleo fiscal + customer_phone + el trío customer doc (leído/
 * escrito por rutas legadas que permanecen). */
const EXPECTED_KEEP: readonly string[] = [
  'id', 'shopifyOrderId', 'orderNumber', 'salesId', 'source', 'channel', 'state',
  'documentTypeId', 'shippingServiceVariantId', 'bsaleDocumentId', 'bsaleSerialNumber',
  'sellerId', 'customerDniRuc', 'customer_document_type', 'customer_document_number',
  'customerName', 'grossTotalPen', 'errorCode', 'reviewContext', 'paidAt',
  'shopifyCreatedAt', 'createdAt', 'updatedAt', 'customer_phone',
];

const guardFor = (column: string) => {
  const guard = buildContractGuards().find((g) => g.columns.includes(column));
  if (!guard) throw new Error(`sin guardia para la columna dropeada: ${column}`);
  return guard;
};

describe('Fase 4 (T6) — generación de las guardias del DROP §4.2', () => {
  it('CONTRACT_DROP_COLUMNS es exactamente la lista §4.2 de 44 columnas', () => {
    expect([...CONTRACT_DROP_COLUMNS]).toEqual(EXPECTED_DROP);
  });

  it('CONTRACT_KEEP_COLUMNS conserva 24 columnas (núcleo + customer_phone + customer doc)', () => {
    expect([...CONTRACT_KEEP_COLUMNS]).toEqual(EXPECTED_KEEP);
  });

  it('drop y keep no se solapan (partición limpia de las 68 columnas)', () => {
    expect(CONTRACT_DROP_COLUMNS.filter((c) => CONTRACT_KEEP_COLUMNS.includes(c))).toEqual([]);
    expect(CONTRACT_DROP_COLUMNS.length + CONTRACT_KEEP_COLUMNS.length).toBe(68);
  });

  it('TODA columna dropeada tiene ≥1 guardia y NINGUNA conservada es guardada', () => {
    const guarded = new Set(buildContractGuards().flatMap((g) => [...g.columns]));
    expect(EXPECTED_DROP.filter((c) => !guarded.has(c))).toEqual([]);
    expect(EXPECTED_KEEP.filter((c) => guarded.has(c))).toEqual([]);
  });

  it('fixture orders: sales_channel, par social y fraud_hold → orders', () => {
    const salesChannel = guardFor('sales_channel');
    expect(salesChannel.target).toBe('orders.sales_channel');
    expect(salesChannel.sql).toContain(
      "o.sales_channel IS DISTINCT FROM NULLIF(TRIM(j.sales_channel),'')",
    );

    const social = guardFor('seller_name');
    expect(social.columns).toContain('customer_instagram');
    expect(social.target).toBe('orders.customer_social_handle');
    expect(social.sql).toContain(
      "COALESCE(NULLIF(TRIM(j.customer_instagram),''), NULLIF(TRIM(j.seller_name),''))",
    );

    const fraud = guardFor('fraud_hold');
    expect(fraud.target).toBe('orders.is_fraud_held');
    expect(fraud.sql).toContain('j.fraud_hold IS DISTINCT FROM o.is_fraud_held');
  });

  it('fixture fraud_hold_meta: cada clave JSONB presente cuando el legado tiene dato', () => {
    const reason = guardFor('fraud_hold_reason');
    expect(reason.target).toBe('orders.fraud_hold_meta.reason');
    expect(reason.sql).toContain("o.fraud_hold_meta->>'reason'");
    expect(reason.sql).toContain("NULLIF(TRIM(j.fraud_hold_reason),'') IS NOT NULL");

    // Timestamps: presencia (el legado TIMESTAMP(3) y el ISO del JSONB no
    // garantizan representación idéntica; sí valor no ausente).
    const heldAt = guardFor('fraud_hold_at');
    expect(heldAt.target).toBe('orders.fraud_hold_meta.heldAt');
    expect(heldAt.sql).toContain("j.fraud_hold_at IS NOT NULL");
    expect(heldAt.sql).toContain("(o.fraud_hold_meta->>'heldAt') IS NULL");
  });

  it('fixture quote JSONB: 7 columnas con la clave §4.1', () => {
    expect(guardFor('quote_bulto').sql).toContain("s.quote->>'bulto'");
    expect(guardFor('quote_zona').sql).toContain("s.quote->>'zona'");
    expect(guardFor('quote_tariff_pen').sql).toContain("s.quote->>'tariffPen'");
    expect(guardFor('delivery_courier').sql).toContain("s.quote->>'courier'");
    expect(guardFor('customer_carrier_hint').sql).toContain("s.quote->>'carrierHint'");
    expect(guardFor('delivery_choice_source').sql).toContain("s.quote->>'choiceSource'");

    const conflict = guardFor('delivery_choice_conflict');
    expect(conflict.sql).toContain('s.quote IS NOT NULL');
    expect(conflict.sql).toContain("(s.quote->>'choiceConflict')::boolean");
  });

  it('fixture destination JSONB: address/district/coords/branch (13 → 1)', () => {
    expect(guardFor('customer_address').sql).toContain("s.destination->>'address'");
    expect(guardFor('delivery_address2_raw').sql).toContain("s.destination->>'address2Raw'");
    expect(guardFor('customer_district').sql).toContain("s.destination->>'district'");
    expect(guardFor('customer_province').sql).toContain("s.destination->>'province'");
    expect(guardFor('delivery_region').sql).toContain("s.destination->>'region'");
    expect(guardFor('delivery_zip').sql).toContain("s.destination->>'zip'");

    const coords = guardFor('delivery_latitude');
    expect(coords.columns).toContain('delivery_longitude');
    expect(coords.sql).toContain("(s.destination->'coords'->>'lat')::double precision");
    expect(coords.sql).toContain("(s.destination->'coords'->>'lng')::double precision");

    expect(guardFor('delivery_branch_id').sql).toContain("s.destination->'branch'->>'id'");
    expect(guardFor('delivery_branch_name').sql).toContain("s.destination->'branch'->>'name'");
    expect(guardFor('delivery_branch_address').sql).toContain(
      "s.destination->'branch'->>'address'",
    );
    expect(guardFor('delivery_branch_department').sql).toContain(
      "s.destination->'branch'->>'department'",
    );
    const found = guardFor('delivery_branch_found');
    expect(found.sql).toContain("(s.destination->'branch'->>'found')::boolean");
  });

  it('fixture códigos courier: ramas exactas de mapCourierCodes (shalom / 4 dígitos)', () => {
    const codes = guardFor('shipping_security_code');
    expect(codes.columns).toContain('shipping_shalom_clave');
    expect(codes.target).toBe('order_shipments.courier_verification_code + pickup_pin');
    expect(codes.sql).toContain("= 'shalom'");
    expect(codes.sql).toContain("~ '^[0-9]{4}$'");
    expect(codes.sql).toContain('exp_cvc');
    expect(codes.sql).toContain('exp_pin');
  });

  it('fixture documento: shipping_document_url estricto (data:/URL courier abortan)', () => {
    const doc = guardFor('shipping_document_url');
    expect(doc.target).toBe('order_shipments.document_storage_key');
    expect(doc.sql).toContain(
      "s.document_storage_key IS DISTINCT FROM NULLIF(TRIM(j.shipping_document_url),'')",
    );
  });

  it('fixture timestamps de envío: presencia del valor en su columna nueva', () => {
    const emitted = guardFor('shipping_emitted_at');
    expect(emitted.sql).toContain('j.shipping_emitted_at IS NOT NULL');
    expect(emitted.sql).toContain('s.emitted_at IS NULL');
    const preparedAt = guardFor('responsibleAt');
    expect(preparedAt.sql).toContain('j."responsibleAt" IS NOT NULL');
    expect(preparedAt.sql).toContain('s.prepared_at IS NULL');
  });

  it('DO block: RAISE con conteo por guardia, ANTES de cualquier DROP', () => {
    const sql = generateContractGuardSql();
    expect(sql.startsWith('DO $contract_guard$')).toBe(true);
    expect(sql.trimEnd().endsWith('$contract_guard$;')).toBe(true);
    expect(sql).toContain('RAISE EXCEPTION');
    // Guardia de conteos (a): orders y order_shipments vs el legado.
    expect(sql).toContain('IF v_count <> (SELECT count(*) FROM orders_journal) THEN');
    expect(sql).toContain('(SELECT count(*) FROM order_shipments)');
    // El predicado de "con datos de logística" se deriva de
    // SHIPMENT_SOURCE_COLUMNS (misma fuente que el backfill/la paridad).
    expect(sql).toContain('j."responsibleName" IS NOT NULL');
    expect(sql).toContain('j.delivery_choice_conflict IS TRUE');
    expect(sql).toContain('j.shipping_dispatch_retry IS TRUE');
    // Una consulta de violación por guardia, con el conteo en el mensaje.
    for (const guard of buildContractGuards()) {
      expect(sql).toContain(`SELECT count(*) INTO v_count ${guard.fromWhere};`);
      expect(sql).toContain(`RAISE EXCEPTION 'ORDERS_JOURNAL_CONTRACT: ${guard.message} (% filas)'`);
    }
  });
});

describe('migración del contract (commiteada, NO APLICADA)', () => {
  it('migration.sql existe y anota -- expand-contract: phase-4-contract', () => {
    expect(existsSync(join(MIGRATION_DIR, 'migration.sql'))).toBe(true);
    const sql = readFile('migration.sql');
    expect(sql).toContain('-- expand-contract: phase-4-contract');
  });

  it('migration.sql contiene el DO block generado byte a byte (schema/migración/generador en sync)', () => {
    expect(readFile('migration.sql')).toContain(generateContractGuardSql());
  });

  it('migration.sql dropea EXACTAMENTE las 44 columnas de la fixture (ni la keep-list)', () => {
    const sql = readFile('migration.sql');
    const dropped = [...sql.matchAll(/DROP COLUMN\s+([A-Za-z0-9_"]+)/g)].map((m) =>
      m[1].replace(/"/g, ''),
    );
    expect(dropped).toHaveLength(44);
    expect([...dropped].sort()).toEqual([...EXPECTED_DROP].sort());
    for (const keep of EXPECTED_KEEP) {
      expect(dropped).not.toContain(keep);
    }
  });

  it('README dentro de la carpeta de migración documenta NOT YET APPLIED + precondiciones', () => {
    expect(existsSync(join(MIGRATION_DIR, 'README.md'))).toBe(true);
    const readme = readFile('README.md');
    expect(readme).toContain('NOT YET APPLIED');
    expect(readme).toContain('verify-orders-parity');
    expect(readme).toContain('backup');
  });
});
