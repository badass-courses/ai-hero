import { db } from '@/db'
import { coupon } from '@/db/schema'
import {
	DEFAULT_COUPON_EXPIRY_SCHEDULED_EVENT,
	type DefaultCouponExpiryScheduled,
} from '@/inngest/events/default-coupon-expiry'
import { inngest } from '@/inngest/inngest.server'
import { invalidateDefaultCoupon } from '@/lib/default-coupon-invalidation'
import { eq } from 'drizzle-orm'

export const INVALIDATE_DEFAULT_COUPON_ON_EXPIRY_CONFIG = {
	id: 'invalidate-default-coupon-on-expiry',
	name: 'Invalidate Default Coupon On Expiry',
	idempotency: 'event.data.couponId + ":" + (event.data.expiresAt ?? "none")',
	cancelOn: [
		{
			event: DEFAULT_COUPON_EXPIRY_SCHEDULED_EVENT,
			if: 'async.data.couponId == event.data.couponId && async.data.expiresAt != event.data.expiresAt',
		},
	],
	retries: 3,
} as const

export type CouponExpiryStepTools = {
	sleepUntil: (id: string, time: Date | string) => Promise<void>
	run: (id: string, fn: () => Promise<any> | any) => Promise<any>
}

export type InvalidateDefaultCouponOnExpiryDeps = {
	now: () => number
	invalidate: () => Promise<void>
	getCurrentCouponExpiry: (couponId: string) => Promise<Date | null | undefined>
}

async function defaultGetCurrentCouponExpiry(
	couponId: string,
): Promise<Date | null | undefined> {
	const row = await db.query.coupon.findFirst({
		where: eq(coupon.id, couponId),
		columns: { expires: true },
	})
	return row ? (row.expires ?? null) : undefined
}

/**
 * Sleeps until a default/site-wide sale coupon's `expiresAt` instant, then
 * immediately invalidates the `default-coupon` cache tag (`expire: 0`).
 *
 * Idempotency is keyed on `couponId + expiresAt` and `cancelOn` cancels any
 * earlier sleeping run for the same coupon when `expiresAt` changes. As a
 * defense-in-depth backstop against out-of-band DB edits, the wake-up step
 * also skips invalidation if the coupon's current DB expiry moved to a later
 * future timestamp.
 */
export async function runInvalidateDefaultCouponOnExpiry({
	event,
	step,
	deps = {
		now: () => Date.now(),
		invalidate: invalidateDefaultCoupon,
		getCurrentCouponExpiry: defaultGetCurrentCouponExpiry,
	},
}: {
	event: { data: DefaultCouponExpiryScheduled['data'] }
	step: CouponExpiryStepTools
	deps?: InvalidateDefaultCouponOnExpiryDeps
}) {
	const { couponId, expiresAt } = event.data
	if (!expiresAt) {
		return { invalidated: false as const, reason: 'no-expiry' as const }
	}

	const targetDate = new Date(expiresAt)
	if (Number.isNaN(targetDate.getTime())) {
		return { invalidated: false as const, reason: 'invalid-expiry' as const }
	}

	if (targetDate.getTime() > deps.now()) {
		await step.sleepUntil('wait-for-default-coupon-expiry', targetDate)
	}

	return step.run('revalidate-default-coupon', async () => {
		const currentExpiry = await deps.getCurrentCouponExpiry(couponId)
		if (
			currentExpiry &&
			currentExpiry.toISOString() !== targetDate.toISOString() &&
			currentExpiry.getTime() > deps.now()
		) {
			return {
				invalidated: false as const,
				reason: 'expiry-changed' as const,
				couponId,
				scheduledExpiresAt: targetDate.toISOString(),
				currentExpiresAt: currentExpiry.toISOString(),
			}
		}

		await deps.invalidate()
		return {
			invalidated: true as const,
			couponId,
			expiresAt: targetDate.toISOString(),
		}
	})
}

export const invalidateDefaultCouponOnExpiry = inngest.createFunction(
	{
		...INVALIDATE_DEFAULT_COUPON_ON_EXPIRY_CONFIG,
		cancelOn: [...INVALIDATE_DEFAULT_COUPON_ON_EXPIRY_CONFIG.cancelOn],
	},
	{ event: DEFAULT_COUPON_EXPIRY_SCHEDULED_EVENT },
	async ({ event, step }) => {
		return runInvalidateDefaultCouponOnExpiry({ event, step })
	},
)
