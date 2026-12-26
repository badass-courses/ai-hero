import { createElement, Fragment, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { CheckoutSessionResult } from '@coursebuilder/core/types'

const mocks = vi.hoisted(() => {
	const merchantCoupon = {
		id: 'merchant-prior-credit',
		type: 'special credit',
		status: 1,
	}
	const pppMerchantCoupon = {
		id: 'merchant-requested-ppp',
		type: 'ppp',
		status: 1,
	}
	const inactivePppMerchantCoupon = {
		id: 'merchant-inactive-ppp',
		type: 'ppp',
		status: 0,
	}
	const coupon = {
		id: 'coupon-prior-credit',
		merchantCouponId: merchantCoupon.id,
		restrictedToProductId: 'product-crash-course',
		fields: { exclusive: true },
		status: 1,
		expires: null,
		maxUses: -1,
		usedCount: 0,
	}
	const entitlement = {
		id: 'entitlement-prior-credit',
		userId: 'user-actual',
		sourceType: 'COUPON',
		sourceId: coupon.id,
		entitlementType: 'entitlement-type-special-credit',
		deletedAt: null,
		expiresAt: null,
	}
	const getEntitlementsForUser = vi.fn()
	const getPurchase = vi.fn()
	let lifecycleState:
		| 'issued'
		| 'consuming'
		| 'completed'
		| 'failed_retryable'
		| 'failed_terminal' = 'issued'
	let boundUserId: string | undefined
	let completedReceipt:
		| { providerSessionId: string; redirect: string }
		| undefined
	let expectedBrowserSessionHash = ''
	const claim = vi.fn(
		async (input: {
			browserSessionHash: string
			nonceHash: string
			userId: string
		}) => {
			if (input.browserSessionHash !== expectedBrowserSessionHash) {
				return { kind: 'browser-mismatch' as const }
			}
			if (boundUserId && boundUserId !== input.userId) {
				return { kind: 'user-mismatch' as const }
			}
			if (lifecycleState === 'completed' && completedReceipt) {
				return { kind: 'completed' as const, receipt: completedReceipt }
			}
			if (
				lifecycleState !== 'issued' &&
				lifecycleState !== 'failed_retryable'
			) {
				return { kind: 'replayed' as const, state: lifecycleState }
			}
			lifecycleState = 'consuming'
			boundUserId = input.userId
			return {
				kind: 'acquired' as const,
				claim: {
					nonceHash: input.nonceHash,
					claimId: 'claim-test',
					userId: input.userId,
				},
			}
		},
	)
	const complete = vi.fn(
		async (input: {
			receipt: { providerSessionId: string; redirect: string }
			claim: { userId: string }
		}) => {
			if (
				lifecycleState !== 'consuming' ||
				boundUserId !== input.claim.userId
			) {
				return false
			}
			lifecycleState = 'completed'
			completedReceipt = input.receipt
			return true
		},
	)
	const failRetryable = vi.fn(async (input: { claim: { userId: string } }) => {
		if (lifecycleState !== 'consuming' || boundUserId !== input.claim.userId) {
			return false
		}
		lifecycleState = 'failed_retryable'
		return true
	})
	const failTerminal = vi.fn(async (input: { claim: { userId: string } }) => {
		if (lifecycleState !== 'consuming' || boundUserId !== input.claim.userId) {
			return false
		}
		lifecycleState = 'failed_terminal'
		return true
	})
	const getServerAuthSession = vi.fn(async () => ({
		session: { user: { id: 'user-actual' } },
	}))
	return {
		browserSession: 'browser-session-a',
		claim,
		complete,
		coupon,
		createCheckoutSession: vi.fn(
			async (): Promise<CheckoutSessionResult> => ({
				kind: 'success',
				providerSessionId: 'cs_test_logged_in',
				redirect: 'https://checkout.stripe.com/c/pay/cs_test_logged_in',
			}),
		),
		entitlement,
		failRetryable,
		failTerminal,
		getEntitlementsForUser,
		getPurchase,
		getServerAuthSession,
		findMembership: vi.fn(),
		findPurchases: vi.fn(async (): Promise<unknown[]> => []),
		product: vi.fn(async (): Promise<unknown> => ({
			status: 1, fields: { state: 'published', visibility: 'unlisted' },
		})),
		headers: vi.fn(async () => new Headers()),
		inactivePppMerchantCoupon,
		merchantCoupon,
		pppMerchantCoupon,
		redirect: vi.fn((url: string) => url),
		seatsTaken: vi.fn(async () => 0),
		resetLifecycle(browserSessionHash: string) {
			lifecycleState = 'issued'
			boundUserId = undefined
			completedReceipt = undefined
			expectedBrowserSessionHash = browserSessionHash
		},
		resolveServerComputedCheckoutCoupon: vi.fn(
			async (): Promise<{ id: string; type: string } | null> => null,
		),
	}
})

vi.mock('@/components/layout-client', () => ({
	default: ({ children }: { children: ReactNode }) =>
		createElement(Fragment, null, children),
}))
const purchaseBlock = vi.hoisted(() => ({
	isUserBlockedFromPurchasing: vi.fn(async (_userId: string) => false),
}))
vi.mock('@/lib/purchase-disputes', () => purchaseBlock)
vi.mock('@/coursebuilder/server-computed-checkout-coupon', () => ({
	resolveServerComputedCheckoutCoupon:
		mocks.resolveServerComputedCheckoutCoupon,
}))
vi.mock('@/coursebuilder/stripe-provider', () => ({
	stripeProvider: {
		createCheckoutSessionResult: mocks.createCheckoutSession,
	},
}))
vi.mock('@/db', () => ({
	db: { query: {
		organizationMemberships: { findFirst: mocks.findMembership },
		products: { findFirst: mocks.product },
		purchases: { findMany: mocks.findPurchases },
	} },
	courseBuilderAdapter: {
		getMerchantCoupon: vi.fn(
			async (id: string) =>
				[
					mocks.merchantCoupon,
					mocks.pppMerchantCoupon,
					mocks.inactivePppMerchantCoupon,
				].find((coupon) => coupon.id === id) ?? null,
		),
		getCoupon: vi.fn(async (id: string) =>
			id === mocks.coupon.id ? mocks.coupon : null,
		),
		getEntitlementTypeByName: vi.fn(async () => ({
			id: 'entitlement-type-special-credit',
		})),
		getEntitlementsForUser: mocks.getEntitlementsForUser,
		getPurchase: mocks.getPurchase,
	},
}))
vi.mock('@/lib/seats-taken-query', async (importActual) => ({
	...(await importActual<typeof import('@/lib/seats-taken-query')>()),
	getSeatsTaken: mocks.seatsTaken,
}))
vi.mock('@/lib/checkout-login-handoff-store', () => ({
	checkoutLoginHandoffStore: {
		claim: mocks.claim,
		complete: mocks.complete,
		failRetryable: mocks.failRetryable,
		failTerminal: mocks.failTerminal,
	},
}))
vi.mock('@/lib/checkout-subscriber-attribution', () => ({
	addKitSubscriberToCheckoutAttribution: vi.fn(() => ({})),
}))
vi.mock('@/lib/subscriptions', () => ({
	getSubscriptionStatus: vi.fn(async () => ({ hasActiveSubscription: false })),
}))
vi.mock('@/server/auth', () => ({
	getServerAuthSession: mocks.getServerAuthSession,
}))
vi.mock('next/headers', () => ({
	cookies: vi.fn(async () => ({
		get: vi.fn((name: string) =>
			name === '__Host-aih_checkout_login_session'
				? { value: mocks.browserSession }
				: undefined,
		),
	})),
	headers: mocks.headers,
}))
vi.mock('next/navigation', () => ({ redirect: mocks.redirect }))
vi.mock('@coursebuilder/commerce/checkout-attribution', () => ({
	buildCheckoutAttribution: vi.fn(() => ({})),
}))

const couponTryRefused = vi.hoisted(() => vi.fn(async (_code: unknown) => false))
vi.mock('@/lib/coupon-tries', () => ({ couponTryRefused }))
vi.mock('@/lib/c5-pricing/server-checkout', () => ({
	expireC5SiblingSessions: vi.fn(),
}))

import { courseBuilderAdapter } from '@/db'
import { C5_PRODUCT_ID } from '@/lib/c5-pricing/products'
import { hashCheckoutLoginBrowserSession } from '@/lib/checkout-login-browser-session'
import { createCheckoutLoginHandoff } from '@/lib/checkout-login-handoff'
import { stopIfPriceWentUp } from '@/lib/checkout-quoted-total'

import LoginPage from './page'

const handoffSecret = 'test_nextauth_secret'
const searchParams = {
	productId: 'product-crash-course',
	quantity: '1',
	bulk: 'false',
	cancelUrl: '/',
	couponId: mocks.merchantCoupon.id,
	usedCouponId: mocks.coupon.id,
	userId: 'user-forged',
}

const signedHandoff = ({
	country = 'TR',
	productId = searchParams.productId,
	quantity = 1,
	now = new Date(),
	quotedTotalCents,
}: {
	country?: string
	productId?: string
	quantity?: number
	now?: Date
	quotedTotalCents?: number
} = {}) =>
	createCheckoutLoginHandoff({
		secret: handoffSecret,
		country,
		pppSelected: true,
		productId,
		quantity,
		nonce: 'nonce-logged-in-test',
		now,
		quotedTotalCents,
	})

describe('logged-in checkout coupon authorization', () => {
	beforeEach(() => {
		vi.clearAllMocks()
		mocks.browserSession = 'browser-session-a'
		mocks.resetLifecycle(hashCheckoutLoginBrowserSession(mocks.browserSession))
		mocks.getServerAuthSession.mockResolvedValue({
			session: { user: { id: 'user-actual' } },
		})
		mocks.headers.mockResolvedValue(new Headers())
		mocks.findMembership.mockReset()
		mocks.getEntitlementsForUser.mockResolvedValue([])
		mocks.getPurchase.mockResolvedValue(null)
		mocks.resolveServerComputedCheckoutCoupon.mockResolvedValue(null)
	})

	it('shows a higher price on our own page, not at Stripe', async () => {
		const stopped = async (): Promise<CheckoutSessionResult> => {
			try {
				stopIfPriceWentUp({ expectedTotalCents: '99950' })
			} catch (error) {
				return {
					kind: 'failure',
					failure: { code: (error as Error).message, retryable: true },
				}
			}
			throw new Error('went on to Stripe')
		}
		const visit = async (cancelUrl = '/cohorts/the-course') =>
			renderToStaticMarkup(
				await LoginPage({
					searchParams: Promise.resolve({
						...searchParams,
						country: 'TR',
						cancelUrl,
						checkoutHandoff: signedHandoff({ quotedTotalCents: 25_000 }),
					}),
				}),
			)
		// Twice: a reload says the same.
		for (let i = 0; i < 2; i++) {
			mocks.createCheckoutSession.mockImplementationOnce(stopped)
			const html = await visit()
			expect(html).toContain('Your price is different')
			expect(html).toContain(
				'You chose $250. The price for your account is $999.50. We haven’t charged you anything.',
			)
			expect(html).toMatch(/href="[^"]*\/cohorts\/the-course"[^>]*>Back to the course</)
		}
		// The way back stays on this site, whatever the address says.
		mocks.createCheckoutSession.mockImplementationOnce(stopped)
		const html = await visit('https://other.example/course')
		expect(html).toContain('Back to the course')
		expect(html).not.toContain('other.example')
		expect(mocks.redirect).not.toHaveBeenCalled()
	})

	it('refuses a now-hidden product before claiming the handoff or opening checkout', async () => {
		mocks.product.mockResolvedValueOnce({
			status: 1, fields: { state: 'draft', visibility: 'unlisted' },
		})
		await LoginPage({ searchParams: Promise.resolve(searchParams) })
		expect(mocks.redirect).toHaveBeenCalledWith('/subscribe/error?reason=product-unavailable')
		expect(mocks.claim).not.toHaveBeenCalled()
		expect(mocks.createCheckoutSession).not.toHaveBeenCalled()
	})

	it.each([
		[
			'closed',
			{ closeEnrollment: '2020-01-01T00:00:00Z' },
			'enrollment-closed',
		],
		[
			'not open yet',
			{ openEnrollment: '2100-01-01T00:00:00Z' },
			'enrollment-not-open',
		],
	])(
		'refuses a cohort that is %s before claiming the handoff or opening checkout',
		async (_, dates, reason) => {
			mocks.product.mockResolvedValueOnce({
				type: 'cohort',
				status: 1,
				quantityAvailable: -1,
				fields: { state: 'published', visibility: 'public', ...dates },
			})
			await LoginPage({
				searchParams: Promise.resolve({
					...searchParams,
					allowPurchase: 'true',
				}),
			})
			expect(mocks.redirect).toHaveBeenCalledWith(
				`/subscribe/error?reason=${reason}`,
			)
			expect(mocks.claim).not.toHaveBeenCalled()
			expect(mocks.createCheckoutSession).not.toHaveBeenCalled()
		},
	)

	it.each([
		['sold out', 12, '1', 'sold-out'],
		['short of the seats asked for', 10, '3', 'not-enough-seats'],
	])(
		'refuses a cohort that is %s before claiming the handoff or opening checkout',
		async (_, taken, quantity, reason) => {
			mocks.product.mockResolvedValueOnce({
				type: 'cohort',
				status: 1,
				quantityAvailable: 12,
				fields: { state: 'published', visibility: 'public' },
			})
			mocks.seatsTaken.mockResolvedValueOnce(taken)
			await LoginPage({
				searchParams: Promise.resolve({ ...searchParams, quantity }),
			})
			expect(mocks.redirect).toHaveBeenCalledWith(
				`/subscribe/error?reason=${reason}`,
			)
			expect(mocks.claim).not.toHaveBeenCalled()
			expect(mocks.createCheckoutSession).not.toHaveBeenCalled()
		},
	)

	it('lets a bypass coupon through after close, for the buyer it belongs to', async () => {
		const fields = mocks.coupon.fields
		mocks.coupon.fields = { ...fields, ...{ bypassSoldOut: true } }
		const closedCohort = {
			type: 'cohort',
			status: 1,
			quantityAvailable: -1,
			fields: {
				state: 'published',
				visibility: 'public',
				closeEnrollment: '2020-01-01T00:00:00Z',
			},
		}
		try {
			mocks.product.mockResolvedValueOnce(closedCohort)
			await LoginPage({ searchParams: Promise.resolve(searchParams) })
			expect(mocks.redirect).toHaveBeenCalledWith(
				'/subscribe/error?reason=enrollment-closed',
			)
			expect(mocks.createCheckoutSession).not.toHaveBeenCalled()

			mocks.getEntitlementsForUser.mockResolvedValue([mocks.entitlement])
			mocks.product.mockResolvedValueOnce(closedCohort)
			await LoginPage({ searchParams: Promise.resolve(searchParams) })
			expect(mocks.createCheckoutSession).toHaveBeenCalledWith(
				expect.objectContaining({ usedCouponId: mocks.coupon.id }),
				expect.anything(),
				expect.anything(),
			)
		} finally {
			mocks.coupon.fields = fields
		}
	})

	it('does not read a refused coupon', async () => {
		mocks.getEntitlementsForUser.mockResolvedValue([mocks.entitlement])
		const read = vi.mocked(courseBuilderAdapter.getCoupon)
		await LoginPage({ searchParams: Promise.resolve(searchParams) })
		expect(mocks.createCheckoutSession).toHaveBeenLastCalledWith(
			expect.objectContaining({ usedCouponId: mocks.coupon.id }),
			expect.anything(),
			expect.anything(),
		)

		mocks.getEntitlementsForUser.mockResolvedValue([])
		read.mockClear()
		couponTryRefused.mockResolvedValueOnce(true)
		await LoginPage({ searchParams: Promise.resolve(searchParams) })
		expect(couponTryRefused).toHaveBeenLastCalledWith(mocks.coupon.id)
		expect(read).not.toHaveBeenCalled()
		expect(mocks.createCheckoutSession).toHaveBeenLastCalledWith(
			expect.objectContaining({ usedCouponId: undefined }),
			expect.anything(),
			expect.anything(),
		)
	})

	it.each([
		['authoritative-price-closed', 'enrollment-closed'],
		['authoritative-price-closing', 'enrollment-closed'],
		['authoritative-price-not-open', 'enrollment-not-open'],
		['authoritative-price-held', 'authoritative-price-held'],
	])('sends a %s refusal to the %s page', async (code, reason) => {
		mocks.createCheckoutSession.mockResolvedValueOnce({
			kind: 'failure',
			failure: { code, retryable: false },
		})
		await LoginPage({ searchParams: Promise.resolve(searchParams) })
		expect(mocks.redirect).toHaveBeenCalledWith(
			`/subscribe/error?reason=${reason}`,
		)
	})

	it.each([undefined, 'owner', 'billing_admin'])(
		'checks organization authority before the provider call (%s)',
		async (role) => {
			mocks.findMembership.mockResolvedValue(role ? {
				userId: 'user-actual', organizationId: 'chosen',
				organizationMembershipRoles: [{ active: true, role: {
					active: true, name: role, organizationId: 'chosen',
				} }],
			} : undefined)
			mocks.headers.mockResolvedValue(new Headers({ 'x-organization-id': 'header-org' }))
			await LoginPage({ searchParams: Promise.resolve({ ...searchParams, organizationId: 'chosen' }) })
			expect(mocks.createCheckoutSession).toHaveBeenCalledWith(
				expect.objectContaining({ userId: 'user-actual', organizationId: role ? 'chosen' : undefined }),
				expect.anything(),
				expect.anything(),
			)
		},
	)

	it.each([
		['cohort', 'Valid', undefined, {}, false],
		['self-paced', 'Restricted', undefined, {}, false],
		['cohort', 'Restricted', undefined, { upgradeFromPurchaseId: 'mine' }, true],
		['self-paced', 'Restricted', undefined, { upgradeFromPurchaseId: 'mine' }, true],
		['cohort', 'Restricted', undefined, { upgradeFromPurchaseId: 'theirs' }, false],
		['cohort', 'Valid', undefined, { upgradeFromPurchaseId: 'mine' }, false],
		['cohort', 'Valid', 'team', {}, true],
		['cohort', 'Valid', undefined, { bulk: 'true' }, true],
		['membership', 'Valid', undefined, {}, true],
	])(
		'asks who owns what once the buyer signs in (%s, %s, bulk %s, %o)',
		async (type, status, bulkCouponId, more, sells) => {
			mocks.product.mockResolvedValueOnce({
				type,
				status: 1,
				fields: { state: 'published', visibility: 'unlisted' },
			})
			mocks.findPurchases.mockResolvedValueOnce([
				{ id: 'mine', status, bulkCouponId },
			])
			mocks.redirect.mockImplementationOnce((url: string) => {
				throw new Error(url)
			})
			const { checkoutHandoff: _, ...params } = searchParams as Record<
				string,
				string
			>
			await expect(
				LoginPage({ searchParams: Promise.resolve({ ...params, ...more }) }),
			).rejects.toThrow(
				sells ? 'checkout.stripe.com' : '/subscribe/already-own?product=',
			)
			expect(mocks.createCheckoutSession).toHaveBeenCalledTimes(sells ? 1 : 0)
		},
	)

	it.each([
		['1', false],
		[undefined, false],
		['2', true],
	])(
		'reads a team order as checkout does, for a product whose teams start at two (%s)',
		async (quantity, team) => {
			const params = {
				...searchParams,
				productId: C5_PRODUCT_ID,
				quantity,
				bulk: 'true',
			}
			await LoginPage({ searchParams: Promise.resolve(params) })
			expect(mocks.createCheckoutSession).toHaveBeenCalledWith(
				expect.objectContaining({ bulk: team }),
				expect.anything(),
				expect.anything(),
			)

			mocks.product.mockResolvedValueOnce({
				type: 'cohort',
				status: 1,
				fields: { state: 'published', visibility: 'unlisted' },
			})
			mocks.findPurchases.mockResolvedValueOnce([
				{ id: 'mine', status: 'Valid', bulkCouponId: undefined },
			])
			mocks.redirect.mockImplementationOnce((url: string) => {
				throw new Error(url)
			})
			await expect(
				LoginPage({ searchParams: Promise.resolve(params) }),
			).rejects.toThrow(
				team ? 'checkout.stripe.com' : '/subscribe/already-own?product=',
			)
		},
	)

	it.each([
		['true', true],
		['false', false],
		[undefined, undefined],
	])(
		'passes on who the order is for, or that nobody said (%s)',
		async (bulk, expected) => {
			await LoginPage({
				searchParams: Promise.resolve({ ...searchParams, bulk }),
			})
			const [params] = mocks.createCheckoutSession.mock.lastCall as unknown as [
				{ bulk?: boolean },
			]
			expect(params.bulk).toBe(expected)
		},
	)

	it('sells a regional owner full access, not another regional place', async () => {
		const { checkoutHandoff: _, ...params } = searchParams as Record<
			string,
			string
		>
		const mine = { id: 'mine', status: 'Restricted', bulkCouponId: null }
		mocks.headers.mockResolvedValue(
			new Headers({ 'x-vercel-ip-country': 'TR' }),
		)
		mocks.findPurchases.mockResolvedValueOnce([mine])
		mocks.getPurchase.mockResolvedValue({
			...mine,
			userId: 'user-actual',
			productId: params.productId,
		})
		await LoginPage({
			searchParams: Promise.resolve({
				...params,
				upgradeFromPurchaseId: 'mine',
			}),
		})
		expect(mocks.createCheckoutSession).toHaveBeenCalledWith(
			expect.objectContaining({
				userId: 'user-actual',
				upgradeFromPurchaseId: 'mine',
				country: 'US',
			}),
			expect.anything(),
			expect.anything(),
		)
	})

	it('passes an absolute same-origin cancel destination to the provider', async () => {
		await LoginPage({
			searchParams: Promise.resolve({
				...searchParams,
				cancelUrl: '/products/test?tab=details#pricing',
			}),
		})

		expect(mocks.createCheckoutSession).toHaveBeenCalledWith(
			expect.objectContaining({
				cancelUrl: 'http://localhost:3000/products/test?tab=details#pricing',
			}),
			expect.anything(),
			expect.anything(),
		)
	})

	it('uses the site root when the callback has no cancel destination', async () => {
		await LoginPage({
			searchParams: Promise.resolve({ ...searchParams, cancelUrl: undefined }),
		})

		expect(mocks.createCheckoutSession).toHaveBeenCalledWith(
			expect.objectContaining({ cancelUrl: 'http://localhost:3000/' }),
			expect.anything(),
			expect.anything(),
		)
	})

	it('does not trust an organization header without a matching membership', async () => {
		mocks.headers.mockResolvedValue(new Headers({ 'x-organization-id': 'header-org' }))
		await LoginPage({ searchParams: Promise.resolve(searchParams) })
		expect(mocks.createCheckoutSession).toHaveBeenCalledWith(
			expect.objectContaining({ organizationId: undefined }),
			expect.anything(),
			expect.anything(),
		)
	})

	it('refuses a buyer blocked after a lost chargeback before Stripe', async () => {
		purchaseBlock.isUserBlockedFromPurchasing.mockResolvedValueOnce(true)
		mocks.getEntitlementsForUser.mockResolvedValue([])

		await LoginPage({ searchParams: Promise.resolve(searchParams) })

		expect(purchaseBlock.isUserBlockedFromPurchasing).toHaveBeenCalledWith(
			'user-actual',
		)
		expect(mocks.createCheckoutSession).not.toHaveBeenCalled()
		expect(mocks.redirect).toHaveBeenCalledWith(
			'/subscribe/error?reason=purchase-blocked',
		)
	})

	it('continues without a coupon used between the initial quote and login callback', async () => {
		const exhausted = {
			...mocks.coupon,
			maxUses: 1,
			usedCount: 1,
			paidCouponUsedUp: true,
		}
		vi.mocked(courseBuilderAdapter.getCoupon).mockResolvedValueOnce(
			exhausted as never,
		)

		await LoginPage({ searchParams: Promise.resolve(searchParams) })

		expect(mocks.createCheckoutSession).toHaveBeenCalledWith(
			expect.objectContaining({ couponId: undefined, usedCouponId: undefined }),
			expect.anything(),
			expect.anything(),
		)
	})

	it('removes an unowned exclusive selector before Stripe checkout', async () => {
		mocks.getEntitlementsForUser.mockResolvedValue([])

		await LoginPage({ searchParams: Promise.resolve(searchParams) })

		expect(mocks.createCheckoutSession).toHaveBeenCalledWith(
			expect.objectContaining({
				couponId: undefined,
				usedCouponId: undefined,
				userId: 'user-actual',
			}),
			expect.anything(),
			expect.objectContaining({
				trustedCountry: expect.stringMatching(/^[A-Z]{2}$/),
			}),
		)
	})

	it('preserves the selector for its entitled owner', async () => {
		mocks.getEntitlementsForUser.mockResolvedValue([mocks.entitlement])

		await LoginPage({ searchParams: Promise.resolve(searchParams) })

		expect(mocks.createCheckoutSession).toHaveBeenCalledWith(
			expect.objectContaining({
				couponId: mocks.merchantCoupon.id,
				usedCouponId: mocks.coupon.id,
				userId: 'user-actual',
			}),
			expect.anything(),
			expect.objectContaining({
				trustedCountry: expect.stringMatching(/^[A-Z]{2}$/),
			}),
		)
	})

	it('replaces callback provenance with the entitlement source coupon', async () => {
		mocks.getEntitlementsForUser.mockResolvedValue([mocks.entitlement])

		await LoginPage({
			searchParams: Promise.resolve({
				...searchParams,
				usedCouponId: 'coupon-untrusted',
			}),
		})

		expect(mocks.createCheckoutSession).toHaveBeenCalledWith(
			expect.objectContaining({
				couponId: mocks.merchantCoupon.id,
				usedCouponId: mocks.coupon.id,
			}),
			expect.anything(),
			expect.objectContaining({
				trustedCountry: expect.stringMatching(/^[A-Z]{2}$/),
			}),
		)
	})

	it('forwards a server-computed bulk coupon after rejecting raw input', async () => {
		mocks.getEntitlementsForUser.mockResolvedValue([mocks.entitlement])
		mocks.resolveServerComputedCheckoutCoupon.mockResolvedValue({
			id: 'merchant-server-bulk',
			type: 'bulk',
		})

		await LoginPage({
			searchParams: Promise.resolve({ ...searchParams, quantity: '5' }),
		})

		expect(mocks.createCheckoutSession).toHaveBeenCalledWith(
			expect.objectContaining({
				couponId: 'merchant-server-bulk',
				usedCouponId: undefined,
				quantity: 5,
			}),
			expect.anything(),
			expect.objectContaining({
				trustedCountry: expect.stringMatching(/^[A-Z]{2}$/),
			}),
		)
	})

	it('rejects the selector when checkout quantity is zero', async () => {
		mocks.getEntitlementsForUser.mockResolvedValue([mocks.entitlement])

		await LoginPage({
			searchParams: Promise.resolve({ ...searchParams, quantity: '0' }),
		})

		expect(mocks.createCheckoutSession).toHaveBeenCalledWith(
			expect.objectContaining({
				couponId: undefined,
				usedCouponId: undefined,
				quantity: 0,
			}),
			expect.anything(),
			expect.objectContaining({
				trustedCountry: expect.stringMatching(/^[A-Z]{2}$/),
			}),
		)
	})

	it('accepts a valid signed Turkey PPP handoff', async () => {
		mocks.resolveServerComputedCheckoutCoupon.mockResolvedValue({
			id: 'merchant-server-ppp-70',
			type: 'ppp',
		})

		await LoginPage({
			searchParams: Promise.resolve({
				...searchParams,
				country: 'TR',
				couponId: mocks.pppMerchantCoupon.id,
				usedCouponId: undefined,
				checkoutHandoff: signedHandoff(),
			}),
		})

		expect(mocks.resolveServerComputedCheckoutCoupon).toHaveBeenCalledWith(
			expect.objectContaining({ country: 'TR' }),
		)
		expect(mocks.createCheckoutSession).toHaveBeenCalledWith(
			expect.objectContaining({
				country: 'TR',
				couponId: 'merchant-server-ppp-70',
				usedCouponId: undefined,
			}),
			expect.anything(),
			expect.objectContaining({
				idempotencyKey: expect.stringMatching(/^aih-login-checkout:/),
				// The signed handoff's country is the trusted one for the hook.
				trustedCountry: 'TR',
			}),
		)
	})

	it('returns the completed checkout receipt on sequential replay', async () => {
		const params = {
			...searchParams,
			country: 'TR',
			couponId: mocks.pppMerchantCoupon.id,
			usedCouponId: undefined,
			checkoutHandoff: signedHandoff(),
		}

		await LoginPage({ searchParams: Promise.resolve(params) })
		await LoginPage({ searchParams: Promise.resolve(params) })

		expect(mocks.createCheckoutSession).toHaveBeenCalledTimes(1)
		expect(mocks.complete).toHaveBeenCalledTimes(1)
		expect(mocks.redirect).toHaveBeenLastCalledWith(
			'https://checkout.stripe.com/c/pay/cs_test_logged_in',
		)
	})

	it('allows exactly one provider call for concurrent handoff consumers', async () => {
		let releaseProvider:
			| ((value: {
					kind: 'success'
					providerSessionId: string
					redirect: string
			  }) => void)
			| undefined
		mocks.createCheckoutSession.mockImplementationOnce(
			() =>
				new Promise((resolve) => {
					releaseProvider = resolve
				}),
		)
		const params = {
			...searchParams,
			country: 'TR',
			couponId: mocks.pppMerchantCoupon.id,
			usedCouponId: undefined,
			checkoutHandoff: signedHandoff(),
		}

		const first = LoginPage({ searchParams: Promise.resolve(params) })
		await vi.waitFor(() => {
			expect(mocks.createCheckoutSession).toHaveBeenCalledTimes(1)
		})
		await LoginPage({ searchParams: Promise.resolve(params) })

		expect(mocks.createCheckoutSession).toHaveBeenCalledTimes(1)
		expect(mocks.redirect).toHaveBeenCalledWith(
			'/subscribe/error?reason=replayed-consuming',
		)
		releaseProvider?.({
			kind: 'success',
			providerSessionId: 'cs_test_logged_in',
			redirect: 'https://checkout.stripe.com/c/pay/cs_test_logged_in',
		})
		await first
	})

	it('rejects replay from another authenticated user', async () => {
		const params = {
			...searchParams,
			country: 'TR',
			couponId: mocks.pppMerchantCoupon.id,
			usedCouponId: undefined,
			checkoutHandoff: signedHandoff(),
		}
		await LoginPage({ searchParams: Promise.resolve(params) })
		mocks.getServerAuthSession.mockResolvedValue({
			session: { user: { id: 'user-other' } },
		})

		await LoginPage({ searchParams: Promise.resolve(params) })

		expect(mocks.createCheckoutSession).toHaveBeenCalledTimes(1)
		expect(mocks.redirect).toHaveBeenCalledWith(
			'/subscribe/error?reason=user-mismatch',
		)
	})

	it('rejects a transferred token without its HttpOnly browser session', async () => {
		mocks.browserSession = 'browser-session-b'

		await LoginPage({
			searchParams: Promise.resolve({
				...searchParams,
				country: 'TR',
				couponId: mocks.pppMerchantCoupon.id,
				usedCouponId: undefined,
				checkoutHandoff: signedHandoff(),
			}),
		})

		expect(mocks.createCheckoutSession).not.toHaveBeenCalled()
		expect(mocks.redirect).toHaveBeenCalledWith(
			'/subscribe/error?reason=browser-mismatch',
		)
	})

	it('releases a typed retryable provider failure so the same user can retry', async () => {
		mocks.createCheckoutSession.mockResolvedValueOnce({
			kind: 'failure',
			failure: { code: 'transient-provider-failure', retryable: true },
		})
		const params = {
			...searchParams,
			country: 'TR',
			couponId: mocks.pppMerchantCoupon.id,
			usedCouponId: undefined,
			checkoutHandoff: signedHandoff(),
		}

		await LoginPage({ searchParams: Promise.resolve(params) })
		await LoginPage({ searchParams: Promise.resolve(params) })

		expect(mocks.redirect).toHaveBeenCalledWith(
			'/subscribe/error?reason=transient-provider-failure',
		)
		expect(mocks.failRetryable).toHaveBeenCalledTimes(1)
		expect(mocks.createCheckoutSession).toHaveBeenCalledTimes(2)
		expect(mocks.complete).toHaveBeenCalledTimes(1)
	})

	it.each([
		['a trusted US header', new Headers({ 'x-vercel-ip-country': 'US' })],
		['no country header', new Headers()],
	])(
		'does not honor forged Turkey country with %s and no valid handoff',
		async (_, callbackHeaders) => {
			mocks.headers.mockResolvedValue(callbackHeaders)

			await LoginPage({
				searchParams: Promise.resolve({
					...searchParams,
					country: 'TR',
					couponId: mocks.pppMerchantCoupon.id,
					usedCouponId: undefined,
				}),
			})

			expect(mocks.resolveServerComputedCheckoutCoupon).toHaveBeenCalledWith(
				expect.objectContaining({ country: 'US' }),
			)
			expect(mocks.createCheckoutSession).toHaveBeenCalledWith(
				expect.objectContaining({
					country: 'US',
					couponId: undefined,
				}),
				expect.anything(),
				expect.objectContaining({ trustedCountry: 'US' }),
			)
		},
	)

	it('does not let an inactive PPP selector authorize the signed country', async () => {
		await LoginPage({
			searchParams: Promise.resolve({
				...searchParams,
				country: 'TR',
				couponId: mocks.inactivePppMerchantCoupon.id,
				usedCouponId: undefined,
				checkoutHandoff: signedHandoff(),
			}),
		})

		expect(mocks.resolveServerComputedCheckoutCoupon).toHaveBeenCalledWith(
			expect.objectContaining({ country: 'US' }),
		)
		expect(mocks.createCheckoutSession).toHaveBeenCalledWith(
			expect.objectContaining({ country: 'US', couponId: undefined }),
			expect.anything(),
			expect.objectContaining({
				idempotencyKey: expect.stringMatching(/^aih-login-checkout:/),
			}),
		)
	})

	it.each([
		[
			'tampered',
			() => {
				const token = signedHandoff()
				return `${token.slice(0, -1)}${token.endsWith('a') ? 'b' : 'a'}`
			},
			{ country: 'TR', productId: searchParams.productId, quantity: '1' },
		],
		[
			'expired',
			() => signedHandoff({ now: new Date(Date.now() - 11 * 60 * 1000) }),
			{ country: 'TR', productId: searchParams.productId, quantity: '1' },
		],
		[
			'product-mismatched',
			() => signedHandoff({ productId: 'product-other' }),
			{ country: 'TR', productId: searchParams.productId, quantity: '1' },
		],
		[
			'quantity-mismatched',
			() => signedHandoff({ quantity: 2 }),
			{ country: 'TR', productId: searchParams.productId, quantity: '1' },
		],
		[
			'country-mismatched',
			() => signedHandoff({ country: 'TR' }),
			{ country: 'TH', productId: searchParams.productId, quantity: '1' },
		],
	] as const)(
		'rejects a %s signed handoff before pricing or provider work',
		async (_, handoff, callbackParams) => {
			await LoginPage({
				searchParams: Promise.resolve({
					...searchParams,
					...callbackParams,
					couponId: mocks.pppMerchantCoupon.id,
					usedCouponId: undefined,
					checkoutHandoff: handoff(),
				}),
			})

			expect(mocks.resolveServerComputedCheckoutCoupon).not.toHaveBeenCalled()
			expect(mocks.createCheckoutSession).not.toHaveBeenCalled()
			expect(mocks.redirect).toHaveBeenCalledWith(
				expect.stringMatching(/^\/subscribe\/error\?reason=invalid-/),
			)
		},
	)

	it('starts no regional checkout for an alumni credit alone', async () => {
		mocks.getEntitlementsForUser.mockResolvedValue([mocks.entitlement])
		mocks.headers.mockResolvedValue(
			new Headers({ 'x-vercel-ip-country': 'CA' }),
		)

		await LoginPage({
			searchParams: Promise.resolve({ ...searchParams, country: 'TR' }),
		})

		expect(mocks.resolveServerComputedCheckoutCoupon).not.toHaveBeenCalled()
		expect(mocks.createCheckoutSession).toHaveBeenCalledWith(
			expect.objectContaining({
				country: 'US',
				couponId: mocks.merchantCoupon.id,
				usedCouponId: mocks.coupon.id,
			}),
			expect.anything(),
			expect.objectContaining({ trustedCountry: 'US' }),
		)
	})

	it('keeps an ineligible signed US PPP region without inventing a coupon', async () => {
		await LoginPage({
			searchParams: Promise.resolve({
				...searchParams,
				country: 'US',
				couponId: mocks.pppMerchantCoupon.id,
				usedCouponId: undefined,
				checkoutHandoff: signedHandoff({ country: 'US' }),
			}),
		})

		expect(mocks.resolveServerComputedCheckoutCoupon).toHaveBeenCalledWith(
			expect.objectContaining({ country: 'US' }),
		)
		expect(mocks.createCheckoutSession).toHaveBeenCalledWith(
			expect.objectContaining({
				country: 'US',
				couponId: undefined,
				usedCouponId: undefined,
			}),
			expect.anything(),
			expect.objectContaining({
				idempotencyKey: expect.stringMatching(/^aih-login-checkout:/),
			}),
		)
	})
})
