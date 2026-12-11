-- Additive exact-money schema for paid EUR invoices (course-builder #1330).
-- Applied to PlanetScale main as deploy request #54 on 2026-12-02.
--
-- Adds five nullable AI_Purchase columns, two non-unique AI_Purchase indexes,
-- and a new AI_StripeRefund table. Names and types match the #1330
-- adapter-drizzle schema (packages/adapter-drizzle/src/lib/mysql/schemas/
-- commerce/purchase.ts and stripe-refund.ts) rendered by `drizzle-kit generate`
-- with the AI_ table prefix. Drizzle does not prefix index names.
--
-- Apply this BEFORE bumping @coursebuilder/adapter-drizzle to a release that
-- includes #1330. The new adapter selects these columns on every purchase
-- read; today's adapter does not select them, so applying first is safe.
--
-- No backfill. AI_Purchase.totalAmount, AI_MerchantCharge and every other
-- object are unchanged. Apply through one reviewed PlanetScale deploy request.
--
-- Each ALTER is wrapped in an information_schema existence check so a rerun
-- no-ops. The plain equivalent of each guard is the ALTER TABLE string in it.

-- AI_Purchase.buyerMoney
SET @ddl_purchase_buyer_money = (
  SELECT IF(
    EXISTS (
      SELECT 1
      FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE()
        AND TABLE_NAME = 'AI_Purchase'
        AND COLUMN_NAME = 'buyerMoney'
    ),
    'SELECT ''AI_Purchase.buyerMoney already exists'' AS skipped',
    'ALTER TABLE `AI_Purchase` ADD COLUMN `buyerMoney` json NULL'
  )
);
PREPARE stmt FROM @ddl_purchase_buyer_money;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- AI_Purchase.settledValuation
SET @ddl_purchase_settled_valuation = (
  SELECT IF(
    EXISTS (
      SELECT 1
      FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE()
        AND TABLE_NAME = 'AI_Purchase'
        AND COLUMN_NAME = 'settledValuation'
    ),
    'SELECT ''AI_Purchase.settledValuation already exists'' AS skipped',
    'ALTER TABLE `AI_Purchase` ADD COLUMN `settledValuation` json NULL'
  )
);
PREPARE stmt FROM @ddl_purchase_settled_valuation;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- AI_Purchase.saleLine
SET @ddl_purchase_sale_line = (
  SELECT IF(
    EXISTS (
      SELECT 1
      FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE()
        AND TABLE_NAME = 'AI_Purchase'
        AND COLUMN_NAME = 'saleLine'
    ),
    'SELECT ''AI_Purchase.saleLine already exists'' AS skipped',
    'ALTER TABLE `AI_Purchase` ADD COLUMN `saleLine` json NULL'
  )
);
PREPARE stmt FROM @ddl_purchase_sale_line;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- AI_Purchase.stripeInvoiceId
SET @ddl_purchase_stripe_invoice_id = (
  SELECT IF(
    EXISTS (
      SELECT 1
      FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE()
        AND TABLE_NAME = 'AI_Purchase'
        AND COLUMN_NAME = 'stripeInvoiceId'
    ),
    'SELECT ''AI_Purchase.stripeInvoiceId already exists'' AS skipped',
    'ALTER TABLE `AI_Purchase` ADD COLUMN `stripeInvoiceId` varchar(191) NULL'
  )
);
PREPARE stmt FROM @ddl_purchase_stripe_invoice_id;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- AI_Purchase.stripeChargeId
SET @ddl_purchase_stripe_charge_id = (
  SELECT IF(
    EXISTS (
      SELECT 1
      FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE()
        AND TABLE_NAME = 'AI_Purchase'
        AND COLUMN_NAME = 'stripeChargeId'
    ),
    'SELECT ''AI_Purchase.stripeChargeId already exists'' AS skipped',
    'ALTER TABLE `AI_Purchase` ADD COLUMN `stripeChargeId` varchar(191) NULL'
  )
);
PREPARE stmt FROM @ddl_purchase_stripe_charge_id;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- AI_Purchase (stripeInvoiceId)
SET @ddl_purchase_stripe_invoice_idx = (
  SELECT IF(
    EXISTS (
      SELECT 1
      FROM information_schema.STATISTICS
      WHERE TABLE_SCHEMA = DATABASE()
        AND TABLE_NAME = 'AI_Purchase'
        AND INDEX_NAME = 'idx_Purchase_on_stripeInvoiceId'
    ),
    'SELECT ''idx_Purchase_on_stripeInvoiceId already exists'' AS skipped',
    'ALTER TABLE `AI_Purchase` ADD INDEX `idx_Purchase_on_stripeInvoiceId` (`stripeInvoiceId`)'
  )
);
PREPARE stmt FROM @ddl_purchase_stripe_invoice_idx;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- AI_Purchase (stripeChargeId)
SET @ddl_purchase_stripe_charge_idx = (
  SELECT IF(
    EXISTS (
      SELECT 1
      FROM information_schema.STATISTICS
      WHERE TABLE_SCHEMA = DATABASE()
        AND TABLE_NAME = 'AI_Purchase'
        AND INDEX_NAME = 'idx_Purchase_on_stripeChargeId'
    ),
    'SELECT ''idx_Purchase_on_stripeChargeId already exists'' AS skipped',
    'ALTER TABLE `AI_Purchase` ADD INDEX `idx_Purchase_on_stripeChargeId` (`stripeChargeId`)'
  )
);
PREPARE stmt FROM @ddl_purchase_stripe_charge_idx;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- AI_StripeRefund: one row per Stripe refund ID, with its own native and USD
-- amounts. IF NOT EXISTS makes a rerun a no-op.
CREATE TABLE IF NOT EXISTS `AI_StripeRefund` (
  `stripeRefundId` varchar(191) NOT NULL,
  `stripeChargeId` varchar(191) NOT NULL,
  `buyerMoney` json NOT NULL,
  `settledValuation` json NULL,
  PRIMARY KEY (`stripeRefundId`),
  KEY `idx_StripeRefund_on_stripeChargeId` (`stripeChargeId`)
) ENGINE=InnoDB;
