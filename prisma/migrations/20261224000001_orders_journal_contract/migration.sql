-- expand-contract: phase-4-contract
--
-- Fase 4 (T6) — orders-journal-redesign: CONTRACT (Contract phase final).
-- DROP de las 44 columnas legadas de orders_journal (mapa §4.2 de la
-- auditoría); las 24 columnas de la keep-list permanecen (núcleo fiscal +
-- customer_phone + trío customer doc).
--
-- ⚠️ NOT YET APPLIED — esta migración NO se ha ejecutado en NINGUNA base
-- de datos (ni fuse-prod ni dev). Es el artefacto probado y auto-guardado
-- cuya aplicación real es una DECISIÓN DEL USUARIO; ver README.md en esta
-- carpeta (precondiciones, backup y lógica de las guardias).
--
-- DO block auto-guardado (generateContractGuardSql en
-- dual-write-orders.service.ts): RAISE + abort de la transacción salvo que
-- (a) los conteos de orders y order_shipments coincidan con el legado y
-- (b) NINGUNA columna dropeada tenga dato no nulo ausente de su hogar
-- nuevo §4.2. El spec scripts/contract-guard.spec.ts exige paridad byte a
-- byte entre ese generador y este archivo.
DO $contract_guard$
DECLARE
  v_count BIGINT;
