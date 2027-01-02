CREATE TABLE `AI_BroadcastArchive` (
  `id` varchar(255) NOT NULL PRIMARY KEY,
  `origin` enum('kit','drovr') NOT NULL,
  `providerId` varchar(255) NOT NULL,
  `subject` longtext NOT NULL,
  `preview` longtext NOT NULL,
  `body` longtext NOT NULL,
  `sender` json NOT NULL,
  `sentAt` bigint NOT NULL COMMENT 'Unix milliseconds',
  `results` json NOT NULL COMMENT 'Totals and asOf only',
  `importId` varchar(64) NOT NULL,
  KEY `archiveTimeline` (`sentAt`, `id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;
