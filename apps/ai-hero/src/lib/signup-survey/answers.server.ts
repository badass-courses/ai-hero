import { db } from '@/db/client'
import { contact, questionResponse } from '@/db/schema'
import { isMysqlDuplicateEntryError } from '@/lib/mysql-primary-key-retry'
import { GOAL_QUESTION_ID } from '@/lib/subscriber-marketing/survey-interest-facts'
import { scheduleGoalInterestFact } from '@/lib/subscriber-marketing/survey-interest-facts-live'
import { log } from '@/server/logger'
import { and, eq, sql } from 'drizzle-orm'

import {
	SIGNUP_SURVEY_ID,
	signupSurveyRole,
	type SignupSurveyAnswer,
} from './contract'
import { signupSurveyAnswerId, type SignupSurveyGrant } from './token'

const questionIds = {
	1: 'signup-survey-problem',
	2: 'signup-survey-why-now',
	3: 'signup-survey-unlock',
} as const

export async function attachSignupSurveyContact(
	sessionId: string,
	verifiedContactId: string,
) {
	await db
		.update(questionResponse)
		.set({
			fields: sql`JSON_SET(${questionResponse.fields}, '$.verifiedContactId', ${verifiedContactId})`,
		})
		.where(
			and(
				eq(questionResponse.surveyId, SIGNUP_SURVEY_ID),
				eq(questionResponse.surveySessionId, sessionId),
			),
		)
}

export async function saveSignupSurveyAnswer(
	grant: SignupSurveyGrant,
	contactId: string | undefined,
	event: SignupSurveyAnswer,
	verifiedContactId?: string,
) {
	const owner =
		grant.source === 'drovr' && contactId
			? await db.query.contact.findFirst({
					where: eq(contact.id, contactId),
					columns: { email: true },
				})
			: undefined

	const id = signupSurveyAnswerId(grant.sessionId, event.step)
	const questionId = questionIds[event.step]
	const createdAt = new Date(Math.floor(Date.now() / 1000) * 1000)
	const answer = 'text' in event ? event.text : event.role
	const fields = event.step === 1 ? { answer, role: event.role } : { answer }
	// An inbox address entered at signup is not proof of ownership. Keep raw
	// answers in a session cohort, not in any contact's answer history.
	const respondentKey = `signup-session:${grant.sessionId}`
	const surveyId = SIGNUP_SURVEY_ID
	let saved = { fields, createdAt }
	let outcome: 'inserted' | 'duplicate' = 'inserted'

	try {
		await db.insert(questionResponse).values({
			id,
			surveyId,
			questionId,
			respondentKey,
			surveySessionId: grant.sessionId,
			fields: { ...fields, ...(verifiedContactId && { verifiedContactId }) },
			createdAt,
			updatedAt: createdAt,
		})
	} catch (error) {
		if (!isMysqlDuplicateEntryError(error)) throw error
		// Read the winner, not the retry's payload. The primary key serializes
		// concurrent taps; an ambiguous HTTP failure can retry the fact enqueue.
		const existing = await db.query.questionResponse.findFirst({
			where: and(
				eq(questionResponse.id, id),
				eq(questionResponse.surveyId, surveyId),
			),
			columns: {
				surveyId: true,
				respondentKey: true,
				fields: true,
				createdAt: true,
			},
		})
		if (
			existing?.surveyId !== surveyId ||
			existing.respondentKey !== respondentKey ||
			!existing.fields
		)
			throw error
		const role = signupSurveyRole.safeParse(existing.fields.role)
		if (event.step === 1 && role.success && existing.createdAt) {
			saved = {
				fields: { answer: role.data, role: role.data },
				createdAt: existing.createdAt,
			}
		} else {
			return 'duplicate'
		}
		outcome = 'duplicate'
	}

	const role = signupSurveyRole.safeParse(saved.fields.role)
	if (grant.source === 'drovr' && owner && event.step === 1 && role.success) {
		scheduleGoalInterestFact(
			{
				id,
				questionId: GOAL_QUESTION_ID,
				answer: role.data,
				createdAt: saved.createdAt,
				email: owner.email,
			},
			log,
			{
				contactId: grant.contactId,
				formId: grant.formId,
				sessionId: grant.sessionId,
			},
		)
	}
	return outcome
}
