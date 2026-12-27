import type { ReactElement } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
	authorizeExclusiveCouponSelection: vi.fn(async () => ({
		authorized: false,
		requestedPPP: true,
	})),
	browserSession: 'test-browser-session',
	cookies: vi.fn(async () => ({
		get: vi.fn((name: string) =>
			name === '__Host-aih_checkout_login_session'
				? { value: 'test-browser-session' }
				: undefined,
		),
	})),
	handoffIssue: vi.fn(async () => undefined),
	headers: vi.fn(async () => new Headers()),
	quote: vi.fn(
		async (_order: {
			quantity: number
			usedCouponId?: string
		}): Promise<number | undefined> => undefined,
	),
	redirect: vi.fn((url: string) => url),
	findPurchases: vi.fn(async (): Promise<unknown[]> => []),
	session: vi.fn(
		async (): Promise<unknown> => ({ session: null, ability: null }),
	),
}))

vi.mock('@/components/brand/logo', () => ({ Logo: () => null }))
vi.mock('@/components/layout-client', () => ({ default: () => null }))
vi.mock('@/components/login', () => ({ Login: () => null }))
vi.mock('@/db', () => ({
	courseBuilderAdapter: {},
	db: { query: { purchases: { findMany: mocks.findPurchases } } },
}))
vi.mock('@/db/schema', () => ({ purchases: {} }))
vi.mock('@/env.mjs', () => ({
	env: {
		COURSEBUILDER_URL: 'https://www.aihero.dev',
		NEXTAUTH_SECRET: 'test_nextauth_secret',
	},
}))
vi.mock('@/lib/exclusive-coupon-authorization', () => ({
	authorizeExclusiveCouponSelection:
		mocks.authorizeExclusiveCouponSelection,
}))
vi.mock('@/lib/checkout-login-quote', () => ({
	quoteBeforeSignIn: mocks.quote,
}))
vi.mock('@/lib/checkout-login-handoff-store', () => ({
	checkoutLoginHandoffStore: { issue: mocks.handoffIssue },
}))
vi.mock('@/lib/product-data.server', () => ({
	getProduct: vi.fn(async () => ({
		id: 'product-crash-course',
		type: 'cohort',
	})),
}))
vi.mock('@/lib/subscriptions', () => ({
	getSubscriptionStatus: vi.fn(async () => ({ hasActiveSubscription: false })),
}))
vi.mock('@/server/auth', () => ({
	getProviders: vi.fn(() => []),
	getServerAuthSession: mocks.session,
}))
vi.mock('next/headers', () => ({
	cookies: mocks.cookies,
	headers: mocks.headers,
}))
vi.mock('next/navigation', () => ({ redirect: mocks.redirect }))

const couponTryRefused = vi.hoisted(() => vi.fn(async (_code: unknown) => false))
vi.mock('@/lib/coupon-tries', () => ({ couponTryRefused }))

import { hashCheckoutLoginBrowserSession } from '@/lib/checkout-login-browser-session'
import {
	hashCheckoutLoginHandoffNonce,
	verifyCheckoutLoginHandoff,
} from '@/lib/checkout-login-handoff'

import {
	alreadyOwnPath,
	INVALID_QUANTITY_PATH,
	REGIONAL_TEAM_NOT_ALLOWED_PATH,
} from '@/lib/purchase-guardrails'

import VerifyLoginPage from './page'

const checkoutParams = {
	productId: 'product-crash-course',
	quantity: '1',
	bulk: 'false',
	cancelUrl: '/',
	couponId: 'merchant-active-ppp',
	country: 'US',
}

function callbackUrlFrom(result: unknown) {
	const layout = result as ReactElement<{
		children: ReactElement<{ callbackUrl: string }>
	}>
	return new URL(layout.props.children.props.callbackUrl)
}

