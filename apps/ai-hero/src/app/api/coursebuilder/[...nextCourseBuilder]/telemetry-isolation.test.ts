import { beforeEach, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
const mocks = vi.hoisted(() => ({
	emit: vi.fn(),
	log: vi.fn(),
	settle: vi.fn(),
	retrieve: vi.fn(),
	core: vi.fn(),
	legacy: vi.fn(),
	authoritativeQuote: undefined as true | undefined,
	decision: 'new_purchase',
	paidCouponUsedUp: undefined as true | undefined,
}))
vi.mock('@/coursebuilder/course-builder-config', () => ({
	GET: mocks.core,
	POST: mocks.core,
	commercePricingHandlers: { GET: mocks.legacy, POST: mocks.legacy },
}))
vi.mock('@/coursebuilder/protect-commerce-request', () => ({
	protectCommerceRequest: async (request: NextRequest) => ({
		request,
		userId: 'user_fixture',
		paidCouponUsedUp: mocks.paidCouponUsedUp,
		authoritativeQuote: mocks.authoritativeQuote,
	}),
	isProtectedCommerceRequest: (request: NextRequest) =>
		!request.nextUrl.pathname.includes('/webhook/'),
	authoritativeCheckoutProduct: (request: NextRequest) =>
		request.nextUrl.pathname.includes('/checkout/') &&
		request.nextUrl.searchParams.get('productId') === 'c5-fixture'
			? 'c5-fixture'
			: null,
}))
vi.mock('@/coursebuilder/stripe-provider', () => ({
	stripeProvider: {
		options: {
			paymentsAdapter: {
				stripe: {
					webhooks: { constructEvent: (body: string) => JSON.parse(body) },
					checkout: { sessions: { retrieve: mocks.retrieve } },
				},
			},
		},
	},
}))
vi.mock('@/inngest/inngest.server', () => ({ inngest: { send: vi.fn() } }))
vi.mock('@/lib/c5-pricing/checkout-siblings', () => ({
	createdCheckoutSessionId: () => 'cs_test_created',
}))
vi.mock('@/lib/c5-pricing/server-checkout', () => ({
	expireC5SiblingSessions: vi.fn(),
}))
vi.mock('@/lib/c5-pricing/trusted-country', () => ({
	trustedCountryFromHeaders: () => null,
	withTrustedPricingCountry: (_country: unknown, run: () => unknown) => run(),
}))
vi.mock('@/server/with-skill', () => ({
	withSkill: (handler: unknown) => handler,
}))
vi.mock('@/lib/buy-path/server', () => ({ emitBuyPath: mocks.emit }))
vi.mock('@/lib/buy-path/legacy-logger', () => ({
	installBuyPathLegacyAliases: vi.fn(),
}))
vi.mock('@/lib/buy-path/checkout-context', () => ({
	withCheckoutTelemetry: async (_pre: unknown, run: () => unknown) => ({
		value: await run(),
		decisionKind: mocks.decision,
	}),
}))
vi.mock('@/lib/c5-pricing/gift-settlement', () => ({
	settleGiftSession: mocks.settle,
}))
vi.mock('@/server/logger', () => ({
	log: { error: mocks.log, info: vi.fn() },
}))
import { stopIfPriceWentUp } from '@/lib/checkout-quoted-total'

import { GET, POST } from './route'
const session = {
	id: 'cs_test_gift',
	amount_total: 90650,
	metadata: { productId: 'product_fixture', userId: 'user_fixture' },
}
beforeEach(() => {
	vi.resetAllMocks()
	mocks.paidCouponUsedUp = undefined
	mocks.authoritativeQuote = undefined
	mocks.decision = 'new_purchase'
	mocks.core.mockResolvedValue(new Response(null, { status: 200 }))
	mocks.retrieve.mockResolvedValue(session)
	mocks.emit.mockResolvedValue(undefined)
	mocks.settle.mockResolvedValue(undefined)
	mocks.log.mockResolvedValue(undefined)
})
const webhook = () =>
	new NextRequest('http://localhost/api/coursebuilder/webhook/stripe', {
		method: 'POST',
		headers: { 'stripe-signature': 'fixture-signature' },
		body: JSON.stringify({
			type: 'checkout.session.completed',
			created: 1767225600,
			data: { object: session },
		}),
	})
it.each([false, true])(
	'settles gift slots even if telemetry throws (log also throws: %s)',
	async (logThrows) => {
		mocks.emit.mockRejectedValue(new Error('telemetry unavailable'))
		if (logThrows) mocks.log.mockRejectedValue(new Error('log unavailable'))
		const response = await POST(webhook())
		expect(response.status).toBe(200)
		expect(mocks.settle).toHaveBeenCalledWith(session)
		expect(mocks.retrieve).toHaveBeenCalledWith(session.id)
	},
)
it('reads the amount from the completed webhook, not a telemetry retrieval', async () => {
	await POST(webhook())
	expect(mocks.emit).toHaveBeenCalledWith(
		expect.objectContaining({ buyPathId: session.id }),
		'webhook_received',
		{ amountCents: 90650 },
	)
})
it.each([
	['POST', 'c5-fixture'],
	['POST', 'product_fixture'],
	['GET', 'c5-fixture'],
	['GET', 'product_fixture'],
])('says so when a checkout costs more (%s, %s)', async (method, productId) => {
	const handler = productId === 'c5-fixture' ? mocks.core : mocks.legacy
	handler.mockImplementation(async () => {
		try {
			stopIfPriceWentUp({ expectedTotalCents: '29900' })
		} catch {
			return Response.redirect('http://localhost/subscribe/error', 303)
		}
		return new Response('to Stripe')
	})
	const buy = (shownTotalCents: string) =>
		(method === 'GET' ? GET : POST)(
			new NextRequest(
				`http://localhost/api/coursebuilder/checkout/stripe?${new URLSearchParams({ productId, shownTotalCents })}`,
				{ method },
			),
			{} as never,
		)
	const told = await buy('23920')
	expect(told.status).toBe(303)
	expect(told.headers.get('location')).toBe(
		'http://localhost/subscribe/price-went-up?shownTotalCents=23920&totalCents=29900&cancelUrl=',
	)
	for (const total of ['29900', '30000', ''])
		expect(await (await buy(total)).text()).toBe('to Stripe')
})
it.each([true, false])(
	'strips content on price refresh (authoritative: %s)',
	async (authoritative) => {
		mocks.authoritativeQuote = authoritative || undefined
		const handler = authoritative ? mocks.core : mocks.legacy
		handler.mockResolvedValue(
			Response.json({
				calculatedPrice: 89,
				resources: [
					{
						resource: {
							type: 'event-series',
							fields: { body: 'PRIVATE_BODY' },
						},
					},
				],
				fields: {
					attendeeInstructions: 'PRIVATE_JOIN',
					location: 'PRIVATE_LOCATION',
				},
			}),
		)
		const response = await POST(
			new NextRequest('http://localhost/api/coursebuilder/prices-formatted', {
				method: 'POST',
			}),
		)
		expect(await response.json()).toEqual({
			calculatedPrice: 89,
			resources: [],
			fields: {},
		})
	},
)

it('keeps a used-coupon quote successful and exposes the notice to the buy box', async () => {
	mocks.paidCouponUsedUp = true
	mocks.legacy.mockResolvedValue(Response.json({ calculatedPrice: 74.75 }))
	const response = await POST(
		new NextRequest('http://localhost/api/coursebuilder/prices-formatted', {
			method: 'POST',
		}),
	)
	expect(response.status).toBe(200)
	expect(await response.json()).toEqual({
		calculatedPrice: 74.75,
		paidCouponUsedUp: true,
	})
})

it.each(['/checkout/stripe?productId=c5-fixture', '/prices-formatted'])(
	'uses the core handler for authoritative requests: %s',
	async (path) => {
		if (path === '/prices-formatted') mocks.authoritativeQuote = true
		await POST(
			new NextRequest(`http://localhost/api/coursebuilder${path}`, {
				method: 'POST',
			}),
		)
		expect(mocks.core).toHaveBeenCalledOnce()
		expect(mocks.legacy).not.toHaveBeenCalled()
	},
)

it('redirects checkout without a Stripe retrieval and keeps the captured decision', async () => {
	mocks.legacy.mockResolvedValue(
		new Response(null, {
			status: 303,
			headers: { location: 'https://checkout.stripe.com/c/pay/fixture' },
		}),
	)
	const response = await POST(
		new NextRequest(
			'http://localhost/api/coursebuilder/checkout/stripe?productId=product_fixture',
			{ method: 'POST' },
		),
	)
	expect(response.status).toBe(303)
	expect(mocks.retrieve).not.toHaveBeenCalled()
	expect(mocks.emit).toHaveBeenCalledWith(
		expect.objectContaining({ buyPathId: 'cs_test_created' }),
		'checkout_created',
		expect.objectContaining({ decisionKind: 'new_purchase' }),
	)
	const call = mocks.emit.mock.calls.find(
		([, step]) => step === 'checkout_created',
	)
	expect(call?.[2]).not.toHaveProperty('amountCents')
	expect(response.headers.get('set-cookie')).toContain('buy_path_session=')
})

it.each([
	['closed', 'c5-fixture', '/subscribe/error?reason=enrollment-closed'],
	['not-open', 'c5-fixture', '/subscribe/error?reason=enrollment-not-open'],
	['held', 'c5-fixture', '/generic'],
	['closed', 'product_fixture', '/generic'],
])(
	'sends a %s decision for %s to %s',
	async (decision, productId, destination) => {
		mocks.decision = decision
		const generic = () =>
			new Response(null, {
				status: 303,
				headers: { location: 'http://localhost/generic' },
			})
		mocks.core.mockResolvedValue(generic())
		mocks.legacy.mockResolvedValue(generic())
		const response = await POST(
			new NextRequest(
				`http://localhost/api/coursebuilder/checkout/stripe?productId=${productId}`,
				{ method: 'POST' },
			),
		)
		expect(response.status).toBe(303)
		expect(response.headers.get('location')).toBe(
			`http://localhost${destination}`,
		)
	},
)
