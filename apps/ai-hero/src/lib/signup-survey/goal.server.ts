import { readDrovrListState } from '@/lib/subscriber-marketing/drovr-list-state'
import {
	drovrApiKeyForTenant,
	DROVR_SKILLS_COURSE_JOURNEY_ID,
} from '@/lib/subscriber-marketing/drovr-shadow-emitter'
import { resolveDrovrApiBaseUrl } from '@/lib/subscriber-marketing/drovr-unsubscribe-page'
import { goalInterestFact } from '@/lib/subscriber-marketing/survey-interest-facts'
import {
	signupSurveyGoalForwardingEnabled,
	recordInterestFacts,
} from '@/lib/subscriber-marketing/survey-interest-facts-live'

import { signupSurveyEnabled } from './enabled.server'
import { readSignupSurveyOwnership } from './request-state.server'

type Outcome =
	| 'recorded'
	| 'disabled'
	| 'not-configured'
	| 'waiting-for-proof'
	| 'stopped'
	| 'pending'
	| 'unknown'
	| 'ignored'
type Steps = {
	run: (id: string, work: () => Promise<Outcome>) => Promise<Outcome>
	sleep: (id: string, duration: string) => Promise<unknown>
}

// Provider state is not browser ownership. Check a separate, grant-bound
// proof before reading consent or attempting an idempotent fact write.
export async function recordSignupSurveyGoal(args: {
	rowId: string
	questionId: string
	answer: string
	createdAt: Date
	contactId: string
	formId: string
	sessionId?: string
	step: Steps
}) {
	// Old events never carried proof and must not be upgraded.
	if (!args.sessionId) return 'local-only-unverified'
	const sessionId = args.sessionId
	for (const [index, delay] of [null, '10s', '290s', '55m', '23h'].entries()) {
		if (delay) await args.step.sleep(`signup-consent-wait-${index}`, delay)
		const result = await args.step.run(
			`signup-consent-check-${index}`,
			async () => {
				if (
					!signupSurveyGoalForwardingEnabled() ||
					!(await signupSurveyEnabled())
				)
					return 'disabled'
				if ((await readSignupSurveyOwnership(sessionId)) !== args.contactId)
					return 'waiting-for-proof'
				const baseUrl = resolveDrovrApiBaseUrl({
					DROVR_API_BASE_URL: process.env.DROVR_API_BASE_URL,
					DROVR_SHADOW_INGEST_URL: process.env.DROVR_SHADOW_INGEST_URL,
				})
				const apiKey = drovrApiKeyForTenant('org-aihero')
				if (!baseUrl || !apiKey) return 'not-configured'
				const config = { baseUrl, apiKey }
				const state = await readDrovrListState(
					{ contactId: args.contactId },
					config,
				)
				if (
					state?.state === 'stopped' ||
					// The goal can shape Skills campaign audiences, not unrelated journeys.
					state?.stops.some(
						({ scope }) =>
							scope === 'all' || scope === DROVR_SKILLS_COURSE_JOURNEY_ID,
					)
				)
					return 'stopped'
				const form = state?.forms.find(({ formId }) => formId === args.formId)
				if (form?.state === 'unconfirmed') return 'pending'
				if (form?.state !== 'confirmed') return 'unknown'
				const fact = goalInterestFact({ ...args, id: args.rowId })
				if (!fact) return 'ignored'
				// A consent read can outlast rollback. Recheck at the write boundary.
				if (
					!signupSurveyGoalForwardingEnabled() ||
					!(await signupSurveyEnabled())
				)
					return 'disabled'
				await recordInterestFacts({ facts: [fact], config, firstWins: true })
				return 'recorded'
			},
		)
		if (
			result !== 'pending' &&
			result !== 'unknown' &&
			result !== 'waiting-for-proof'
		)
			return result
	}
	return 'local-only-proof-or-consent-timeout'
}
