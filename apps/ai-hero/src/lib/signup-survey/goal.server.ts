import { readDrovrListState } from '@/lib/subscriber-marketing/drovr-list-state'
import {
	drovrApiKeyForTenant,
	DROVR_SKILLS_COURSE_JOURNEY_ID,
} from '@/lib/subscriber-marketing/drovr-shadow-emitter'
import { resolveDrovrApiBaseUrl } from '@/lib/subscriber-marketing/drovr-unsubscribe-page'
import { goalInterestFact } from '@/lib/subscriber-marketing/survey-interest-facts'
import {
	drovrSurveyInterestFactsEnabled,
	recordInterestFacts,
} from '@/lib/subscriber-marketing/survey-interest-facts-live'

import { signupSurveyEnabled } from './enabled.server'

type Outcome =
	| 'recorded'
	| 'disabled'
	| 'not-configured'
	| 'already-confirmed'
	| 'stopped'
	| 'pending'
	| 'unknown'
	| 'ignored'
type Steps = {
	run: (id: string, work: () => Promise<Outcome>) => Promise<Outcome>
	sleep: (id: string, duration: string) => Promise<unknown>
}

// A previously confirmed address is not proof the current visitor owns it.
// Require observed pending on this form before accepting confirmed. Unknown
// or still pending is normal, not a retriable Inngest error. A fact POST
// failure still throws; the source ID makes a transport retry idempotent.
export async function recordSignupSurveyGoal(args: {
	rowId: string
	questionId: string
	answer: string
	createdAt: Date
	contactId: string
	formId: string
	step: Steps
}) {
	let sawPending = false
	for (const [index, delay] of [null, '10s', '5m', '1h', '23h'].entries()) {
		if (delay) await args.step.sleep(`signup-consent-wait-${index}`, delay)
		const result = await args.step.run(
			`signup-consent-check-${index}`,
			async () => {
				if (
					!drovrSurveyInterestFactsEnabled() ||
					!(await signupSurveyEnabled())
				)
					return 'disabled'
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
					// This goal feeds the Skills value-path pitch, not unrelated journeys.
					state?.stops.some(
						({ scope }) =>
							scope === 'all' || scope === DROVR_SKILLS_COURSE_JOURNEY_ID,
					)
				)
					return 'stopped'
				const form = state?.forms.find(({ formId }) => formId === args.formId)
				if (form?.state === 'unconfirmed') return 'pending'
				if (form?.state !== 'confirmed') return 'unknown'
				if (!sawPending) return 'already-confirmed'
				const fact = goalInterestFact({ ...args, id: args.rowId })
				if (!fact) return 'ignored'
				// A consent read can outlast rollback. Recheck at the write boundary.
				if (
					!drovrSurveyInterestFactsEnabled() ||
					!(await signupSurveyEnabled())
				)
					return 'disabled'
				await recordInterestFacts({ facts: [fact], config, firstWins: true })
				return 'recorded'
			},
		)
		if (result === 'pending') sawPending = true
		else if (result !== 'unknown') return result
	}
	return 'pending-confirmation'
}
