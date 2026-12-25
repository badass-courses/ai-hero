import { db } from '@/db'
import { users } from '@/db/schema'
import { inngest } from '@/inngest/inngest.server'
import {
	claimAccessRepairSends,
	findClaimsWithoutAccess,
	planClaimAccessRepair,
	type ClaimWithoutAccess,
} from '@/lib/claim-access-repair'
import { updatePurchaseFields } from '@/lib/purchase-fields-write'
import { log } from '@/server/logger'
import { eq } from 'drizzle-orm'

import {
	FULL_PRICE_COUPON_REDEEMED_EVENT,
	TEAM_SEAT_REDEMPTION_CREATED_EVENT,
} from '@coursebuilder/core/events/commerce'

/** Send the claim's own events again: the ones that set up access. */
async function resendClaimEvents({
	purchaseId,
	sends,
}: Pick<ClaimWithoutAccess, 'purchaseId' | 'sends'>) {
	// It may have been set up, refunded or transferred since the list was read.
	const [claim] = await findClaimsWithoutAccess(db, new Date(), purchaseId)
	if (!claim) return { sent: false }
	// Inngest repeats a step whose answer it lost. That one is already counted.
	if (claim.sends !== sends) return { sent: true }
	const user = await db.query.users.findFirst({
		where: eq(users.id, claim.userId),
		columns: { id: true, email: true },
	})
	if (!user) {
		await log.warn('claim_access.repair.no_user', { purchaseId })
		return { sent: false }
	}

	const send = sends + 1
	// Fixed ids, so a retry of this step can't send either event twice.
	const id = `claim-access-repair:${claim.purchaseId}:${send}`
	if (claim.redeemedBulkCouponId) {
		await inngest.send({
			id: `${id}:seat`,
			name: TEAM_SEAT_REDEMPTION_CREATED_EVENT,
			data: {
				redeemedPurchaseId: claim.purchaseId,
				bulkCouponId: claim.redeemedBulkCouponId,
				userId: user.id,
				userEmail: user.email,
				productId: claim.productId,
			},
			user,
		})
	}
	await inngest.send({
		id,
		name: FULL_PRICE_COUPON_REDEEMED_EVENT,
		data: {
			purchaseId: claim.purchaseId,
			productType: claim.productType,
			checkoutSessionId: `coupon-${claim.purchaseId}`,
		},
		user,
	})
	await updatePurchaseFields({
		purchaseId: claim.purchaseId,
		patch: {
			claimAccessRepair: { sends: send, lastSentAt: new Date().toISOString() },
		},
	})
	return { sent: true }
}

const idsOf = (claims: ClaimWithoutAccess[]) =>
	claims.map((claim) => claim.purchaseId)

/**
 * Hourly: finds free places from the last few days that never got their course
 * access, and sends their claim events again.
 *
 * It only logs until `AIH_CLAIM_ACCESS_REPAIR_SEND=true`. Pausing the function
 * in Inngest stops it at once; the setting needs a deploy.
 */
export const claimAccessRepair = inngest.createFunction(
	{
		id: 'claim-access-repair',
		name: 'Claim Access Repair',
		retries: 2,
		concurrency: { limit: 1 },
	},
	{ cron: 'TZ=UTC 25 * * * *' },
	async ({ step }) => {
		const { found, now } = await step.run(
			'find claims without access',
			async () => {
				const now = new Date()
				return {
					found: await findClaimsWithoutAccess(db, now),
					now: now.toISOString(),
				}
			},
		)
		const sends = claimAccessRepairSends()
		const plan = planClaimAccessRepair(found, new Date(now))
		const summary = {
			found: found.length,
			purchaseIds: idsOf(found),
			due: plan.due.length,
			sends,
		}

		if (plan.tooMany) {
			await step.run('log too many', () =>
				log.error('claim_access.repair.too_many', summary),
			)
			return { status: 'held', ...summary }
		}
		await step.run('log what was found', () =>
			log[found.length ? 'warn' : 'info'](
				'claim_access.repair.checked',
				summary,
			),
		)
		if (plan.stuck.length) {
			await step.run('log what resending did not fix', () =>
				log.error('claim_access.repair.stuck', {
					purchaseIds: idsOf(plan.stuck),
				}),
			)
		}
		if (!sends) return { status: 'logged', ...summary }

		for (const { purchaseId, sends } of plan.due) {
			const { sent } = await step.run(`resend ${purchaseId}`, () =>
				resendClaimEvents({ purchaseId, sends }),
			)
			if (sent) {
				await step.run(`log resend ${purchaseId}`, () =>
					log.info('claim_access.repair.sent', { purchaseId }),
				)
			}
		}
		return { status: 'done', ...summary }
	},
)
