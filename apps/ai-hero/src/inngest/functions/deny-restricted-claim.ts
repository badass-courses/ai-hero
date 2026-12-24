import { inngest } from '@/inngest/inngest.server'
import { isProductionDeployment } from '@/lib/preview-deployment.mjs'
import {
	classifyPurchase,
	recentRestrictedClaims,
} from '@/lib/subscriber-marketing/claim-marketing'
import {
	denyRestrictedClaim,
	incomplete,
	type ClaimOutcome,
} from '@/lib/subscriber-marketing/drovr-claim-deny'
import { log } from '@/server/logger'
import {
	FULL_PRICE_COUPON_REDEEMED_EVENT,
	NEW_PURCHASE_CREATED_EVENT,
} from '@coursebuilder/core/events/commerce'
import { NonRetriableError, RetryAfterError } from 'inngest'

const retries = 3
async function reportIncomplete(purchaseId: string, reason: ClaimOutcome) {
	await log
		.error('marketing.claim_deny_incomplete', { purchaseId, reason })
		.catch(() => undefined)
}

export const denyRestrictedClaimMarketing = inngest.createFunction(
	{
		id: 'deny-restricted-claim-marketing',
		name: 'Deny Restricted Claim Marketing',
		idempotency: 'event.data.purchaseId',
		retries,
	},
	[
		{ event: NEW_PURCHASE_CREATED_EVENT },
		{ event: FULL_PRICE_COUPON_REDEEMED_EVENT },
	],
	async ({ event, step, attempt, maxAttempts }) => {
		if (!isProductionDeployment()) return 'skipped'
		const { purchaseId } = event.data
		const claim = await step.run('classify claim', () =>
			classifyPurchase(purchaseId),
		)
		if (claim !== 'restricted') return claim
		const result = await step.run('deny claim marketing', async () => {
			const outcome = await denyRestrictedClaim(purchaseId)
			if (incomplete(outcome)) {
				if (attempt + 1 < (maxAttempts ?? retries + 1))
					throw new RetryAfterError(outcome, '1m')
				await reportIncomplete(purchaseId, outcome)
			}
			return outcome
		})
		// The completed step owns the alarm. Keep this run failed and replayable.
		if (incomplete(result))
			throw new NonRetriableError(`Claim deny incomplete: ${result}`)
		return result
	},
)

export const sweepRestrictedClaims = inngest.createFunction(
	{
		id: 'sweep-restricted-claims',
		name: 'Sweep Restricted Claims',
		retries,
		concurrency: [{ limit: 1 }],
	},
	{ cron: 'TZ=UTC 25 * * * *' },
	async ({ step }) => {
		if (!isProductionDeployment()) return 'skipped'
		const now = await step.run('window end', () => Date.now())
		const counts: Partial<Record<ClaimOutcome, number>> = {}
		let cursor: string | null = null
		let total = 0
		let unprotected = 0
		for (let page = 0; ; page++) {
			const { ids, next }: Awaited<ReturnType<typeof recentRestrictedClaims>> =
				await step.run(`claims ${page}`, () =>
					recentRestrictedClaims(now, cursor),
				)
			// Bound concurrent provider calls and the work lost if a step times out.
			for (let i = 0; i < ids.length; i += 4) {
				const results = await step.run(`deny ${page}:${i}`, () =>
					Promise.all(ids.slice(i, i + 4).map(denyRestrictedClaim)),
				)
				for (const result of results) {
					counts[result] = (counts[result] ?? 0) + 1
					if (incomplete(result)) unprotected++
					total++
				}
			}
			if (!next) break
			cursor = next
		}
		await step.run('summary', () =>
			unprotected
				? log.error('marketing.claim_deny_sweep', {
						total,
						counts,
						unprotected,
					})
				: log.info('marketing.claim_deny_sweep', {
						total,
						counts,
						unprotected,
					}),
		)
		return { total, counts }
	},
)
