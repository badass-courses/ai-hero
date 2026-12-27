import { NextRequest } from 'next/server'
import { AUTHORITATIVE_PPP_OFFER_ID } from '@coursebuilder/commerce/authoritative-price'
import { describe, expect, it, vi } from 'vitest'

import { protectCourseBuilderRequest } from './coursebuilder-request-authorization'

const findMembership = vi.hoisted(() => vi.fn())
vi.mock('@/db', () => ({
	db: { query: { organizationMemberships: { findFirst: findMembership } } },
}))

const protectedMerchantCoupon = {
	id: 'merchant-prior-credit',
	type: 'special credit',
	status: 1,
}
const publicMerchantCoupon = {
	id: 'merchant-public',
	type: 'special',
	status: 1,
}
const pppMerchantCoupon = {
	id: 'merchant-ppp',
	type: 'ppp',
	status: 1,
}
const bulkMerchantCoupon = {
	id: 'merchant-bulk',
	type: 'bulk',
	status: 1,
}
const protectedCoupon = {
	id: 'coupon-prior-credit',
	merchantCouponId: protectedMerchantCoupon.id,
	restrictedToProductId: 'product-crash-course',
	fields: { exclusive: true },
	status: 1,
	expires: null,
	maxUses: -1,
	usedCount: 0,
}
const publicCoupon = {
	id: 'coupon-public',
	merchantCouponId: publicMerchantCoupon.id,
	restrictedToProductId: 'product-crash-course',
	fields: {},
	status: 1,
	expires: null,
	maxUses: -1,
	usedCount: 0,
}
const entitlement = {
	id: 'entitlement-prior-credit',
	userId: 'user-entitled',
	sourceType: 'COUPON',
	sourceId: protectedCoupon.id,
	entitlementType: 'entitlement-type-special-credit',
	deletedAt: null,
	expiresAt: null,
}

const createAdapter = ({ entitled = false } = {}) => ({
	getMerchantCoupon: async (id: string) =>
		[
			protectedMerchantCoupon,
			publicMerchantCoupon,
			pppMerchantCoupon,
			bulkMerchantCoupon,
		].find((coupon) => coupon.id === id) ?? null,
	getCoupon: async (id: string) =>
		[protectedCoupon, publicCoupon].find((coupon) => coupon.id === id) ?? null,
	getEntitlementTypeByName: async () => ({
		id: 'entitlement-type-special-credit',
	}),
	getEntitlementsForUser: async () => (entitled ? [entitlement] : []),
	getPurchase: async (): Promise<any> => null,
	// Only the small course has an upgrade.
	availableUpgradesForProduct: async ([purchase]: any) =>
		purchase.productId === 'product-small' ? [purchase] : [],
})

const protect = (
	request: NextRequest,
	{
		verifiedUserId,
		entitled = false,
		serverComputedMerchantCoupon,
	}: {
		verifiedUserId?: string
		entitled?: boolean
		serverComputedMerchantCoupon?: { id: string; type: string }
	} = {},
) =>
	protectCourseBuilderRequest(request, {
		adapter: createAdapter({ entitled }) as never,
		verifiedUserId,
		resolveServerComputedMerchantCoupon: serverComputedMerchantCoupon
			? vi.fn(async () => serverComputedMerchantCoupon)
			: undefined,
	})

