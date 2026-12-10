import { db } from '@/db/client'
import { contact, questionResponse } from '@/db/schema'
import { isMysqlDuplicateEntryError } from '@/lib/mysql-primary-key-retry'
import { GOAL_QUESTION_ID } from '@/lib/subscriber-marketing/survey-interest-facts'
import {
	type enqueueGoalInterestFact,
	scheduleGoalInterestFact,
	signupSurveyGoalForwardingEnabled,
} from '@/lib/subscriber-marketing/survey-interest-facts-live'
import { log } from '@/server/logger'
import { and, eq, sql } from 'drizzle-orm'

import {
	SIGNUP_SURVEY_ID,
	type SignupSurveyStep,
	signupSurveyRole,
	type SignupSurveyAnswer,
} from './contract'
import { signupSurveyAnswerId, type SignupSurveyGrant } from './token'

const questionIds = {
	1: 'signup-survey-problem',
	2: 'signup-survey-why-now',
	3: 'signup-survey-unlock',
} as const

export async function hasSignupSurveyAnswer(
	sessionId: string,
	step: SignupSurveyStep,
) {
	return Boolean(
		await db.query.questionResponse.findFirst({
			where: and(
				eq(questionResponse.id, signupSurveyAnswerId(sessionId, step)),
				eq(questionResponse.surveyId, SIGNUP_SURVEY_ID),
				eq(questionResponse.surveySessionId, sessionId),
			),
			columns: { id: true },
		}),
	)
}

export async function attachSignupSurveyContact(
	sessionId: string,
	verifiedContactId: string,
	formId?: string,
	dispatchGoal:
		| typeof scheduleGoalInterestFact
		| typeof enqueueGoalInterestFact = scheduleGoalInterestFact,
	link?: { step: SignupSurveyStep; placement: SignupSurveyGrant['placement'] },
) {
	const update = await db
		.update(questionResponse)
		.set({
			fields: sql`JSON_SET(${questionResponse.fields}, '$.verifiedContactId', ${verifiedContactId})`,
		})
		.where(
			and(
				eq(questionResponse.surveyId, SIGNUP_SURVEY_ID),
				eq(questionResponse.surveySessionId, sessionId),
				sql`NOT (JSON_UNQUOTE(JSON_EXTRACT(${questionResponse.fields}, '$.verifiedContactId')) <=> ${verifiedContactId})`,
			),
		)
	const rows = affectedRows(update)
	if (link && rows > 0)
		await log
			.info('signup-survey.link.attached', {
				...link,
				contactId: verifiedContactId,
				rows,
			})
			.catch(() => undefined)

	// The answer insert and proof can race. Both paths call this after
	// their write; whichever finishes last can now see the proven Q1.
	if (!formId || !signupSurveyGoalForwardingEnabled()) return
	const id = signupSurveyAnswerId(sessionId, 1)
	const row = await db.query.questionResponse.findFirst({
		where: and(
			eq(questionResponse.id, id),
			eq(questionResponse.surveyId, SIGNUP_SURVEY_ID),
			eq(questionResponse.surveySessionId, sessionId),
		),
		columns: { fields: true, createdAt: true },
	})
	const role = signupSurveyRole.safeParse(row?.fields?.role)
	if (!role.success || !row?.createdAt) return
	const owner = await db.query.contact.findFirst({
		where: eq(contact.id, verifiedContactId),
		columns: { email: true },
	})
	if (!owner) return
	await dispatchGoal(
		{
			id,
			questionId: GOAL_QUESTION_ID,
			answer: role.data,
			createdAt: row.createdAt,
			email: owner.email,
		},
		log,
		{ contactId: verifiedContactId, formId, sessionId },
	)
}

// mysql2 returns [ResultSetHeader, fields]; the PlanetScale HTTP driver
// and our wrapped TCP client expose rowsAffected on the result itself.
function affectedRows(result: unknown): number {
	if (!result || typeof result !== 'object') return 0
	if ('rowsAffected' in result && typeof result.rowsAffected === 'number') {
		return result.rowsAffected
	}
	const header: unknown = Array.isArray(result) ? result[0] : undefined
	return header &&
		typeof header === 'object' &&
		'affectedRows' in header &&
		typeof header.affectedRows === 'number'
		? header.affectedRows
		: 0
}

export async function saveSignupSurveyAnswer(
	grant: SignupSurveyGrant,
	event: SignupSurveyAnswer,
	verifiedContactId?: string,
) {
	const id = signupSurveyAnswerId(grant.sessionId, event.step)
	const questionId = questionIds[event.step]
	const createdAt = new Date(Math.floor(Date.now() / 1000) * 1000)
	const answer = 'text' in event ? event.text : event.role
	const fields = event.step === 1 ? { answer, role: event.role } : { answer }
	// An inbox address entered at signup is not proof of ownership. Keep raw
	// answers in a session cohort, not in any contact's answer history.
	const respondentKey = `signup-session:${grant.sessionId}`
	const surveyId = SIGNUP_SURVEY_ID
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
		// Confirm the existing row belongs to this session before acknowledging
		// a retry. A later proof attachment reads the stored answer, not the retry.
		const existing = await db.query.questionResponse.findFirst({
			where: and(
				eq(questionResponse.id, id),
				eq(questionResponse.surveyId, surveyId),
			),
			columns: {
				surveyId: true,
				respondentKey: true,
				fields: true,
			},
		})
		if (
			existing?.surveyId !== surveyId ||
			existing.respondentKey !== respondentKey ||
			!existing.fields
		)
			throw error
		return 'duplicate'
	}
	return 'inserted'
}
