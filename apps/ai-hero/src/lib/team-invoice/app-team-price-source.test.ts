import { createC5AuthoritativePrice } from '@/lib/c5-pricing/hook'
import { expect, it, vi } from 'vitest'

import { acceptYearEndTeamInvoice } from './accepted-team-invoice'
import { appTeamPriceSource } from './app-team-price-source'
import { teamInvoiceSchema } from './schema'
import { publicTeamPrice, teamPriceSourceFor } from './team-price-source'

it('routes ma254 through real app pricing and accepts the production-shaped fixed coupon', async () => {
	const productId = 'product-ma254'
	const at = new Date('2026-12-22T07:59:59.999Z')
	const expires = new Date('2026-12-22T08:00:00Z')
	const notC5 = () => {
		throw new Error('Crash Course must not enter C5 pricing')
	}
	const authoritativePrice = vi.fn(
		createC5AuthoritativePrice({
			policy: notC5,
			quotes: notC5,
			buyer: notC5,
			trustedCountry: notC5,
			pppPercent: notC5,
			price: notC5,
			disabled: notC5,
			engineVersion: 'test',
			now: () => at,
		}),
	)
	const coupon = {
		id: 'eoy-default',
		merchantCouponId: 'merchant-eoy',
		restrictedToProductId: productId,
		expires,
	}
	const merchant = {
		id: coupon.merchantCouponId,
		identifier: 'stripe-sale',
		amountDiscount: 15_000,
		type: 'fixed',
	}
	// Uncalled adapter methods are intentionally absent, so an unexpected read fails.
	const db = {
		getDefaultCoupon: vi.fn(async () => ({
			defaultCoupon: coupon,
			defaultMerchantCoupon: merchant,
		})),
		getCoupon: vi.fn(async () => coupon),
		getMerchantCoupon: vi.fn(async () => merchant),
		getPurchasesForUser: vi.fn(async () => []),
		getMerchantCouponsForTypeAndPercent: vi.fn(async () => []),
		getProduct: vi.fn(async () => ({
			id: productId,
			name: 'AI Coding Crash Course',
		})),
		getPriceForProduct: vi.fn(async () => ({
			id: 'list-price',
			productId,
			unitAmount: 299,
		})),
		authoritativePrice,
	}
	const engine = { price: vi.fn(notC5) }
	const source = teamPriceSourceFor(productId, {
		appBulk: appTeamPriceSource(
			db as unknown as Parameters<typeof appTeamPriceSource>[0],
		),
		engine,
	})
	const price = await publicTeamPrice(source, {
		productId,
		quantity: 5,
		listUnitAmount: 29_900,
		at,
	})
	expect(price).toMatchObject({
		kind: 'priced',
		source: 'app-bulk',
		policy: 'app-sale:fixed',
		amount: 74_500,
	})
	expect(authoritativePrice).toHaveBeenCalledWith(
		expect.objectContaining({ productId }),
	)
	expect(await authoritativePrice.mock.results[0]?.value).toBeNull()
	expect(engine.price).not.toHaveBeenCalled()
	if (price.kind !== 'priced') throw new Error('Expected a priced order')
	const startedAt = at.toISOString()
	expect(
		acceptYearEndTeamInvoice({
			request: teamInvoiceSchema.parse({
				productId,
				seats: 5,
				companyName: 'Example Co',
				billingEmail: 'billing@example.test',
				timestamp: startedAt,
			}),
			startedAt,
			price,
			catalog: {
				listUnitAmount: 29_900,
				stripePriceId: 'price_test',
				stripeProductId: 'prod_test',
			},
		}),
	).toMatchObject({
		kind: 'accepted',
		order: {
			priceLock: {
				saleCouponId: coupon.id,
				unitAmount: 14_900,
				amountOff: 75_000,
			},
		},
	})
})
