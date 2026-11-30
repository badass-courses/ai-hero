-- Test database only. Matched to production's reader-role SHOW CREATE TABLE.
CREATE TABLE `AI_QuestionResponse` (
  `id` varchar(255) NOT NULL,
  `surveyId` varchar(255) NOT NULL,
  `questionId` varchar(255) NOT NULL,
  `respondentKey` varchar(255) DEFAULT NULL,
  `surveySessionId` varchar(255) DEFAULT NULL,
  `userId` varchar(255) DEFAULT NULL,
  `emailListSubscriberId` varchar(255) DEFAULT NULL,
  `fields` json DEFAULT (_utf8mb4'{}'),
  `createdAt` timestamp(3) NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` timestamp(3) NULL DEFAULT CURRENT_TIMESTAMP(3),
  `deletedAt` timestamp(3) NULL DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `survey_question_respondent_unique` (`surveyId`,`questionId`,`respondentKey`),
  KEY `surveyId_idx` (`surveyId`),
  KEY `questionId_idx` (`questionId`),
  KEY `userId_idx` (`userId`),
  KEY `emailListSubscriberId_idx` (`emailListSubscriberId`),
  KEY `survey_subscriber_idx` (`surveyId`,`emailListSubscriberId`),
  KEY `respondent_key_idx` (`respondentKey`),
  KEY `survey_session_id_idx` (`surveySessionId`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
