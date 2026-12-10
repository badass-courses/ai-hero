import { db } from '@/db'
import { coupon } from '@/db/schema'
import {
	DEFAULT_COUPON_EXPIRY_SCHEDULED_EVENT,
	type DefaultCouponExpiryScheduled,
} from '@/inngest/events/default-coupon-expiry'
import { inngest } from '@/inngest/inngest.server'
import { invalidateDefaultCoupon } from '@/lib/default-coupon-invalidation'
import { and, eq, gt, isNull, lte, or } from 'drizzle-orm'

/** Lookahead window for the 15-minute cron sweep (at least 7–8 sweeps see every expiry). */
export const DEFAULT_COUPON_EXPIRY_SWEEP_LOOKAHEAD_MS = 2 * 60 * 60 * 1000
export const DEFAULT_COUPON_EXPIRY_SWEEP_CRON = '*/15 * * * *'

export const INVALIDATE_DEFAULT_COUPON_ON_EXPIRY_CONFIG = {
	id: 'invalidate-default-coupon-on-expiry',
	name: 'Invalidate Default Coupon On Expiry',
	// Inngest evaluates this as CEL: field paths, string literals and `+` only.
	// `??` is not CEL and makes the whole app sync fail with HTTP 400.
	idempotency: 'event.data.couponId + ":" + event.data.expiresAt',
	retries: 3,
} as const

export const SWEEP_DEFAULT_COUPON_EXPIRIES_CONFIG = {
	id: 'sweep-default-coupon-expiries',
	name: 'Sweep Default Coupon Expiries',
	retries: 3,
} as const

export type CouponExpiryStepTools = {
	sleepUntil: (id: string, time: Date | string) => Promise<void>
	run: (id: string, fn: () => Promise<any> | any) => Promise<any>
}

export type CouponExpirySweepStepTools = {
	run: (id: string, fn: () => Promise<any> | any) => Promise<any>
	sendEvent: (
		id: string,
		event: DefaultCouponExpiryScheduled | DefaultCouponExpiryScheduled[],
	) => Promise<any>
}

export type CouponExpirySweepRow = {
	id: string
	status: number
	default: boolean
	restrictedToProductId: string | null
	expires: Date | null
}

export type InvalidateDefaultCouponOnExpiryDeps = {
	now: () => number
	invalidate: () => Promise<void>
	getCurrentCouponExpiry: (couponId: string) => Promise<Date | null | undefined>
}

export type SweepDefaultCouponExpiriesDeps = {
	now: () => Date
	lookaheadMs?: number
	findExpiringCoupons: (
		now: Date,
		windowEnd: Date,
	) => Promise<CouponExpirySweepRow[]>
}

/**
 * Selects active default or site-wide (unrestricted) coupons whose `expires`
 * falls strictly after `now` and at or before `windowEnd`: `(now, windowEnd]`.
 */
export function isEligibleForExpirySweep(
	row: CouponExpirySweepRow,
	now: Date,
	windowEnd: Date,
): row is CouponExpirySweepRow & { expires: Date } {
	if (row.status !== 1) return false
	if (!row.expires) return false
	const expiresMs = row.expires.getTime()
	if (!Number.isFinite(expiresMs)) return false
	if (expiresMs <= now.getTime() || expiresMs > windowEnd.getTime()) {
		return false
	}
	return row.default === true || row.restrictedToProductId === null
}

/**
 * Single query using the leading `status` prefix of
 * `Coupon_status_default_expires_idx (status, default, expires)` to find
 * active default or site-wide coupons expiring within `(now, windowEnd]`.
 */
async function defaultFindExpiringCoupons(
	now: Date,
	windowEnd: Date,
): Promise<CouponExpirySweepRow[]> {
	return db
		.select({
			id: coupon.id,
			status: coupon.status,
			default: coupon.default,
			restrictedToProductId: coupon.restrictedToProductId,
			expires: coupon.expires,
		})
		.from(coupon)
		.where(
			and(
				eq(coupon.status, 1),
				gt(coupon.expires, now),
				lte(coupon.expires, windowEnd),
				or(eq(coupon.default, true), isNull(coupon.restrictedToProductId)),
			),
		)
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
 * Cron sweep runner: finds active default/site-wide coupons expiring in
 * `(now, now + 2h]` and emits one `commerce/default-coupon.expiry-scheduled`
 * event per coupon via `step.sendEvent`. Repeated sweeps are idempotent via
 * `invalidateDefaultCouponOnExpiry`'s `couponId:expiresAt` idempotency key.
 */
export async function runSweepDefaultCouponExpiries({
	step,
	deps = {
		now: () => new Date(),
		findExpiringCoupons: defaultFindExpiringCoupons,
	},
}: {
	step: CouponExpirySweepStepTools
	deps?: SweepDefaultCouponExpiriesDeps
}) {
	const lookaheadMs =
		deps.lookaheadMs ?? DEFAULT_COUPON_EXPIRY_SWEEP_LOOKAHEAD_MS

	const candidates: Array<{ couponId: string; expiresAt: string }> =
		await step.run('find-expiring-default-coupons', async () => {
			const now = deps.now()
			const windowEnd = new Date(now.getTime() + lookaheadMs)
			const rows = await deps.findExpiringCoupons(now, windowEnd)
			return rows.flatMap((row) =>
				isEligibleForExpirySweep(row, now, windowEnd) && row.expires
					? [{ couponId: row.id, expiresAt: row.expires.toISOString() }]
					: [],
			)
		})

	for (const candidate of candidates) {
		await step.sendEvent(`schedule-expiry-${candidate.couponId}`, {
			name: DEFAULT_COUPON_EXPIRY_SCHEDULED_EVENT,
			data: {
				couponId: candidate.couponId,
				expiresAt: candidate.expiresAt,
			},
		})
	}

	return { scheduled: candidates.length }
}

/**
 * Sleeps until a default/site-wide sale coupon's `expiresAt` instant, rechecks
 * the coupon row in the DB at wake-up, and invalidates `default-coupon`
 * (`expire: 0`) if the coupon still exists and has not been extended into the
 * future.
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
		if (currentExpiry === undefined) {
			return {
				invalidated: false as const,
				reason: 'coupon-missing' as const,
				couponId,
			}
		}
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

export const sweepDefaultCouponExpiries = inngest.createFunction(
	SWEEP_DEFAULT_COUPON_EXPIRIES_CONFIG,
	{ cron: DEFAULT_COUPON_EXPIRY_SWEEP_CRON },
	async ({ step }) => {
		return runSweepDefaultCouponExpiries({ step })
	},
)

export const invalidateDefaultCouponOnExpiry = inngest.createFunction(
	INVALIDATE_DEFAULT_COUPON_ON_EXPIRY_CONFIG,
	{ event: DEFAULT_COUPON_EXPIRY_SCHEDULED_EVENT },
	async ({ event, step }) => {
		return runInvalidateDefaultCouponOnExpiry({ event, step })
	},
)
