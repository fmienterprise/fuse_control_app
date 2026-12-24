-- CreateTable
CREATE TABLE "orders" (
    "id" UUID NOT NULL,
    "sales_id" TEXT NOT NULL,
    "shopify_order_id" TEXT,
    "order_number" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "channel" TEXT NOT NULL,
    "document_type_id" INTEGER NOT NULL,
    "bsale_document_id" INTEGER,
    "bsale_serial_number" TEXT,
    "seller_id" INTEGER,
    "state" TEXT NOT NULL,
    "gross_total_pen" DECIMAL(12,2) NOT NULL,
    "shipping_service_variant_id" INTEGER,
    "customer_name" TEXT NOT NULL,
    "customer_doc_type" TEXT,
    "customer_doc_number" TEXT,
    "customer_phone" TEXT,
    "sales_channel" TEXT,
    "customer_social_handle" TEXT,
    "is_fraud_held" BOOLEAN NOT NULL DEFAULT false,
    "fraud_hold_meta" JSONB,
    "error_code" TEXT,
    "review_context" JSONB,
    "paid_at" TIMESTAMPTZ NOT NULL,
    "source_created_at" TIMESTAMPTZ,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "orders_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "order_shipments" (
    "id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "flow_state" TEXT,
    "delivery_mode" TEXT,
    "carrier" TEXT,
    "guide_number" TEXT,
    "courier_verification_code" TEXT,
    "pickup_pin" TEXT,
    "courier_ose_id" TEXT,
    "emission_source" TEXT,
    "emitted_at" TIMESTAMPTZ,
    "document_storage_key" TEXT,
    "document_sha256" TEXT,
    "dispatch_serial" TEXT,
    "dispatch_retry" BOOLEAN,
    "prepared_by" TEXT,
    "prepared_at" TIMESTAMPTZ,
    "destination" JSONB,
    "quote" JSONB,
    "tracking_snapshot" JSONB,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "order_shipments_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "orders_sales_id_key" ON "orders"("sales_id");

-- CreateIndex
CREATE UNIQUE INDEX "orders_shopify_order_id_key" ON "orders"("shopify_order_id");

-- CreateIndex
CREATE INDEX "orders_order_number_idx" ON "orders"("order_number");

-- CreateIndex
CREATE INDEX "orders_state_idx" ON "orders"("state");

-- CreateIndex
CREATE UNIQUE INDEX "order_shipments_order_id_key" ON "order_shipments"("order_id");

-- AddForeignKey
ALTER TABLE "order_shipments" ADD CONSTRAINT "order_shipments_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

