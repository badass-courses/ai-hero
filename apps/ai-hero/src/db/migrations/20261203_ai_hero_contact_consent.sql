-- Additive consent-basis ledger (stale-state ruling 3n3ql6tzzof5s, PR #845).
-- Apply via a reviewed PlanetScale schema deploy request BEFORE any
-- `contact-state-init-from-file --consent purchase --allow-write`.
-- Nothing reads this table except states whose lastEventId ends `:purchase`,
-- so merging the code first changes no existing path. No rows are implied.
CREATE TABLE IF NOT EXISTS `AI_ContactConsent` (
  `id` varchar(255) NOT NULL,
  `contactId` varchar(255) NOT NULL,
  `basis` varchar(32) NOT NULL,
  `source` varchar(32) NOT NULL,
  `productId` varchar(191) NOT NULL,
  `purchaseId` varchar(191) NOT NULL,
  `bulkPurchaseId` varchar(191) NULL,
  `purchasedAt` timestamp(3) NOT NULL,
  `userId` varchar(191) NOT NULL,
  `email` varchar(255) NOT NULL,
  `stateEventId` varchar(255) NOT NULL,
  `recordedAt` timestamp(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `ContactConsent_contactId_uq` (`contactId`),
  KEY `ContactConsent_stateEventId_idx` (`stateEventId`),
  KEY `ContactConsent_userId_idx` (`userId`)
) ENGINE=InnoDB;
