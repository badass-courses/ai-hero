import { after } from 'next/server'

import {
	INTEREST_FACT_REQUESTED_EVENT,
	type InterestFactRequested,
} from '@/inngest/events/interest-fact'

import {
	normalizeResolveEmail,
	resolveDrovrContacts,
} from './drovr-purchase-resolve'
import {
	goalInterestFact,
	type ScopeInterestFact,
	type SurveyInterestFact,
} from './survey-interest-facts'

export type GoalAnswerSaved = {
	id: string
	questionId: string
	answer: string
	createdAt: Date
	email: string | null
}
type Logger = { info(event: string, data: Record<string, unknown>): unknown }

/** Never expose provider errors: bodies and messages can contain customer data. */
async function logFailure(logger: Logger, rowId: string, reason: string) {
	try {
		await logger.info('survey.interest_fact.failed', { rowId, reason })
	} catch {
		/* logging cannot fail the survey */
	}
}

const MAX_INTEREST_FACTS_PER_BATCH = 500

// A survey rollout must not opt the reader into campaign segmentation.
export const signupSurveyGoalForwardingEnabled = () =>
	process.env.AIH_DROVR_SIGNUP_SURVEY_GOALS_ENABLED === 'true' &&
	drovrSurveyInterestFactsEnabled()

export const drovrSurveyInterestFactsEnabled = () =>
	process.env.AIH_DROVR_SURVEY_INTEREST_FACTS_ENABLED === 'true'

export async function recordInterestFacts(args: {
	facts: readonly (
		| SurveyInterestFact
		| {
				contactId: string
				at: string
				kind: string
				role: string
				sourceId: string
		  }
	)[]
	config: { baseUrl: string; apiKey: string }
	fetcher?: typeof fetch
	/** A conflict on one of these source ids means drovr already holds the
	 * first fact for it, which stands; anything else is still refused. */
	firstWins?: boolean
}) {
	if (
		args.facts.length === 0 ||
		args.facts.length > MAX_INTEREST_FACTS_PER_BATCH
	)
		throw new Error('invalid-fact-batch-size')
	const response = await (args.fetcher ?? fetch)(
		`${args.config.baseUrl.replace(/\/+$/, '')}/record_interest_facts`,
		{
			method: 'POST',
			headers: {
				authorization: `Bearer ${args.config.apiKey}`,
				'content-type': 'application/json',
				accept: 'application/json',
			},
			body: JSON.stringify({
				tenantId: 'org-aihero',
				campaignId: 'contact-segments',
				facts: args.facts,
			}),
			signal: AbortSignal.timeout(10_000),
		},
	)
	if (!response.ok) throw new Error('interest-fact-http-failed')
	const body: unknown = await response.json()
	if (
		!body ||
		typeof body !== 'object' ||
		!('inserted' in body) ||
		!('duplicates' in body) ||
		!('conflicts' in body) ||
		typeof body.inserted !== 'number' ||
		typeof body.duplicates !== 'number' ||
		!Array.isArray(body.conflicts) ||
		(body.conflicts.length > 0 &&
			(!args.firstWins ||
				!body.conflicts.every((id) =>
					args.facts.some((fact) => fact.sourceId === id),
				))) ||
		body.inserted + body.duplicates + body.conflicts.length !==
			args.facts.length
	) {
		throw new Error('interest-fact-not-acknowledged')
	}
	return {
		inserted: body.inserted,
		duplicates: body.duplicates,
		conflicts: body.conflicts.length,
	}
}

export async function recordScopeInterestFactBatches(args: {
	facts: readonly ScopeInterestFact[]
	config: { baseUrl: string; apiKey: string }
	fetcher?: typeof fetch
}) {
	const readback = { batches: 0, inserted: 0, duplicates: 0, conflicts: 0 }
	for (
		let start = 0;
		start < args.facts.length;
		start += MAX_INTEREST_FACTS_PER_BATCH
	) {
		const facts = args.facts.slice(start, start + MAX_INTEREST_FACTS_PER_BATCH)
		try {
			const ack = await recordInterestFacts({ ...args, facts, firstWins: true })
			readback.batches++
			readback.inserted += ack.inserted
			readback.duplicates += ack.duplicates
			readback.conflicts += ack.conflicts
		} catch {
			// The failed batch may have landed. Only report acknowledged counts.
			return { ...readback, failedBatch: readback.batches + 1 }
		}
	}
	return { ...readback, failedBatch: null }
}

