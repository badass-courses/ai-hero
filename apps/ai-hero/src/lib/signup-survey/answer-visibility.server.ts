import { questionResponse } from '@/db/schema'
import { ne } from 'drizzle-orm'
import { QueryBuilder } from 'drizzle-orm/mysql-core'

import { SIGNUP_SURVEY_ID } from './contract'

export const excludeInlineSignupSurveyResponses = () =>
	ne(questionResponse.surveyId, SIGNUP_SURVEY_ID)

// The shared survey provider aggregates some views without a surveyId filter.
// Pass it a filtered source before it computes counts or paginates responses.
export function responsesForRegisteredSurveyAnalytics() {
	return new QueryBuilder()
		.select()
		.from(questionResponse)
		.where(excludeInlineSignupSurveyResponses())
		.as('registered_survey_responses')
}