BEGIN
  -- (a) Conteos: orders = legado completo; order_shipments = legado con
  --     datos de logística (mismo predicado que hasShipmentData §4.2).
  SELECT count(*) INTO v_count FROM orders;
  IF v_count <> (SELECT count(*) FROM orders_journal) THEN
    RAISE EXCEPTION 'ORDERS_JOURNAL_CONTRACT: orders (%) != orders_journal (%) — backfill/paridad incompletos', v_count, (SELECT count(*) FROM orders_journal);
  END IF;
  SELECT count(*) INTO v_count FROM orders_journal j WHERE j.shipping_flow_state IS NOT NULL OR j.delivery_mode IS NOT NULL OR j.shipping_carrier IS NOT NULL OR j.shipping_guide_number IS NOT NULL OR j.shipping_ose_id IS NOT NULL OR j.shipping_emission_source IS NOT NULL OR j.shipping_emitted_at IS NOT NULL OR j.shipping_dispatch_serial IS NOT NULL OR j."responsibleName" IS NOT NULL OR j."responsibleAt" IS NOT NULL OR j.shipping_tracking_snapshot IS NOT NULL OR j.shipping_security_code IS NOT NULL OR j.shipping_shalom_clave IS NOT NULL OR j.shipping_document_url IS NOT NULL OR j.customer_address IS NOT NULL OR j.delivery_address2_raw IS NOT NULL OR j.customer_district IS NOT NULL OR j.customer_province IS NOT NULL OR j.delivery_region IS NOT NULL OR j.delivery_zip IS NOT NULL OR j.delivery_latitude IS NOT NULL OR j.delivery_longitude IS NOT NULL OR j.delivery_branch_id IS NOT NULL OR j.delivery_branch_name IS NOT NULL OR j.delivery_branch_address IS NOT NULL OR j.delivery_branch_department IS NOT NULL OR j.delivery_branch_found IS NOT NULL OR j.quote_bulto IS NOT NULL OR j.quote_zona IS NOT NULL OR j.quote_tariff_pen IS NOT NULL OR j.delivery_courier IS NOT NULL OR j.customer_carrier_hint IS NOT NULL OR j.delivery_choice_source IS NOT NULL OR j.delivery_choice_conflict IS TRUE OR j.shipping_dispatch_retry IS TRUE;
  IF v_count <> (SELECT count(*) FROM order_shipments) THEN
    RAISE EXCEPTION 'ORDERS_JOURNAL_CONTRACT: order_shipments (%) != legado con datos de logística (%)', (SELECT count(*) FROM order_shipments), v_count;
  END IF;
  -- (b) Una consulta de violación por columna dropeada: el dato legado no
  --     puede estar ausente de su hogar nuevo (§4.2).
  SELECT count(*) INTO v_count FROM orders_journal j JOIN orders o ON o.sales_id = j."salesId" WHERE NULLIF(TRIM(j.sales_channel),'') IS NOT NULL AND o.sales_channel IS DISTINCT FROM NULLIF(TRIM(j.sales_channel),'');
  IF v_count > 0 THEN
    RAISE EXCEPTION 'ORDERS_JOURNAL_CONTRACT: orders_journal.sales_channel ausente en orders.sales_channel (% filas)', v_count;
  END IF;
  SELECT count(*) INTO v_count FROM orders_journal j JOIN orders o ON o.sales_id = j."salesId" WHERE COALESCE(NULLIF(TRIM(j.customer_instagram),''), NULLIF(TRIM(j.seller_name),'')) IS NOT NULL AND o.customer_social_handle IS DISTINCT FROM COALESCE(NULLIF(TRIM(j.customer_instagram),''), NULLIF(TRIM(j.seller_name),''));
  IF v_count > 0 THEN
    RAISE EXCEPTION 'ORDERS_JOURNAL_CONTRACT: orders_journal.seller_name/customer_instagram ausentes en orders.customer_social_handle (% filas)', v_count;
  END IF;
  SELECT count(*) INTO v_count FROM orders_journal j JOIN orders o ON o.sales_id = j."salesId" WHERE j.fraud_hold IS DISTINCT FROM o.is_fraud_held;
  IF v_count > 0 THEN
    RAISE EXCEPTION 'ORDERS_JOURNAL_CONTRACT: orders_journal.fraud_hold difiere de orders.is_fraud_held (% filas)', v_count;
  END IF;
  SELECT count(*) INTO v_count FROM orders_journal j JOIN orders o ON o.sales_id = j."salesId" WHERE NULLIF(TRIM(j.fraud_hold_reason),'') IS NOT NULL AND o.fraud_hold_meta->>'reason' IS DISTINCT FROM NULLIF(TRIM(j.fraud_hold_reason),'');
  IF v_count > 0 THEN
    RAISE EXCEPTION 'ORDERS_JOURNAL_CONTRACT: orders_journal.fraud_hold_reason ausente en orders.fraud_hold_meta.reason (% filas)', v_count;
  END IF;
  SELECT count(*) INTO v_count FROM orders_journal j JOIN orders o ON o.sales_id = j."salesId" WHERE NULLIF(TRIM(j.fraud_hold_by),'') IS NOT NULL AND o.fraud_hold_meta->>'heldBy' IS DISTINCT FROM NULLIF(TRIM(j.fraud_hold_by),'');
  IF v_count > 0 THEN
    RAISE EXCEPTION 'ORDERS_JOURNAL_CONTRACT: orders_journal.fraud_hold_by ausente en orders.fraud_hold_meta.heldBy (% filas)', v_count;
  END IF;
  SELECT count(*) INTO v_count FROM orders_journal j JOIN orders o ON o.sales_id = j."salesId" WHERE NULLIF(TRIM(j.fraud_hold_released_by),'') IS NOT NULL AND o.fraud_hold_meta->>'releasedBy' IS DISTINCT FROM NULLIF(TRIM(j.fraud_hold_released_by),'');
  IF v_count > 0 THEN
    RAISE EXCEPTION 'ORDERS_JOURNAL_CONTRACT: orders_journal.fraud_hold_released_by ausente en orders.fraud_hold_meta.releasedBy (% filas)', v_count;
  END IF;
  SELECT count(*) INTO v_count FROM orders_journal j JOIN orders o ON o.sales_id = j."salesId" WHERE j.fraud_hold_at IS NOT NULL AND (o.fraud_hold_meta->>'heldAt') IS NULL;
  IF v_count > 0 THEN
    RAISE EXCEPTION 'ORDERS_JOURNAL_CONTRACT: orders_journal.fraud_hold_at ausente en orders.fraud_hold_meta.heldAt (% filas)', v_count;
  END IF;
  SELECT count(*) INTO v_count FROM orders_journal j JOIN orders o ON o.sales_id = j."salesId" WHERE j.fraud_hold_released_at IS NOT NULL AND (o.fraud_hold_meta->>'releasedAt') IS NULL;
  IF v_count > 0 THEN
    RAISE EXCEPTION 'ORDERS_JOURNAL_CONTRACT: orders_journal.fraud_hold_released_at ausente en orders.fraud_hold_meta.releasedAt (% filas)', v_count;
  END IF;
  SELECT count(*) INTO v_count FROM orders_journal j JOIN orders o ON o.sales_id = j."salesId" JOIN order_shipments s ON s.order_id = o.id WHERE NULLIF(TRIM(j.shipping_flow_state),'') IS NOT NULL AND s.flow_state IS DISTINCT FROM NULLIF(TRIM(j.shipping_flow_state),'');
  IF v_count > 0 THEN
    RAISE EXCEPTION 'ORDERS_JOURNAL_CONTRACT: orders_journal.shipping_flow_state ausente en order_shipments.flow_state (% filas)', v_count;
  END IF;
  SELECT count(*) INTO v_count FROM orders_journal j JOIN orders o ON o.sales_id = j."salesId" JOIN order_shipments s ON s.order_id = o.id WHERE NULLIF(TRIM(j.delivery_mode),'') IS NOT NULL AND s.delivery_mode IS DISTINCT FROM NULLIF(TRIM(j.delivery_mode),'');
  IF v_count > 0 THEN
    RAISE EXCEPTION 'ORDERS_JOURNAL_CONTRACT: orders_journal.delivery_mode ausente en order_shipments.delivery_mode (% filas)', v_count;
  END IF;
  SELECT count(*) INTO v_count FROM orders_journal j JOIN orders o ON o.sales_id = j."salesId" JOIN order_shipments s ON s.order_id = o.id WHERE NULLIF(TRIM(j.shipping_carrier),'') IS NOT NULL AND s.carrier IS DISTINCT FROM NULLIF(TRIM(j.shipping_carrier),'');
  IF v_count > 0 THEN
    RAISE EXCEPTION 'ORDERS_JOURNAL_CONTRACT: orders_journal.shipping_carrier ausente en order_shipments.carrier (% filas)', v_count;
  END IF;
  SELECT count(*) INTO v_count FROM orders_journal j JOIN orders o ON o.sales_id = j."salesId" JOIN order_shipments s ON s.order_id = o.id WHERE NULLIF(TRIM(j.shipping_guide_number),'') IS NOT NULL AND s.guide_number IS DISTINCT FROM NULLIF(TRIM(j.shipping_guide_number),'');
  IF v_count > 0 THEN
    RAISE EXCEPTION 'ORDERS_JOURNAL_CONTRACT: orders_journal.shipping_guide_number ausente en order_shipments.guide_number (% filas)', v_count;
  END IF;
  SELECT count(*) INTO v_count FROM orders_journal j JOIN orders o ON o.sales_id = j."salesId" JOIN order_shipments s ON s.order_id = o.id WHERE NULLIF(TRIM(j.shipping_ose_id),'') IS NOT NULL AND s.courier_ose_id IS DISTINCT FROM NULLIF(TRIM(j.shipping_ose_id),'');
  IF v_count > 0 THEN
    RAISE EXCEPTION 'ORDERS_JOURNAL_CONTRACT: orders_journal.shipping_ose_id ausente en order_shipments.courier_ose_id (% filas)', v_count;
  END IF;
  SELECT count(*) INTO v_count FROM orders_journal j JOIN orders o ON o.sales_id = j."salesId" JOIN order_shipments s ON s.order_id = o.id WHERE NULLIF(TRIM(j.shipping_emission_source),'') IS NOT NULL AND s.emission_source IS DISTINCT FROM NULLIF(TRIM(j.shipping_emission_source),'');
  IF v_count > 0 THEN
    RAISE EXCEPTION 'ORDERS_JOURNAL_CONTRACT: orders_journal.shipping_emission_source ausente en order_shipments.emission_source (% filas)', v_count;
  END IF;
  SELECT count(*) INTO v_count FROM orders_journal j JOIN orders o ON o.sales_id = j."salesId" JOIN order_shipments s ON s.order_id = o.id WHERE NULLIF(TRIM(j.shipping_dispatch_serial),'') IS NOT NULL AND s.dispatch_serial IS DISTINCT FROM NULLIF(TRIM(j.shipping_dispatch_serial),'');
  IF v_count > 0 THEN
    RAISE EXCEPTION 'ORDERS_JOURNAL_CONTRACT: orders_journal.shipping_dispatch_serial ausente en order_shipments.dispatch_serial (% filas)', v_count;
  END IF;
  SELECT count(*) INTO v_count FROM orders_journal j JOIN orders o ON o.sales_id = j."salesId" JOIN order_shipments s ON s.order_id = o.id WHERE NULLIF(TRIM(j."responsibleName"),'') IS NOT NULL AND s.prepared_by IS DISTINCT FROM NULLIF(TRIM(j."responsibleName"),'');
  IF v_count > 0 THEN
    RAISE EXCEPTION 'ORDERS_JOURNAL_CONTRACT: orders_journal.responsibleName ausente en order_shipments.prepared_by (% filas)', v_count;
  END IF;
  SELECT count(*) INTO v_count FROM orders_journal j JOIN orders o ON o.sales_id = j."salesId" JOIN order_shipments s ON s.order_id = o.id WHERE j.shipping_emitted_at IS NOT NULL AND s.emitted_at IS NULL;
  IF v_count > 0 THEN
    RAISE EXCEPTION 'ORDERS_JOURNAL_CONTRACT: orders_journal.shipping_emitted_at ausente en order_shipments.emitted_at (% filas)', v_count;
  END IF;
  SELECT count(*) INTO v_count FROM orders_journal j JOIN orders o ON o.sales_id = j."salesId" JOIN order_shipments s ON s.order_id = o.id WHERE j."responsibleAt" IS NOT NULL AND s.prepared_at IS NULL;
  IF v_count > 0 THEN
    RAISE EXCEPTION 'ORDERS_JOURNAL_CONTRACT: orders_journal.responsibleAt ausente en order_shipments.prepared_at (% filas)', v_count;
  END IF;
  SELECT count(*) INTO v_count FROM orders_journal j JOIN orders o ON o.sales_id = j."salesId" JOIN order_shipments s ON s.order_id = o.id WHERE j.shipping_dispatch_retry IS DISTINCT FROM s.dispatch_retry;
  IF v_count > 0 THEN
    RAISE EXCEPTION 'ORDERS_JOURNAL_CONTRACT: orders_journal.shipping_dispatch_retry difiere de order_shipments.dispatch_retry (% filas)', v_count;
  END IF;
  SELECT count(*) INTO v_count FROM ( SELECT CASE WHEN NULLIF(TRIM(j.shipping_security_code),'') IS NULL THEN NULL WHEN NULLIF(TRIM(j.shipping_carrier),'') = 'shalom' OR NULLIF(TRIM(j.shipping_shalom_clave),'') IS NOT NULL THEN NULLIF(TRIM(j.shipping_security_code),'') WHEN NULLIF(TRIM(j.shipping_security_code),'') ~ '^[0-9]{4}$' THEN NULL ELSE NULLIF(TRIM(j.shipping_security_code),'') END AS exp_cvc, CASE WHEN NULLIF(TRIM(j.shipping_security_code),'') IS NULL THEN NULLIF(TRIM(j.shipping_shalom_clave),'') WHEN NULLIF(TRIM(j.shipping_carrier),'') = 'shalom' OR NULLIF(TRIM(j.shipping_shalom_clave),'') IS NOT NULL THEN NULLIF(TRIM(j.shipping_shalom_clave),'') WHEN NULLIF(TRIM(j.shipping_security_code),'') ~ '^[0-9]{4}$' THEN NULLIF(TRIM(j.shipping_security_code),'') ELSE NULL END AS exp_pin, s.courier_verification_code, s.pickup_pin FROM orders_journal j JOIN orders o ON o.sales_id = j."salesId" JOIN order_shipments s ON s.order_id = o.id ) x WHERE (x.exp_cvc IS NOT NULL AND x.courier_verification_code IS DISTINCT FROM x.exp_cvc) OR (x.exp_pin IS NOT NULL AND x.pickup_pin IS DISTINCT FROM x.exp_pin);
  IF v_count > 0 THEN
    RAISE EXCEPTION 'ORDERS_JOURNAL_CONTRACT: códigos courier (security/clave) ausentes en order_shipments (% filas)', v_count;
  END IF;
  SELECT count(*) INTO v_count FROM orders_journal j JOIN orders o ON o.sales_id = j."salesId" JOIN order_shipments s ON s.order_id = o.id WHERE NULLIF(TRIM(j.shipping_document_url),'') IS NOT NULL AND s.document_storage_key IS DISTINCT FROM NULLIF(TRIM(j.shipping_document_url),'');
  IF v_count > 0 THEN
    RAISE EXCEPTION 'ORDERS_JOURNAL_CONTRACT: orders_journal.shipping_document_url ausente en order_shipments.document_storage_key (data:/URL courier sin resolver) (% filas)', v_count;
  END IF;
  SELECT count(*) INTO v_count FROM orders_journal j JOIN orders o ON o.sales_id = j."salesId" JOIN order_shipments s ON s.order_id = o.id WHERE j.shipping_tracking_snapshot IS NOT NULL AND s.tracking_snapshot IS DISTINCT FROM j.shipping_tracking_snapshot;
  IF v_count > 0 THEN
    RAISE EXCEPTION 'ORDERS_JOURNAL_CONTRACT: orders_journal.shipping_tracking_snapshot ausente en order_shipments.tracking_snapshot (% filas)', v_count;
  END IF;
  SELECT count(*) INTO v_count FROM orders_journal j JOIN orders o ON o.sales_id = j."salesId" JOIN order_shipments s ON s.order_id = o.id WHERE NULLIF(TRIM(j.customer_address),'') IS NOT NULL AND s.destination->>'address' IS DISTINCT FROM NULLIF(TRIM(j.customer_address),'');
  IF v_count > 0 THEN
    RAISE EXCEPTION 'ORDERS_JOURNAL_CONTRACT: orders_journal.customer_address ausente en order_shipments.destination.address (% filas)', v_count;
  END IF;
  SELECT count(*) INTO v_count FROM orders_journal j JOIN orders o ON o.sales_id = j."salesId" JOIN order_shipments s ON s.order_id = o.id WHERE NULLIF(TRIM(j.delivery_address2_raw),'') IS NOT NULL AND s.destination->>'address2Raw' IS DISTINCT FROM NULLIF(TRIM(j.delivery_address2_raw),'');
  IF v_count > 0 THEN
    RAISE EXCEPTION 'ORDERS_JOURNAL_CONTRACT: orders_journal.delivery_address2_raw ausente en order_shipments.destination.address2Raw (% filas)', v_count;
  END IF;
  SELECT count(*) INTO v_count FROM orders_journal j JOIN orders o ON o.sales_id = j."salesId" JOIN order_shipments s ON s.order_id = o.id WHERE NULLIF(TRIM(j.customer_district),'') IS NOT NULL AND s.destination->>'district' IS DISTINCT FROM NULLIF(TRIM(j.customer_district),'');
  IF v_count > 0 THEN
    RAISE EXCEPTION 'ORDERS_JOURNAL_CONTRACT: orders_journal.customer_district ausente en order_shipments.destination.district (% filas)', v_count;
  END IF;
  SELECT count(*) INTO v_count FROM orders_journal j JOIN orders o ON o.sales_id = j."salesId" JOIN order_shipments s ON s.order_id = o.id WHERE NULLIF(TRIM(j.customer_province),'') IS NOT NULL AND s.destination->>'province' IS DISTINCT FROM NULLIF(TRIM(j.customer_province),'');
  IF v_count > 0 THEN
    RAISE EXCEPTION 'ORDERS_JOURNAL_CONTRACT: orders_journal.customer_province ausente en order_shipments.destination.province (% filas)', v_count;
  END IF;
  SELECT count(*) INTO v_count FROM orders_journal j JOIN orders o ON o.sales_id = j."salesId" JOIN order_shipments s ON s.order_id = o.id WHERE NULLIF(TRIM(j.delivery_region),'') IS NOT NULL AND s.destination->>'region' IS DISTINCT FROM NULLIF(TRIM(j.delivery_region),'');
  IF v_count > 0 THEN
    RAISE EXCEPTION 'ORDERS_JOURNAL_CONTRACT: orders_journal.delivery_region ausente en order_shipments.destination.region (% filas)', v_count;
  END IF;
  SELECT count(*) INTO v_count FROM orders_journal j JOIN orders o ON o.sales_id = j."salesId" JOIN order_shipments s ON s.order_id = o.id WHERE NULLIF(TRIM(j.delivery_zip),'') IS NOT NULL AND s.destination->>'zip' IS DISTINCT FROM NULLIF(TRIM(j.delivery_zip),'');
  IF v_count > 0 THEN
    RAISE EXCEPTION 'ORDERS_JOURNAL_CONTRACT: orders_journal.delivery_zip ausente en order_shipments.destination.zip (% filas)', v_count;
  END IF;
  SELECT count(*) INTO v_count FROM orders_journal j JOIN orders o ON o.sales_id = j."salesId" JOIN order_shipments s ON s.order_id = o.id WHERE (j.delivery_latitude IS NOT NULL AND (s.destination->'coords'->>'lat')::double precision IS DISTINCT FROM j.delivery_latitude::double precision) OR (j.delivery_longitude IS NOT NULL AND (s.destination->'coords'->>'lng')::double precision IS DISTINCT FROM j.delivery_longitude::double precision);
  IF v_count > 0 THEN
    RAISE EXCEPTION 'ORDERS_JOURNAL_CONTRACT: coords legadas ausentes en order_shipments.destination.coords (% filas)', v_count;
  END IF;
  SELECT count(*) INTO v_count FROM orders_journal j JOIN orders o ON o.sales_id = j."salesId" JOIN order_shipments s ON s.order_id = o.id WHERE NULLIF(TRIM(j.delivery_branch_id),'') IS NOT NULL AND s.destination->'branch'->>'id' IS DISTINCT FROM NULLIF(TRIM(j.delivery_branch_id),'');
  IF v_count > 0 THEN
    RAISE EXCEPTION 'ORDERS_JOURNAL_CONTRACT: orders_journal.delivery_branch_id ausente en order_shipments.destination.branch.id (% filas)', v_count;
  END IF;
  SELECT count(*) INTO v_count FROM orders_journal j JOIN orders o ON o.sales_id = j."salesId" JOIN order_shipments s ON s.order_id = o.id WHERE NULLIF(TRIM(j.delivery_branch_name),'') IS NOT NULL AND s.destination->'branch'->>'name' IS DISTINCT FROM NULLIF(TRIM(j.delivery_branch_name),'');
  IF v_count > 0 THEN
    RAISE EXCEPTION 'ORDERS_JOURNAL_CONTRACT: orders_journal.delivery_branch_name ausente en order_shipments.destination.branch.name (% filas)', v_count;
  END IF;
  SELECT count(*) INTO v_count FROM orders_journal j JOIN orders o ON o.sales_id = j."salesId" JOIN order_shipments s ON s.order_id = o.id WHERE NULLIF(TRIM(j.delivery_branch_address),'') IS NOT NULL AND s.destination->'branch'->>'address' IS DISTINCT FROM NULLIF(TRIM(j.delivery_branch_address),'');
  IF v_count > 0 THEN
    RAISE EXCEPTION 'ORDERS_JOURNAL_CONTRACT: orders_journal.delivery_branch_address ausente en order_shipments.destination.branch.address (% filas)', v_count;
  END IF;
  SELECT count(*) INTO v_count FROM orders_journal j JOIN orders o ON o.sales_id = j."salesId" JOIN order_shipments s ON s.order_id = o.id WHERE NULLIF(TRIM(j.delivery_branch_department),'') IS NOT NULL AND s.destination->'branch'->>'department' IS DISTINCT FROM NULLIF(TRIM(j.delivery_branch_department),'');
  IF v_count > 0 THEN
    RAISE EXCEPTION 'ORDERS_JOURNAL_CONTRACT: orders_journal.delivery_branch_department ausente en order_shipments.destination.branch.department (% filas)', v_count;
  END IF;
  SELECT count(*) INTO v_count FROM orders_journal j JOIN orders o ON o.sales_id = j."salesId" JOIN order_shipments s ON s.order_id = o.id WHERE j.delivery_branch_found IS NOT NULL AND (s.destination->'branch'->>'found')::boolean IS DISTINCT FROM j.delivery_branch_found;
  IF v_count > 0 THEN
    RAISE EXCEPTION 'ORDERS_JOURNAL_CONTRACT: orders_journal.delivery_branch_found ausente en order_shipments.destination.branch.found (% filas)', v_count;
  END IF;
  SELECT count(*) INTO v_count FROM orders_journal j JOIN orders o ON o.sales_id = j."salesId" JOIN order_shipments s ON s.order_id = o.id WHERE NULLIF(TRIM(j.quote_bulto),'') IS NOT NULL AND s.quote->>'bulto' IS DISTINCT FROM NULLIF(TRIM(j.quote_bulto),'');
  IF v_count > 0 THEN
    RAISE EXCEPTION 'ORDERS_JOURNAL_CONTRACT: orders_journal.quote_bulto ausente en order_shipments.quote.bulto (% filas)', v_count;
  END IF;
  SELECT count(*) INTO v_count FROM orders_journal j JOIN orders o ON o.sales_id = j."salesId" JOIN order_shipments s ON s.order_id = o.id WHERE NULLIF(TRIM(j.quote_zona),'') IS NOT NULL AND s.quote->>'zona' IS DISTINCT FROM NULLIF(TRIM(j.quote_zona),'');
  IF v_count > 0 THEN
    RAISE EXCEPTION 'ORDERS_JOURNAL_CONTRACT: orders_journal.quote_zona ausente en order_shipments.quote.zona (% filas)', v_count;
  END IF;
  SELECT count(*) INTO v_count FROM orders_journal j JOIN orders o ON o.sales_id = j."salesId" JOIN order_shipments s ON s.order_id = o.id WHERE NULLIF(TRIM(j.quote_tariff_pen),'') IS NOT NULL AND s.quote->>'tariffPen' IS DISTINCT FROM NULLIF(TRIM(j.quote_tariff_pen),'');
  IF v_count > 0 THEN
    RAISE EXCEPTION 'ORDERS_JOURNAL_CONTRACT: orders_journal.quote_tariff_pen ausente en order_shipments.quote.tariffPen (% filas)', v_count;
  END IF;
  SELECT count(*) INTO v_count FROM orders_journal j JOIN orders o ON o.sales_id = j."salesId" JOIN order_shipments s ON s.order_id = o.id WHERE NULLIF(TRIM(j.delivery_courier),'') IS NOT NULL AND s.quote->>'courier' IS DISTINCT FROM NULLIF(TRIM(j.delivery_courier),'');
  IF v_count > 0 THEN
    RAISE EXCEPTION 'ORDERS_JOURNAL_CONTRACT: orders_journal.delivery_courier ausente en order_shipments.quote.courier (% filas)', v_count;
  END IF;
  SELECT count(*) INTO v_count FROM orders_journal j JOIN orders o ON o.sales_id = j."salesId" JOIN order_shipments s ON s.order_id = o.id WHERE NULLIF(TRIM(j.customer_carrier_hint),'') IS NOT NULL AND s.quote->>'carrierHint' IS DISTINCT FROM NULLIF(TRIM(j.customer_carrier_hint),'');
  IF v_count > 0 THEN
    RAISE EXCEPTION 'ORDERS_JOURNAL_CONTRACT: orders_journal.customer_carrier_hint ausente en order_shipments.quote.carrierHint (% filas)', v_count;
  END IF;
  SELECT count(*) INTO v_count FROM orders_journal j JOIN orders o ON o.sales_id = j."salesId" JOIN order_shipments s ON s.order_id = o.id WHERE NULLIF(TRIM(j.delivery_choice_source),'') IS NOT NULL AND s.quote->>'choiceSource' IS DISTINCT FROM NULLIF(TRIM(j.delivery_choice_source),'');
  IF v_count > 0 THEN
    RAISE EXCEPTION 'ORDERS_JOURNAL_CONTRACT: orders_journal.delivery_choice_source ausente en order_shipments.quote.choiceSource (% filas)', v_count;
  END IF;
  SELECT count(*) INTO v_count FROM orders_journal j JOIN orders o ON o.sales_id = j."salesId" JOIN order_shipments s ON s.order_id = o.id WHERE (j.delivery_choice_conflict IS TRUE AND (s.quote->>'choiceConflict')::boolean IS DISTINCT FROM TRUE) OR (s.quote IS NOT NULL AND j.delivery_choice_conflict IS DISTINCT FROM (s.quote->>'choiceConflict')::boolean);
  IF v_count > 0 THEN
    RAISE EXCEPTION 'ORDERS_JOURNAL_CONTRACT: orders_journal.delivery_choice_conflict ausente en order_shipments.quote.choiceConflict (% filas)', v_count;
  END IF;
