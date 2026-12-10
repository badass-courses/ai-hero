import { revalidateTag } from 'next/cache'
import { DEFAULT_COUPON_EXPIRY_SCHEDULED_EVENT } from '@/inngest/events/default-coupon-expiry'
import { log } from '@/server/logger'
import type { CouponPort } from '@coursebuilder/core/ports'

/** Call after a committed default-coupon mutation. Never fail a completed write. */
export async function invalidateDefaultCoupon() {
	try {
		revalidateTag('default-coupon', { expire: 0 })
	} catch {
		try {
			await log.warn('default_coupon.invalidation_failed')
		} catch {}
	}
}

export type ScheduleCouponExpiryInput = {
	couponId: string
	expires: Date | string | null | undefined
}

export type SendDefaultCouponExpiryEvent = (event: {
	name: typeof DEFAULT_COUPON_EXPIRY_SCHEDULED_EVENT
	data: { couponId: string; expiresAt: string | null }
}) => Promise<unknown>

/**
 * Emits the Inngest event that sleeps until a default or site-wide sale
 * coupon's `expires` instant and immediately revalidates `default-coupon`.
 * Never fails a completed coupon write.
 */
export async function scheduleDefaultCouponExpiryInvalidation(
	input: ScheduleCouponExpiryInput,
	sendEvent?: SendDefaultCouponExpiryEvent,
) {
	try {
		const expiresAt =
			input.expires instanceof Date
				? input.expires.toISOString()
				: typeof input.expires === 'string' && input.expires.length > 0
					? new Date(input.expires).toISOString()
					: null
		if (expiresAt !== null && Number.isNaN(Date.parse(expiresAt))) return
		const send: SendDefaultCouponExpiryEvent =
			sendEvent ??
			(async (event) => {
				const { inngest } = await import('@/inngest/inngest.server')
				return inngest.send(event)
			})
		await send({
			name: DEFAULT_COUPON_EXPIRY_SCHEDULED_EVENT,
			data: { couponId: input.couponId, expiresAt },
		})
	} catch {
		try {
			await log.warn('default_coupon.expiry_schedule_failed', {
				couponId: input.couponId,
			})
		} catch {}
	}
}

function isDefaultOrSiteWideCoupon(input: {
	default?: boolean | null
	restrictedToProductId?: string | null
}): boolean {
	return Boolean(input.default) || !input.restrictedToProductId
}

/** There are no update/delete methods on the current CouponPort. Keep reads,
 * especially checkout reads, untouched; only wrap coupon creation.
 */
export function withDefaultCouponInvalidation<
	T extends Pick<CouponPort, 'createCoupon'>,
>(
	adapter: T,
	invalidate: () => Promise<void> = invalidateDefaultCoupon,
	scheduleExpiry: (
		input: ScheduleCouponExpiryInput,
	) => Promise<void> = scheduleDefaultCouponExpiryInvalidation,
): T {
	return {
		...adapter,
		createCoupon: async (input: Parameters<T['createCoupon']>[0]) => {
			const result = await adapter.createCoupon(input)
			try {
				await invalidate()
			} catch {
				try {
					await log.warn('default_coupon.invalidation_failed')
				} catch {}
			}
			const createdId = (result as { id?: string } | null | undefined)?.id
			const couponInput = input as
				| {
						default?: boolean | null
						restrictedToProductId?: string | null
						expires?: Date | string | null
				  }
				| undefined
			if (
				createdId &&
				couponInput?.expires &&
				isDefaultOrSiteWideCoupon(couponInput)
			) {
				try {
					await scheduleExpiry({
						couponId: createdId,
						expires: couponInput.expires,
					})
				} catch {
					try {
						await log.warn('default_coupon.expiry_schedule_failed', {
							couponId: createdId,
						})
					} catch {}
				}
			}
			return result
		},
	}
}