describe('verify-login checkout handoff', () => {
	beforeEach(() => {
		vi.clearAllMocks()
		mocks.cookies.mockResolvedValue({
			get: vi.fn((name: string) =>
				name === '__Host-aih_checkout_login_session'
					? { value: mocks.browserSession }
					: undefined,
			),
		})
		mocks.authorizeExclusiveCouponSelection.mockResolvedValue({
			authorized: false,
			requestedPPP: true,
		})
		mocks.findPurchases.mockResolvedValue([])
		mocks.session.mockResolvedValue({ session: null, ability: null })
	})

	it.each([
		{ trustedCountry: 'TR', forgedCountry: 'US' },
		{ trustedCountry: 'US', forgedCountry: 'TR' },
	])(
		'signs trusted $trustedCountry instead of query $forgedCountry',
		async ({ trustedCountry, forgedCountry }) => {
			mocks.headers.mockResolvedValue(
				new Headers({ 'x-vercel-ip-country': trustedCountry }),
			)

			const result = await VerifyLoginPage({
				searchParams: Promise.resolve({
					...checkoutParams,
					country: forgedCountry,
				}),
			})
			const callbackUrl = callbackUrlFrom(result)
			const token = callbackUrl.searchParams.get('checkoutHandoff')

			expect(callbackUrl.searchParams.get('country')).toBe(trustedCountry)
			expect(token).toBeTruthy()
			const verification = verifyCheckoutLoginHandoff({
				token,
				secret: 'test_nextauth_secret',
				expected: {
					country: trustedCountry,
					productId: checkoutParams.productId,
					quantity: 1,
				},
			})
			expect(verification).toMatchObject({
				valid: true,
				payload: { country: trustedCountry, pppSelected: true },
			})
			if (!verification.valid) throw new Error('expected valid handoff')
			expect(mocks.handoffIssue).toHaveBeenCalledWith(
				expect.objectContaining({
					nonceHash: hashCheckoutLoginHandoffNonce(
						verification.payload.nonce,
					),
					browserSessionHash: hashCheckoutLoginBrowserSession(
						mocks.browserSession,
					),
					payload: verification.payload,
				}),
			)
		},
	)

	it.each([25_000, undefined])(
		'signs the price they clicked (%s) into the handoff',
		async (cents) => {
			mocks.headers.mockResolvedValue(
				new Headers({ 'x-vercel-ip-country': 'TR' }),
			)
			mocks.quote.mockResolvedValueOnce(cents)
			const callbackUrl = callbackUrlFrom(
				await VerifyLoginPage({
					searchParams: Promise.resolve({
						...checkoutParams,
						usedCouponId: 'coupon-from-link',
					}),
				}),
			)
			expect(mocks.quote).toHaveBeenCalledWith({
				productId: checkoutParams.productId,
				quantity: 1,
				country: 'TR',
				couponId: checkoutParams.couponId,
				usedCouponId: 'coupon-from-link',
				upgradeFromPurchaseId: undefined,
			})
			const verification = verifyCheckoutLoginHandoff({
				token: callbackUrl.searchParams.get('checkoutHandoff'),
				secret: 'test_nextauth_secret',
				expected: {
					country: 'TR',
					productId: checkoutParams.productId,
					quantity: 1,
				},
			})
			if (!verification.valid) throw new Error('expected valid handoff')
			expect(verification.payload.quotedTotalCents).toBe(cents)
		},
	)

	it.each([
		['23920', 23_920],
		['0', 25_000],
		['23920.5', 25_000],
		['soon', 25_000],
	])(
		'signs the total their page showed (%s), or else our own',
		async (shownTotalCents, signed) => {
			mocks.quote.mockResolvedValue(25_000)
			await VerifyLoginPage({
				searchParams: Promise.resolve({ ...checkoutParams, shownTotalCents }),
			})
			mocks.quote.mockResolvedValue(undefined)
			expect(mocks.handoffIssue).toHaveBeenCalledWith(
				expect.objectContaining({
					payload: expect.objectContaining({ quotedTotalCents: signed }),
				}),
			)
		},
	)

	it('asks the price of all the seats they chose', async () => {
		// No regional price: that is for one seat only.
		mocks.authorizeExclusiveCouponSelection.mockResolvedValueOnce({
			authorized: false,
			requestedPPP: false,
		})
		await VerifyLoginPage({
			searchParams: Promise.resolve({
				...checkoutParams,
				couponId: undefined,
				quantity: '4',
				bulk: 'true',
			}),
		})
		expect(mocks.quote).toHaveBeenCalledWith(
			expect.objectContaining({ quantity: 4 }),
		)
	})

	it('does not read a refused coupon, but keeps it for after sign-in', async () => {
		const run = () =>
			VerifyLoginPage({
				searchParams: Promise.resolve({
					...checkoutParams,
					usedCouponId: 'coupon_known',
				}),
			})
		await run()
		expect(mocks.authorizeExclusiveCouponSelection).toHaveBeenLastCalledWith(
			expect.objectContaining({ requestedSiteCouponId: 'coupon_known' }),
		)
		couponTryRefused.mockResolvedValueOnce(true)
		const callbackUrl = callbackUrlFrom(await run())
		expect(couponTryRefused).toHaveBeenLastCalledWith('coupon_known')
		expect(mocks.authorizeExclusiveCouponSelection).toHaveBeenLastCalledWith(
			expect.objectContaining({ requestedSiteCouponId: undefined }),
		)
		expect(
			mocks.quote.mock.calls.map(([order]) => order.usedCouponId),
		).toEqual(['coupon_known', undefined])
		expect(callbackUrl.searchParams.get('usedCouponId')).toBe('coupon_known')
	})

	it.each([
		[
			{ upgradeFromPurchaseId: 'purchase-1' },
			'Log in to get your upgrade price',
			'Use the email you bought with.',
		],
		[
			{},
			'Log in to join',
			'We’ll create an account for you if you don’t already have one.',
		],
	])('says why to log in (%o)', async (more, title, subtitle) => {
		const page = (await VerifyLoginPage({
			searchParams: Promise.resolve({ ...checkoutParams, ...more }),
		})) as ReactElement<{ children: ReactElement }>
		expect(page.props.children.props).toMatchObject({ title, subtitle })
		expect(
			Object.fromEntries(callbackUrlFrom(page).searchParams),
		).toMatchObject(more)
		expect(mocks.findPurchases).not.toHaveBeenCalled()
	})

	it('bootstraps an HttpOnly browser session before issuing a handoff', async () => {
		mocks.cookies.mockResolvedValue({
			get: vi.fn(
				(_name: string): { value: string } | undefined => undefined,
			),
		})
		const redirectError = new Error('redirected')
		mocks.redirect.mockImplementationOnce(() => {
			throw redirectError
		})

		await expect(
			VerifyLoginPage({
				searchParams: Promise.resolve(checkoutParams),
			}),
		).rejects.toBe(redirectError)

		expect(mocks.redirect).toHaveBeenCalledWith(
			expect.stringMatching(
				/^\/subscribe\/verify-login\/browser-session\?returnTo=/,
			),
		)
		expect(mocks.handoffIssue).not.toHaveBeenCalled()
	})

	describe('duplicate purchase guard and regional team orders', () => {
		const stripeUrl = 'https://checkout.stripe.com/c/pay/cs_test_abc'
		const signedIn = () =>
			mocks.session.mockResolvedValue({
				session: { user: { id: 'user-1' } },
				ability: null,
			})
		const run = (params: Record<string, string>) =>
			VerifyLoginPage({
				searchParams: Promise.resolve({
					...checkoutParams,
					checkoutUrl: stripeUrl,
					...params,
				}),
			})
		const NOT_PPP = { authorized: true, requestedPPP: false }

		it('q1 Valid holder is told they already have it', async () => {
			signedIn()
			mocks.authorizeExclusiveCouponSelection.mockResolvedValue(NOT_PPP)
			mocks.findPurchases.mockResolvedValue([
				{ status: 'Valid', bulkCouponId: null },
			])
			expect(await run({ quantity: '1', couponId: '' })).toBe(
				alreadyOwnPath(checkoutParams.productId),
			)
		})

		it.each([
			['one seat for a team', 'Valid', { bulk: 'true' }],
			[
				'a regional holder lifting the limit',
				'Restricted',
				{ upgradeFromPurchaseId: 'purchase-1' },
			],
		])('lets through %s', async (_, status, more) => {
			signedIn()
			mocks.authorizeExclusiveCouponSelection.mockResolvedValue(NOT_PPP)
			mocks.findPurchases.mockResolvedValue([
				{ id: 'purchase-1', status, bulkCouponId: null },
			])
			expect(await run({ quantity: '1', couponId: '', ...more })).toBe(
				stripeUrl,
			)
		})

		it('q2 Valid holder is allowed through to checkout', async () => {
			signedIn()
			mocks.authorizeExclusiveCouponSelection.mockResolvedValue(NOT_PPP)
			mocks.findPurchases.mockResolvedValue([
				{ status: 'Valid', bulkCouponId: null },
			])
			expect(await run({ quantity: '2', couponId: '' })).toBe(stripeUrl)
		})

		it('q2 with a regional coupon is refused with the reason, for a guarded type and a signed-in holder', async () => {
			signedIn()
			mocks.findPurchases.mockResolvedValue([
				{ status: 'Valid', bulkCouponId: null },
			])
			expect(await run({ quantity: '2' })).toBe(REGIONAL_TEAM_NOT_ALLOWED_PATH)
		})

		it('q2 with a regional coupon is refused for a signed-out buyer too', async () => {
			expect(await run({ quantity: '5' })).toBe(REGIONAL_TEAM_NOT_ALLOWED_PATH)
		})

		it.each([
			[
				'https://www.aihero.dev/subscribe/error?reason=checkout-unavailable',
				'/subscribe/error?reason=checkout-unavailable',
			],
			[
				'https://elsewhere.test/subscribe/error?reason=checkout-unavailable',
				'/subscribe/error?reason=invalid-expired',
			],
			['https://www.aihero.dev/', '/subscribe/error?reason=invalid-expired'],
		])('sends a buyer whose checkout came back as %s to %s', async (from, to) => {
			signedIn()
			mocks.authorizeExclusiveCouponSelection.mockResolvedValue(NOT_PPP)
			mocks.findPurchases.mockResolvedValue([])
			expect(
				await run({ quantity: '1', couponId: '', checkoutUrl: from }),
			).toBe(to)
		})

		it.each(['0', '2.5', '1e1', '-1', 'abc'])(
			'refuses quantity %s',
			async (quantity) => {
				expect(await run({ quantity })).toBe(INVALID_QUANTITY_PATH)
			},
		)
	})
})
