'use server'

import { revalidatePath } from 'next/cache'
import { db } from '@/db'
import { coupon } from '@/db/schema'
import { GRANT_COUPON_ENTITLEMENTS_EVENT } from '@/inngest/functions/coupon/grant-coupon-entitlements'
import { inngest } from '@/inngest/inngest.server'
import { invalidateDefaultCoupon } from '@/lib/default-coupon-invalidation'
import {
	createOrFindFixedMerchantCoupon,
	createOrFindMerchantCoupon,
} from '@/lib/merchant-coupons'
import { getServerAuthSession } from '@/server/auth'
import { log } from '@/server/logger'
import { guid } from '@coursebuilder/utils/guid'
import { z } from 'zod'

import { CreateCouponInputSchema } from './coupon-create-input'

const CouponInputSchema = z.object({
	quantity: z.string(),
	maxUses: z.coerce.number(),
	expires: z.date().optional(),
	restrictedToProductId: z.string().optional(),
	discountType: z.enum(['percentage', 'fixed']).default('percentage'),
	percentageDiscount: z.string().optional(),
	amountDiscount: z.number().optional(),
	status: z.number().default(1),
	default: z.boolean().default(false),
	fields: z.record(z.string(), z.any()).default({}),
})

export type CouponInput = z.infer<typeof CouponInputSchema>

export async function createCoupon(rawInput: CouponInput) {
	const { ability } = await getServerAuthSession()
	// Same gate as the /admin/coupons page.
	if (ability.can('manage', 'all')) {
		const input = CreateCouponInputSchema.parse(rawInput)
		let merchantCouponId: string | null = null

		const isSpecialCredit =
			input.fields?.eligibilityCondition !== undefined &&
			input.fields?.eligibilityCondition !== null

		if (input.discountType === 'percentage' && input.percentageDiscount) {
			const percentageDiscount = Number(input.percentageDiscount)
			merchantCouponId = await createOrFindMerchantCoupon(
				percentageDiscount,
				isSpecialCredit,
			)
		} else if (input.discountType === 'fixed' && input.amountDiscount) {
			merchantCouponId = await createOrFindFixedMerchantCoupon(
				input.amountDiscount,
				isSpecialCredit,
			)
		} else {
			throw new Error(
				'Invalid discount configuration: must provide either percentageDiscount or amountDiscount',
			)
		}

		const codesArray: string[] = []
		let firstCouponId: string | null = null

		await db.transaction(async (trx) => {
			for (let i = 0; i < Number(input.quantity); i++) {
				const id = `coupon_${guid()}`
				await trx.insert(coupon).values({
					...input,
					merchantCouponId,
					id,
				})
				codesArray.push(id)
				if (i === 0) {
					firstCouponId = id
				}
			}
		})

		await invalidateDefaultCoupon()
		await log.info('coupon.created', {
			quantity: input.quantity,
			discountType: input.discountType,
			percentageDiscount: input.percentageDiscount,
			amountDiscount: input.amountDiscount,
			merchantCouponId,
			couponIds: codesArray,
		})

		// If this is a Special Credit coupon, trigger entitlement granting for the first coupon
		if (isSpecialCredit && firstCouponId) {
			await inngest.send({
				name: GRANT_COUPON_ENTITLEMENTS_EVENT,
				data: {
					couponId: firstCouponId,
				},
			})

			await log.info('coupon.entitlements.triggered', {
				couponId: firstCouponId,
			})
		}

		revalidatePath('/admin/coupons')
		return codesArray
	}

	return []
}