describe('protectCourseBuilderRequest', () => {
	it.each(['GET', 'POST', 'HEAD'])(
		'passes a same-origin cancel destination for guest checkout (%s)',
		async (method) => {
			const url = new URL('https://example.test/api/coursebuilder/checkout/stripe')
			url.searchParams.set('productId', 'product-test')
			url.searchParams.set('cancelUrl', '/products/test?tab=details#pricing')
			const request = new NextRequest(url, {
				method,
				body: method === 'POST' ? 'test-body' : undefined,
			})
			const protectedRequest = await protect(request)

			expect(protectedRequest.nextUrl.searchParams.getAll('cancelUrl')).toEqual([
				'http://localhost:3000/products/test?tab=details#pricing',
			])
			expect(protectedRequest.method).toBe(method)
			if (method === 'POST') expect(await protectedRequest.text()).toBe('test-body')
		},
	)


	it.each([undefined, entitlement.userId])(
		'preserves regional pricing consent on a spent link (buyer: %s)',
		async (verifiedUserId) => {
			const base = createAdapter()
			const productId = 'product-crash-course'
			const adapter = {
				...base,
				getCouponForDisplay: async () => ({
					...publicCoupon,
					maxUses: 1,
					usedCount: 1,
					paidCouponUsedUp: true as const,
				}),
			}
			const onPaidCouponUsedUp = vi.fn()
			const resolveServerComputedMerchantCoupon = vi.fn(async () => ({
				id: 'server-regional',
				type: 'ppp',
			}))
			const options = {
				adapter,
				verifiedUserId,
				onPaidCouponUsedUp,
				resolveServerComputedMerchantCoupon,
			}
			const headers = {
				'x-vercel-ip-country': 'IN',
				'content-type': 'application/json',
			}
			const quote = await protectCourseBuilderRequest(
				new NextRequest(
					'https://example.test/api/coursebuilder/prices-formatted',
					{
						method: 'POST',
						headers,
						body: JSON.stringify({
							productId,
							quantity: 1,
							couponId: publicCoupon.id,
							merchantCoupon: pppMerchantCoupon,
							autoApplyPPP: false,
						}),
					},
				),
				options,
			)
			const body = await quote.json()
			expect(body).toMatchObject({ autoApplyPPP: true })
			expect(body).not.toHaveProperty('couponId')
			expect(body).not.toHaveProperty('merchantCoupon')
			const checkout = await protectCourseBuilderRequest(
				new NextRequest(
					`https://example.test/api/coursebuilder/checkout/stripe?productId=${productId}&quantity=1&couponId=${pppMerchantCoupon.id}&usedCouponId=${publicCoupon.id}&country=BR`,
					{ method: 'POST', headers },
				),
				options,
			)
			expect(resolveServerComputedMerchantCoupon).toHaveBeenCalledWith({
				productId,
				quantity: 1,
				verifiedUserId,
				country: 'IN',
			})
			expect(checkout.nextUrl.searchParams.get('couponId')).toBe(
				'server-regional',
			)
			expect(checkout.nextUrl.searchParams.has('usedCouponId')).toBe(false)
			expect(checkout.nextUrl.searchParams.has('country')).toBe(false)
			expect(onPaidCouponUsedUp).toHaveBeenCalledTimes(2)
		},
	)
	it('replaces both spent selectors with the buyer’s independently entitled credit', async () => {
		const base = createAdapter({ entitled: true })
		const adapter = {
			...base,
			getCouponForDisplay: async (id: string) =>
				id === publicCoupon.id
					? {
							...publicCoupon,
							maxUses: 1,
							usedCount: 1,
							paidCouponUsedUp: true as const,
						}
					: base.getCoupon(id),
		}
		const params = {
			productId: protectedCoupon.restrictedToProductId,
			quantity: 1,
		}
		const onPaidCouponUsedUp = vi.fn()
		const options = {
			adapter,
			verifiedUserId: entitlement.userId,
			onPaidCouponUsedUp,
		}
		const quote = await protectCourseBuilderRequest(
			new NextRequest(
				'https://example.test/api/coursebuilder/prices-formatted',
				{
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({
						...params,
						couponId: publicCoupon.id,
						merchantCoupon: publicMerchantCoupon,
					}),
				},
			),
			options,
		)
		expect(await quote.json()).toMatchObject({
			couponId: protectedCoupon.id,
			merchantCoupon: { id: protectedMerchantCoupon.id },
		})
		const checkout = await protectCourseBuilderRequest(
			new NextRequest(
				`https://example.test/api/coursebuilder/checkout/stripe?productId=${params.productId}&couponId=${publicMerchantCoupon.id}&usedCouponId=${publicCoupon.id}`,
				{ method: 'POST' },
			),
			options,
		)
		expect(checkout.nextUrl.searchParams.get('usedCouponId')).toBe(
			protectedCoupon.id,
		)
		expect(checkout.nextUrl.searchParams.get('couponId')).toBe(
			protectedMerchantCoupon.id,
		)
		expect(onPaidCouponUsedUp).toHaveBeenCalledTimes(2)
	})
	it('removes forged identity and protected input from formatted pricing', async () => {
		const request = new NextRequest(
			'https://aihero.dev/api/coursebuilder/prices-formatted',
			{
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					productId: 'product-crash-course',
					quantity: 1,
					userId: 'user-entitled',
					couponId: protectedCoupon.id,
					merchantCoupon: protectedMerchantCoupon,
				}),
			},
		)

		const protectedRequest = await protect(request)
		const body = await protectedRequest.json()

		expect(body).toEqual({
			productId: 'product-crash-course',
			quantity: 1,
		})
	})

	it('re-enables autoApplyPPP when stripping a PPP selection from formatted pricing', async () => {
		const request = new NextRequest(
			'https://aihero.dev/api/coursebuilder/prices-formatted',
			{
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					productId: 'product-crash-course',
					quantity: 1,
					autoApplyPPP: false,
					merchantCoupon: pppMerchantCoupon,
				}),
			},
		)

		const protectedRequest = await protect(request)
		const body = await protectedRequest.json()

		expect(body).toEqual({
			productId: 'product-crash-course',
			quantity: 1,
			autoApplyPPP: true,
		})
	})

	it('sanitizes supported form-encoded formatted pricing', async () => {
		const form = new URLSearchParams({
			productId: 'product-crash-course',
			quantity: '1',
			userId: entitlement.userId,
			couponId: protectedCoupon.id,
			autoApplyPPP: 'true',
		})
		const request = new NextRequest(
			'https://aihero.dev/api/coursebuilder/prices-formatted',
			{
				method: 'POST',
				headers: {
					'content-type': 'application/x-www-form-urlencoded',
				},
				body: form,
			},
		)

		const protectedRequest = await protect(request)
		const body = await protectedRequest.json()

		expect(protectedRequest.headers.get('content-type')).toBe(
			'application/json',
		)
		expect(body).toEqual({
			productId: 'product-crash-course',
			quantity: 1,
			autoApplyPPP: true,
		})
	})

	it('binds entitled form pricing to the verified user', async () => {
		const form = new URLSearchParams({
			productId: 'product-crash-course',
			quantity: '1',
			userId: 'user-forged',
			couponId: protectedCoupon.id,
		})
		const request = new NextRequest(
			'https://aihero.dev/api/coursebuilder/prices-formatted',
			{
				method: 'POST',
				headers: {
					'content-type': 'application/x-www-form-urlencoded',
				},
				body: form,
			},
		)

		const protectedRequest = await protect(request, {
			verifiedUserId: entitlement.userId,
			entitled: true,
		})
		const body = await protectedRequest.json()

		expect(body).toEqual(
			expect.objectContaining({
				productId: 'product-crash-course',
				quantity: 1,
				userId: entitlement.userId,
				couponId: protectedCoupon.id,
			}),
		)
	})

	it('keeps entitled formatted pricing bound to the verified user', async () => {
		const request = new NextRequest(
			'https://aihero.dev/api/coursebuilder/prices-formatted',
			{
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					productId: 'product-crash-course',
					quantity: 1,
					userId: 'user-forged',
					couponId: protectedCoupon.id,
					merchantCoupon: protectedMerchantCoupon,
				}),
			},
		)

		const protectedRequest = await protect(request, {
			verifiedUserId: entitlement.userId,
			entitled: true,
		})
		const body = await protectedRequest.json()

		expect(body).toEqual(
			expect.objectContaining({
				userId: entitlement.userId,
				couponId: protectedCoupon.id,
				merchantCoupon: protectedMerchantCoupon,
			}),
		)
	})

	it.each([
		{
			name: 'public first and protected last',
			couponIds: [publicMerchantCoupon.id, protectedMerchantCoupon.id],
			expectedCouponId: undefined,
		},
		{
			name: 'protected first and public last',
			couponIds: [protectedMerchantCoupon.id, publicMerchantCoupon.id],
			expectedCouponId: publicMerchantCoupon.id,
		},
	])('normalizes duplicate coupon selectors: $name', async (scenario) => {
		const url = new URL('https://aihero.dev/api/coursebuilder/checkout/stripe')
		url.searchParams.set('productId', 'product-crash-course')
		url.searchParams.set('quantity', '1')
		url.searchParams.set('cancelUrl', '/')
		for (const couponId of scenario.couponIds) {
			url.searchParams.append('couponId', couponId)
		}
		url.searchParams.set('usedCouponId', publicCoupon.id)

		const protectedRequest = await protect(
			new NextRequest(url, { method: 'POST' }),
		)

		expect(protectedRequest.nextUrl.searchParams.getAll('couponId')).toEqual(
			scenario.expectedCouponId ? [scenario.expectedCouponId] : [],
		)
		expect(
			protectedRequest.nextUrl.searchParams.getAll('usedCouponId').length,
		).toBeLessThanOrEqual(1)
	})

	it.each([
		{
			name: 'public first and protected last',
			usedCouponIds: [publicCoupon.id, protectedCoupon.id],
			expectedCouponId: undefined,
		},
		{
			name: 'protected first and public last',
			usedCouponIds: [protectedCoupon.id, publicCoupon.id],
			expectedCouponId: publicMerchantCoupon.id,
		},
	])('normalizes duplicate site coupon provenance: $name', async (scenario) => {
		const url = new URL('https://aihero.dev/api/coursebuilder/checkout/stripe')
		url.searchParams.set('productId', 'product-crash-course')
		url.searchParams.set('quantity', '1')
		url.searchParams.set('cancelUrl', '/')
		url.searchParams.set('couponId', publicMerchantCoupon.id)
		for (const usedCouponId of scenario.usedCouponIds) {
			url.searchParams.append('usedCouponId', usedCouponId)
		}

		const protectedRequest = await protect(
			new NextRequest(url, { method: 'POST' }),
		)

		expect(protectedRequest.nextUrl.searchParams.getAll('couponId')).toEqual(
			scenario.expectedCouponId ? [scenario.expectedCouponId] : [],
		)
		expect(
			protectedRequest.nextUrl.searchParams.getAll('usedCouponId'),
		).toEqual(scenario.expectedCouponId ? [publicCoupon.id] : [])
	})

	it('normalizes duplicate product, quantity, identity, bulk, and upgrade keys', async () => {
		const url = new URL('https://aihero.dev/api/coursebuilder/checkout/stripe')
		for (const [key, value] of [
			['productId', 'product-crash-course'],
			['productId', 'product-other'],
			['quantity', '1'],
			['quantity', '2'],
			['userId', 'user-forged-one'],
			['userId', 'user-forged-two'],
			['bulk', 'false'],
			['bulk', 'true'],
			['upgradeFromPurchaseId', 'purchase-one'],
			['upgradeFromPurchaseId', 'purchase-two'],
			['couponId', protectedMerchantCoupon.id],
			['usedCouponId', protectedCoupon.id],
		] as const) {
			url.searchParams.append(key, value)
		}

		const protectedRequest = await protect(
			new NextRequest(url, { method: 'POST' }),
			{
				verifiedUserId: entitlement.userId,
				entitled: true,
			},
		)
		const params = protectedRequest.nextUrl.searchParams

		expect(params.get('productId')).toBe('product-other')
		expect(params.get('quantity')).toBe('2')
		expect(params.get('userId')).toBe(entitlement.userId)
		expect(params.get('bulk')).toBe('true')
		// A team order never upgrades the buyer's own purchase.
		expect(params.has('upgradeFromPurchaseId')).toBe(false)
		expect(params.has('couponId')).toBe(false)
		expect(params.has('usedCouponId')).toBe(false)
		for (const key of [
			'productId',
			'quantity',
			'couponId',
			'usedCouponId',
			'userId',
			'bulk',
			'upgradeFromPurchaseId',
		]) {
			expect(params.getAll(key).length).toBeLessThanOrEqual(1)
		}
	})

	it.each([undefined, 'owner', 'billing_admin'])(
		'forwards only an authorized checkout organization (%s)',
		async (role) => {
			findMembership.mockResolvedValueOnce(role ? {
				userId: 'buyer', organizationId: 'chosen',
				organizationMembershipRoles: [{ active: true, role: {
					active: true, name: role, organizationId: 'chosen',
				} }],
			} : undefined)
			const request = new NextRequest(
				'https://aihero.dev/api/coursebuilder/checkout/stripe?productId=product-crash-course&userId=claimed-user&organizationId=chosen',
				{ headers: { 'x-organization-id': 'header-org' } },
			)
			const protectedRequest = await protect(request, { verifiedUserId: 'buyer' })
			expect(protectedRequest.nextUrl.searchParams.get('userId')).toBe('buyer')
			expect(protectedRequest.nextUrl.searchParams.get('organizationId')).toBe(role ? 'chosen' : null)
		},
	)

	it('replaces checkout identity with the verified user', async () => {
		const request = new NextRequest(
			'https://aihero.dev/api/coursebuilder/checkout/stripe?productId=product-crash-course&quantity=1&cancelUrl=%2F&userId=user-entitled',
			{ method: 'POST' },
		)

		const protectedRequest = await protect(request, {
			verifiedUserId: 'user-actual',
		})

		expect(protectedRequest.nextUrl.searchParams.get('userId')).toBe(
			'user-actual',
		)
	})

	it('removes a protected checkout selector for an unentitled caller', async () => {
		const request = new NextRequest(
			`https://aihero.dev/api/coursebuilder/checkout/stripe?productId=product-crash-course&quantity=1&cancelUrl=%2F&couponId=${protectedMerchantCoupon.id}&usedCouponId=${protectedCoupon.id}&code=exclusive-code&merchantCoupon=${protectedMerchantCoupon.id}&userId=user-entitled`,
			{ method: 'POST' },
		)

		const protectedRequest = await protect(request)

		expect(protectedRequest.nextUrl.searchParams.has('userId')).toBe(false)
		expect(protectedRequest.nextUrl.searchParams.has('couponId')).toBe(false)
		expect(protectedRequest.nextUrl.searchParams.has('usedCouponId')).toBe(
			false,
		)
		expect(protectedRequest.nextUrl.searchParams.has('code')).toBe(false)
		expect(protectedRequest.nextUrl.searchParams.has('merchantCoupon')).toBe(
			false,
		)
	})

	it('preserves the entitled quantity-one checkout selector', async () => {
		const request = new NextRequest(
			`https://aihero.dev/api/coursebuilder/checkout/stripe?productId=product-crash-course&quantity=1&cancelUrl=%2F&couponId=${protectedMerchantCoupon.id}&usedCouponId=${protectedCoupon.id}`,
			{ method: 'POST' },
		)

		const protectedRequest = await protect(request, {
			verifiedUserId: entitlement.userId,
			entitled: true,
		})

		expect(protectedRequest.nextUrl.searchParams.get('couponId')).toBe(
			protectedMerchantCoupon.id,
		)
		expect(protectedRequest.nextUrl.searchParams.get('usedCouponId')).toBe(
			protectedCoupon.id,
		)
		expect(protectedRequest.nextUrl.searchParams.get('userId')).toBe(
			entitlement.userId,
		)
	})

	it('replaces submitted provenance with the entitlement source coupon', async () => {
		const request = new NextRequest(
			`https://aihero.dev/api/coursebuilder/checkout/stripe?productId=product-crash-course&quantity=1&cancelUrl=%2F&couponId=${protectedMerchantCoupon.id}&usedCouponId=${publicCoupon.id}`,
			{ method: 'POST' },
		)

		const protectedRequest = await protect(request, {
			verifiedUserId: entitlement.userId,
			entitled: true,
		})

		expect(protectedRequest.nextUrl.searchParams.get('couponId')).toBe(
			protectedMerchantCoupon.id,
		)
		expect(protectedRequest.nextUrl.searchParams.get('usedCouponId')).toBe(
			protectedCoupon.id,
		)
	})

	it.each(['quantity=2', 'quantity=1&bulk=true'])('strips an exclusive credit from a team checkout (%s)', async (seats) => {
		const request = new NextRequest(
			`https://aihero.dev/api/coursebuilder/checkout/stripe?productId=product-crash-course&${seats}&cancelUrl=%2F&couponId=${protectedMerchantCoupon.id}&usedCouponId=${protectedCoupon.id}`,
			{ method: 'POST' },
		)

		const protectedRequest = await protect(request, {
			verifiedUserId: entitlement.userId,
			entitled: true,
		})

		expect(protectedRequest.nextUrl.searchParams.has('couponId')).toBe(false)
		expect(protectedRequest.nextUrl.searchParams.has('usedCouponId')).toBe(
			false,
		)
	})

	it.each([1, 2])(
		'removes an exhausted coupon but lets checkout continue for quantity %s',
		async (quantity) => {
			const url = new URL(
				'https://example.test/api/coursebuilder/checkout/stripe',
			)
			url.searchParams.set('productId', 'product-ma254')
			url.searchParams.set('quantity', String(quantity))
			url.searchParams.set('couponId', publicMerchantCoupon.id)
			url.searchParams.set('usedCouponId', publicCoupon.id)
			const paidCouponUsedUp = vi.fn()
			const checkout = await protectCourseBuilderRequest(
				new NextRequest(url, { method: 'POST' }),
				{
					onPaidCouponUsedUp: paidCouponUsedUp,
					resolveServerComputedMerchantCoupon: async () => bulkMerchantCoupon,
					adapter: {
						...createAdapter(),
						getCoupon: async () => ({
							...publicCoupon,
							restrictedToProductId: 'product-ma254',
							maxUses: 1,
							usedCount: 1,
							paidCouponUsedUp: true,
						}),
					},
				},
			)
			expect(paidCouponUsedUp).toHaveBeenCalledOnce()
			expect(checkout.nextUrl.searchParams.get('couponId')).toBe(
				quantity === 2 ? bulkMerchantCoupon.id : null,
			)
			expect(checkout.nextUrl.searchParams.has('usedCouponId')).toBe(false)
		},
	)

	it('keeps ordinary public checkout coupons compatible', async () => {
		const request = new NextRequest(
			`https://aihero.dev/api/coursebuilder/checkout/stripe?productId=product-crash-course&quantity=1&cancelUrl=%2F&couponId=${publicMerchantCoupon.id}&usedCouponId=${publicCoupon.id}`,
			{ method: 'POST' },
		)

		const protectedRequest = await protect(request)

		expect(protectedRequest.nextUrl.searchParams.get('couponId')).toBe(
			publicMerchantCoupon.id,
		)
		expect(protectedRequest.nextUrl.searchParams.get('usedCouponId')).toBe(
			publicCoupon.id,
		)
	})

	it('forwards a server-computed bulk selector after stripping raw input', async () => {
		const request = new NextRequest(
			`https://aihero.dev/api/coursebuilder/checkout/stripe?productId=product-crash-course&quantity=5&bulk=true&cancelUrl=%2F&couponId=${bulkMerchantCoupon.id}`,
			{ method: 'POST' },
		)

		const protectedRequest = await protect(request, {
			serverComputedMerchantCoupon: bulkMerchantCoupon,
		})

		expect(protectedRequest.nextUrl.searchParams.getAll('couponId')).toEqual([
			bulkMerchantCoupon.id,
		])
	})

	it('pins the checkout country when PPP was not selected', async () => {
		const request = new NextRequest(
			`https://aihero.dev/api/coursebuilder/checkout/stripe?productId=product-crash-course&quantity=1&cancelUrl=%2F&couponId=${publicMerchantCoupon.id}&usedCouponId=${publicCoupon.id}`,
			{ method: 'POST', headers: { 'x-vercel-ip-country': 'CZ' } },
		)

		const protectedRequest = await protect(request)

		expect(protectedRequest.nextUrl.searchParams.get('country')).toBe('US')
		expect(protectedRequest.nextUrl.searchParams.get('couponId')).toBe(
			publicMerchantCoupon.id,
		)
	})

	it('never sells a lifted region limit at a regional price', async () => {
		for (const couponId of ['', '&couponId=merchant-ppp']) {
			const protectedRequest = await protectCourseBuilderRequest(
				new NextRequest(
					`https://aihero.dev/api/coursebuilder/checkout/stripe?productId=product-crash-course&quantity=1&cancelUrl=%2F&upgradeFromPurchaseId=purchase-ppp${couponId}`,
					{ method: 'POST', headers: { 'x-vercel-ip-country': 'CZ' } },
				),
				{
					adapter: {
						...createAdapter({}),
						getPurchase: async () => ({
							userId: 'user-owner',
							productId: 'product-crash-course',
							status: 'Restricted',
						}),
					} as never,
					verifiedUserId: 'user-owner',
				},
			)
			expect(protectedRequest.nextUrl.searchParams.getAll('country')).toEqual([
				'US',
			])
		}
	})

	it('keeps the real country when upgrading an owned restricted purchase', async () => {
		const request = new NextRequest(
			'https://aihero.dev/api/coursebuilder/checkout/stripe?productId=product-crash-course&quantity=1&cancelUrl=%2F&upgradeFromPurchaseId=purchase-ppp',
			{ method: 'POST', headers: { 'x-vercel-ip-country': 'CZ' } },
		)

		const protectedRequest = await protectCourseBuilderRequest(request, {
			adapter: {
				...createAdapter({}),
				getPurchase: async (id: string) =>
					id === 'purchase-ppp'
						? {
								userId: 'user-owner',
								productId: 'product-small',
								status: 'Restricted',
							}
						: null,
			} as never,
			verifiedUserId: 'user-owner',
		})

		expect(protectedRequest.nextUrl.searchParams.getAll('country')).toEqual([])
	})

	it.each([
		['a forged purchase id', 'purchase-unknown', 'user-owner'],
		['someone else’s purchase', 'purchase-ppp', 'user-other'],
		['a logged-out caller', 'purchase-ppp', undefined],
		['a purchase with no upgrade to this product', 'purchase-loose', 'user-owner'],
	])(
		'pins the country for an upgrade via %s',
		async (_, upgradeFromPurchaseId, verifiedUserId) => {
			const request = new NextRequest(
				`https://aihero.dev/api/coursebuilder/checkout/stripe?productId=product-crash-course&quantity=1&cancelUrl=%2F&upgradeFromPurchaseId=${upgradeFromPurchaseId}`,
				{ method: 'POST', headers: { 'x-vercel-ip-country': 'CZ' } },
			)

			const protectedRequest = await protectCourseBuilderRequest(request, {
				adapter: {
					...createAdapter({}),
					getPurchase: async (id: string) =>
						({
							'purchase-ppp': {
								userId: 'user-owner',
								productId: 'product-small',
								status: 'Restricted',
							},
							'purchase-loose': {
								userId: 'user-owner',
								productId: 'product-loose',
								status: 'Restricted',
							},
						})[id] ?? null,
				} as never,
				verifiedUserId,
			})

			expect(protectedRequest.nextUrl.searchParams.get('country')).toBe('US')
		},
	)

	it('withholds a server-computed PPP selector when PPP was not selected', async () => {
		const request = new NextRequest(
			`https://aihero.dev/api/coursebuilder/checkout/stripe?productId=product-crash-course&quantity=1&cancelUrl=%2F&couponId=${protectedMerchantCoupon.id}`,
			{ method: 'POST', headers: { 'x-vercel-ip-country': 'CZ' } },
		)

		const protectedRequest = await protect(request, {
			serverComputedMerchantCoupon: pppMerchantCoupon,
		})

		expect(protectedRequest.nextUrl.searchParams.has('couponId')).toBe(false)
		expect(protectedRequest.nextUrl.searchParams.get('country')).toBe('US')
	})

	it('strips raw PPP until server pricing revalidates it', async () => {
		const request = new NextRequest(
			`https://aihero.dev/api/coursebuilder/checkout/stripe?productId=product-crash-course&quantity=1&cancelUrl=%2F&couponId=${pppMerchantCoupon.id}`,
			{ method: 'POST' },
		)

		const protectedRequest = await protect(request)

		expect(protectedRequest.nextUrl.searchParams.has('couponId')).toBe(false)
	})

	it('ignores forged caller country when server pricing reselects PPP', async () => {
		const resolveServerComputedMerchantCoupon = vi.fn(
			async () => pppMerchantCoupon,
		)
		const request = new NextRequest(
			`https://aihero.dev/api/coursebuilder/checkout/stripe?productId=product-crash-course&quantity=1&country=IN&cancelUrl=%2F&couponId=${pppMerchantCoupon.id}`,
			{
				method: 'POST',
				headers: { 'x-vercel-ip-country': 'US' },
			},
		)

		const protectedRequest = await protectCourseBuilderRequest(request, {
			adapter: createAdapter() as never,
			resolveServerComputedMerchantCoupon,
		})

		expect(resolveServerComputedMerchantCoupon).toHaveBeenCalledWith(
			expect.objectContaining({ country: 'US' }),
		)
		expect(protectedRequest.nextUrl.searchParams.getAll('country')).toEqual([])
		expect(protectedRequest.nextUrl.searchParams.get('couponId')).toBe(
			pppMerchantCoupon.id,
		)
	})

	it.each([
		['IN', 'DE'],
		['DE', 'IN'],
	])(
		'removes divergent duplicate country values %s then %s before legacy parsing',
		async (firstCountry, lastCountry) => {
			const resolveServerComputedMerchantCoupon = vi.fn(
				async () => pppMerchantCoupon,
			)
			const url = new URL(
				'https://aihero.dev/api/coursebuilder/checkout/stripe',
			)
			url.searchParams.set('productId', 'product-crash-course')
			url.searchParams.set('quantity', '1')
			url.searchParams.append('country', firstCountry)
			url.searchParams.append('country', lastCountry)
			url.searchParams.set('cancelUrl', '/')
			url.searchParams.set('couponId', pppMerchantCoupon.id)

			const protectedRequest = await protectCourseBuilderRequest(
				new NextRequest(url, {
					method: 'POST',
					headers: { 'x-vercel-ip-country': 'CA' },
				}),
				{
					adapter: createAdapter() as never,
					resolveServerComputedMerchantCoupon,
				},
			)

			expect(resolveServerComputedMerchantCoupon).toHaveBeenCalledWith(
				expect.objectContaining({ country: 'CA' }),
			)
			expect(protectedRequest.nextUrl.searchParams.getAll('country')).toEqual(
				[],
			)
		},
	)

	it('forwards PPP selected again by server pricing', async () => {
		const request = new NextRequest(
			`https://aihero.dev/api/coursebuilder/checkout/stripe?productId=product-crash-course&quantity=1&cancelUrl=%2F&couponId=${pppMerchantCoupon.id}`,
			{ method: 'POST' },
		)

		const protectedRequest = await protect(request, {
			serverComputedMerchantCoupon: pppMerchantCoupon,
		})

		expect(protectedRequest.nextUrl.searchParams.getAll('couponId')).toEqual([
			pppMerchantCoupon.id,
		])
	})

	it.each([publicMerchantCoupon, bulkMerchantCoupon])(
		'strips a raw $type selector so the server can recompute pricing',
		async (merchantCoupon) => {
			const request = new NextRequest(
				`https://aihero.dev/api/coursebuilder/checkout/stripe?productId=product-crash-course&quantity=5&bulk=true&cancelUrl=%2F&couponId=${merchantCoupon.id}`,
				{ method: 'POST' },
			)

			const protectedRequest = await protect(request)

			expect(protectedRequest.nextUrl.searchParams.has('couponId')).toBe(false)
			expect(protectedRequest.nextUrl.searchParams.get('quantity')).toBe('5')
			expect(protectedRequest.nextUrl.searchParams.get('bulk')).toBe('true')
		},
	)

	describe('an authoritative-priced product', () => {
		const C5 = 'product-s00zs'
		const resolve = vi.fn(async () => bulkMerchantCoupon)
		const protectC5 = (request: NextRequest) =>
			protectCourseBuilderRequest(request, {
				adapter: createAdapter({ entitled: true }) as never,
				verifiedUserId: 'user-entitled',
				authoritativeProductIds: new Set([C5]),
				resolveServerComputedMerchantCoupon: resolve,
			})
		const pricesFormatted = (body: Record<string, unknown>) =>
			new NextRequest('https://aihero.dev/api/coursebuilder/prices-formatted', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ productId: C5, quantity: 1, ...body }),
			})

		it('keeps only the PPP consent on formatted pricing', async () => {
			const consent = await protectC5(
				pricesFormatted({
					merchantCoupon: { id: AUTHORITATIVE_PPP_OFFER_ID },
					couponId: protectedCoupon.id,
					code: 'FORGED',
					country: 'IN',
					upgradeFromPurchaseId: 'purchase-crash-course',
				}),
			)
			expect(await consent.json()).toEqual({
				productId: C5,
				quantity: 1,
				userId: 'user-entitled',
				merchantCoupon: { id: AUTHORITATIVE_PPP_OFFER_ID },
			})

			const forged = await protectC5(
				pricesFormatted({ merchantCoupon: protectedMerchantCoupon }),
			)
			expect(await forged.json()).toEqual({
				productId: C5,
				quantity: 1,
				userId: 'user-entitled',
			})
		})

		it.each([
			[1, 'false'],
			[2, 'true'],
		])('sells %i seat(s) with the team choice as bulk=%s', async (quantity, bulk) => {
			const { nextUrl } = await protectC5(
				new NextRequest(
					`https://aihero.dev/api/coursebuilder/checkout/stripe?productId=${C5}&quantity=${quantity}&bulk=true`,
					{ method: 'POST' },
				),
			)
			expect(nextUrl.searchParams.get('bulk')).toBe(bulk)
		})

		it('keeps only the PPP consent at checkout and attaches no server coupon', async () => {
			const checkout = (couponId: string) =>
				protectC5(
					new NextRequest(
						`https://aihero.dev/api/coursebuilder/checkout/stripe?productId=${C5}&quantity=5&couponId=${couponId}&usedCouponId=${protectedCoupon.id}&upgradeFromPurchaseId=purchase-crash-course`,
						{ method: 'POST' },
					),
				)
			const consent = await checkout(AUTHORITATIVE_PPP_OFFER_ID)
			expect(consent.nextUrl.searchParams.get('couponId')).toBe(
				AUTHORITATIVE_PPP_OFFER_ID,
			)
			expect(consent.nextUrl.searchParams.has('usedCouponId')).toBe(false)
			expect(consent.nextUrl.searchParams.has('upgradeFromPurchaseId')).toBe(
				false,
			)

			const forged = await checkout(protectedMerchantCoupon.id)
			expect(forged.nextUrl.searchParams.has('couponId')).toBe(false)
			expect(forged.nextUrl.searchParams.get('quantity')).toBe('5')
			expect(resolve).not.toHaveBeenCalled()
		})
	})
})
