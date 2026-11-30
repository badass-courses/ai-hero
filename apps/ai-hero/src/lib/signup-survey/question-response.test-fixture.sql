-- Test database only. This shared Course Builder table predates the app's
-- checked-in SQL migrations. Matched against the Drizzle schema and the
-- production reader's DESCRIBE AI_QuestionResponse (no data read).
CREATE TABLE `AI_QuestionResponse` (
  `id` varchar(255) NOT NULL PRIMARY KEY,
  `surveyId` varchar(255) NOT NULL,
  `questionId` varchar(255) NOT NULL,
  `respondentKey` varchar(255) DEFAULT NULL,
  `surveySessionId` varchar(255) DEFAULT NULL,
  `userId` varchar(255) DEFAULT NULL,
  `emailListSubscriberId` varchar(255) DEFAULT NULL,
  `fields` json DEFAULT (JSON_OBJECT()),
  `createdAt` timestamp(3) DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` timestamp(3) DEFAULT CURRENT_TIMESTAMP(3),
  `deletedAt` timestamp(3) NULL DEFAULT NULL,
  INDEX (`surveyId`), INDEX (`questionId`), INDEX (`respondentKey`),
  INDEX (`surveySessionId`), INDEX (`userId`), INDEX (`emailListSubscriberId`)
);
