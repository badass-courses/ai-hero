import { db } from '@/db'
import { contentResource, contentResourceResource, users } from '@/db/schema'
import { responsesForRegisteredSurveyAnalytics } from '@/lib/signup-survey/answer-visibility.server'

import { createSurveyProvider } from '@coursebuilder/analytics/providers/survey'

const provider = createSurveyProvider(db, {
	contentResource,
	contentResourceResource,
	questionResponse: responsesForRegisteredSurveyAnalytics(),
	users,
})

export const {
	getSurveySummary,
	getSurveyList,
	getSurveyResponsesByDay,
	getSurveyQuestionBreakdown,
	getSurveyResponses,
} = provider
export default provider