END
$contract_guard$;

-- DROP de las 44 columnas legadas §4.2 (solo después de que el DO block
-- anterior haya pasado; si algún guardia falla, la transacción aborta aquí
-- nunca se llega).
ALTER TABLE orders_journal
  DROP COLUMN customer_address,
  DROP COLUMN customer_district,
  DROP COLUMN customer_province,
  DROP COLUMN customer_carrier_hint,
  DROP COLUMN sales_channel,
  DROP COLUMN seller_name,
  DROP COLUMN fraud_hold,
  DROP COLUMN fraud_hold_reason,
  DROP COLUMN fraud_hold_by,
  DROP COLUMN fraud_hold_at,
  DROP COLUMN fraud_hold_released_by,
  DROP COLUMN fraud_hold_released_at,
  DROP COLUMN shipping_flow_state,
  DROP COLUMN shipping_tracking_snapshot,
  DROP COLUMN shipping_carrier,
  DROP COLUMN shipping_guide_number,
  DROP COLUMN shipping_dispatch_serial,
  DROP COLUMN shipping_dispatch_retry,
  DROP COLUMN shipping_security_code,
  DROP COLUMN shipping_document_url,
  DROP COLUMN shipping_emitted_at,
  DROP COLUMN shipping_emission_source,
  DROP COLUMN shipping_ose_id,
  DROP COLUMN shipping_shalom_clave,
  DROP COLUMN quote_bulto,
  DROP COLUMN quote_zona,
  DROP COLUMN quote_tariff_pen,
  DROP COLUMN delivery_mode,
  DROP COLUMN delivery_courier,
  DROP COLUMN delivery_branch_id,
  DROP COLUMN delivery_branch_name,
  DROP COLUMN delivery_branch_address,
  DROP COLUMN delivery_branch_department,
  DROP COLUMN delivery_choice_source,
  DROP COLUMN delivery_choice_conflict,
  DROP COLUMN delivery_branch_found,
  DROP COLUMN delivery_address2_raw,
  DROP COLUMN delivery_latitude,
  DROP COLUMN delivery_longitude,
  DROP COLUMN customer_instagram,
  DROP COLUMN delivery_zip,
  DROP COLUMN delivery_region,
  DROP COLUMN "responsibleName",
  DROP COLUMN "responsibleAt";

-- DB-09 (aditivo y trivial): índices de las FK hijos de orders_journal.
CREATE INDEX IF NOT EXISTS "OrderLine_orderJournalId_idx" ON "order_lines"("orderJournalId");
CREATE INDEX IF NOT EXISTS "ReconciliationAttempt_orderJournalId_idx" ON "reconciliation_attempts"("orderJournalId");