/** Records one saved survey goal answer in drovr. Transport failures throw so
 * the Inngest step retries; the fact's immutable sourceId makes a retry or a
 * repeated event a duplicate on drovr's side. */
export async function recordGoalInterestFact(args: {
	row: GoalAnswerSaved
	config: { baseUrl: string; apiKey: string }
	fetcher?: typeof fetch
}): Promise<'recorded' | 'missing-email' | 'unresolved' | 'ignored'> {
	if (!goalInterestFact({ ...args.row, contactId: 'validation-only' }))
		return 'ignored'
	if (!args.row.email) return 'missing-email'
	const resolutions = await resolveDrovrContacts({
		emails: [args.row.email],
		config: args.config,
		fetcher: args.fetcher,
	})
	const resolution = resolutions.get(normalizeResolveEmail(args.row.email))
	if (resolution?.status !== 'resolved') return 'unresolved'
	const fact = goalInterestFact({
		...args.row,
		contactId: resolution.contactId,
	})
	if (!fact) return 'ignored'
	await recordInterestFacts({
		facts: [fact],
		config: args.config,
		fetcher: args.fetcher,
	})
	return 'recorded'
}

type SignupDoi = NonNullable<
	InterestFactRequested['data']['survey']
>['signupDoi']

function goalEvent(
	row: GoalAnswerSaved,
	logger: Logger,
	signupDoi?: SignupDoi,
) {
	if (
		!(signupDoi
			? signupSurveyGoalForwardingEnabled()
			: drovrSurveyInterestFactsEnabled())
	)
		return
	if (!goalInterestFact({ ...row, contactId: 'validation-only' })) return
	if (!row.email) {
		void logFailure(logger, row.id, 'missing-email')
		return
	}
	return {
		id: `${signupDoi ? 'signup-survey-goal-fact' : 'survey-goal-fact'}:${row.id}`,
		name: INTEREST_FACT_REQUESTED_EVENT,
		data: {
			email: row.email.trim(),
			fieldKey: `${signupDoi ? 'signup_survey_goal' : 'survey_goal'}:${row.id}`,
			expressedAt: row.createdAt.toISOString(),
			via: 'survey',
			survey: {
				rowId: row.id,
				questionId: row.questionId,
				answer: row.answer,
				...(signupDoi && { signupDoi }),
			},
		},
	} as const
}

async function sendGoalEvent(
	event: NonNullable<ReturnType<typeof goalEvent>>,
	logger: Logger,
) {
	try {
		const { inngest } = await import('@/inngest/inngest.server')
		await inngest.send(event)
	} catch {
		await logFailure(logger, event.data.survey.rowId, 'enqueue-failed')
	}
}

// Use this from a task that Next is already keeping alive after the response.
export async function enqueueGoalInterestFact(
	row: GoalAnswerSaved,
	logger: Logger,
	signupDoi?: SignupDoi,
) {
	try {
		const event = goalEvent(row, logger, signupDoi)
		if (event) await sendGoalEvent(event, logger)
	} catch {
		await logFailure(logger, row.id, 'enqueue-failed')
	}
}

// Request-path callers keep the enqueue off the response path.
export function scheduleGoalInterestFact(
	row: GoalAnswerSaved,
	logger: Logger,
	signupDoi?: SignupDoi,
) {
	try {
		const event = goalEvent(row, logger, signupDoi)
		if (event) after(() => sendGoalEvent(event, logger))
	} catch {
		void logFailure(logger, row.id, 'schedule-failed')
	}
}
