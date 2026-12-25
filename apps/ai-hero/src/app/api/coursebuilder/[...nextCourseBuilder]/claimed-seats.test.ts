import { NextRequest } from 'next/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import * as route from './route'

const mocks = vi.hoisted(() => ({
	core: vi.fn(),
	protect: vi.fn(),
	log: vi.fn(),
	auth: vi.fn(),
	find: vi.fn(),
	stripe: vi.fn(),
}))
vi.mock('@/env.mjs', () => ({ env: { NEXTAUTH_SECRET: 'test-only' } }))
vi.mock('@/db', () => ({
	db: { query: { contentResource: { findFirst: mocks.find } } },
}))
vi.mock('@/server/auth', () => ({ getServerAuthSession: mocks.auth }))
vi.mock('@/coursebuilder/course-builder-config', () => ({
	GET: mocks.core,
	POST: mocks.core,
	commercePricingHandlers: { GET: mocks.core, POST: mocks.core },
}))
vi.mock('@/coursebuilder/protect-commerce-request', () => ({
	protectCommerceRequest: mocks.protect,
	isProtectedCommerceRequest: () => false,
	authoritativeCheckoutProduct: () => null,
}))
vi.mock('@/coursebuilder/stripe-provider', () => ({
	stripeProvider: {
		options: {
			paymentsAdapter: {
				stripe: { webhooks: { constructEvent: mocks.stripe } },
			},
		},
	},
}))
vi.mock('@/inngest/inngest.server', () => ({ inngest: {} }))
vi.mock('@/lib/c5-pricing/server-checkout', () => ({
	expireC5SiblingSessions: vi.fn(),
}))
vi.mock('@/lib/buy-path/server', () => ({ emitBuyPath: vi.fn() }))
vi.mock('@/lib/buy-path/legacy-logger', () => ({
	installBuyPathLegacyAliases: vi.fn(),
}))
vi.mock('@/server/logger', () => ({
	createRequestContext: () => ({ requestId: 'test' }),
	withLogContext: (_context: unknown, run: () => unknown) => run(),
	serializeError: String,
	log: { info: mocks.log, error: mocks.log, warn: mocks.log },
}))

const methods = [
	'GET',
	'HEAD',
	'POST',
	'OPTIONS',
	'PUT',
	'PATCH',
	'DELETE',
] as const
type Method = (typeof methods)[number]

const base = 'https://example.test/api/coursebuilder'
const secret = 'test-only-support-secret'
const send = async (
	method: Method,
	url: string,
	headers: Record<string, string> = { 'x-skill-secret': secret },
) => {
	const request = new NextRequest(url, {
		method,
		headers,
		...(method === 'GET' || method === 'HEAD' ? {} : { body: '{}' }),
	})
	return { request, response: await route[method](request) }
}
const expectRefused = ({
	request,
	response,
}: Awaited<ReturnType<typeof send>>) => {
	expect(response.status).toBe(404)
	expect(response.body).toBeNull()
	expect(request.bodyUsed).toBe(false)
	for (const mock of Object.values(mocks)) expect(mock).not.toHaveBeenCalled()
}

beforeEach(() => {
	vi.resetAllMocks()
	vi.stubEnv('SKILL_SECRET', secret)
	mocks.protect.mockImplementation(async (request: NextRequest) => ({
		request,
	}))
	mocks.core.mockImplementation(async () => new Response(null, { status: 204 }))
	mocks.stripe.mockReturnValue({ type: 'fixture' })
})
afterEach(() => {
	vi.unstubAllEnvs()
	vi.restoreAllMocks()
})

it('answers the support tool request', async () => {
	const seats = [{ name: 'Example', email: 'seat@example.test' }]
	mocks.core.mockResolvedValue(Response.json(seats))
	const url = `${base}/claimed?bulkCouponId=coupon-fixture`
	const request = new NextRequest(url, {
		method: 'POST',
		headers: { 'x-skill-secret': secret },
	})
	const response = await route.POST(request)
	expect(response.status).toBe(200)
	expect(await response.json()).toEqual(seats)
	expect(mocks.core).toHaveBeenCalledOnce()
	expect(mocks.core.mock.calls[0]?.[0].url).toBe(url)
})

it.each<[string, Record<string, string>, string | undefined]>([
	['a missing secret', {}, secret],
	['an empty secret', { 'x-skill-secret': '' }, secret],
	['a wrong secret', { 'x-skill-secret': 'wrong' }, secret],
	['a longer secret', { 'x-skill-secret': `${secret}x` }, secret],
	['a Stripe header', { 'stripe-signature': 'fixture' }, secret],
	['an unset server secret', { 'x-skill-secret': secret }, undefined],
	['empty secrets on both sides', { 'x-skill-secret': '' }, ''],
])('refuses a plain POST with %s', async (_name, headers, configured) => {
	vi.stubEnv('SKILL_SECRET', configured ?? '')
	if (configured === undefined) delete process.env.SKILL_SECRET
	expectRefused(
		await send('POST', `${base}/claimed?bulkCouponId=coupon-fixture`, headers),
	)
})

it.each(methods.filter((method) => method !== 'POST'))(
	'refuses %s even with the secret',
	async (method) => {
		expectRefused(
			await send(method, `${base}/claimed?bulkCouponId=coupon-fixture`),
		)
	},
)

describe.each(methods)('%s, even with the secret,', (method) => {
	it.each([
		`${base}/claimed/`,
		`${base}/claimed/anything`,
		`${base}/claimed/any/thing`,
		`${base}//claimed`,
		`${base}//claimed//anything`,
		`${base}/claimed//`,
		'https://example.test/api//coursebuilder/claimed',
		`${base}/%63laimed`,
		`${base}/%63%6c%61%69%6D%65%64`,
		`${base}/%63laimed/anything`,
		`${base}%2Fclaimed`,
		`${base}/%2fclaimed`,
		`${base}/claimed%2Fanything`,
		`${base}/claimed%2F`,
		`${base}/claimed/%zz`,
		`${base}/claimed%`,
		`${base}/%E0%A4%A`,
	])('refuses %s before doing any work', async (url) => {
		expectRefused(await send(method, url))
	})
})

it.each(methods)('does not serve transfer for %s', async (method) => {
	for (const path of ['transfer', 'transfer/', 'transfer/x', '%74ransfer'])
		expectRefused(await send(method, `${base}/${path}`))
})

it('stays off on preview, even with the secret', async () => {
	vi.stubEnv('VERCEL_ENV', 'preview')
	vi.spyOn(console, 'info').mockImplementation(() => {})
	expectRefused(await send('POST', `${base}/claimed`))
})

it.each([
	'redeem',
	'redeem/coupon',
	'checkout',
	'checkout/stripe',
	'prices-formatted',
	'webhook/stripe',
	'subscribe-to-list',
	'subscribe-to-list/convertkit',
	// Only the exact action is reserved.
	'claimed-seats',
	'claimedx',
	'claimed.json',
	'unclaimed',
	'redeem/claimed',
	'transfers',
	'redeem/transfer',
])('still passes %s to Course Builder without the secret', async (path) => {
	const { response } = await send('POST', `${base}/${path}`, {
		'stripe-signature': 'fixture',
	})
	expect(response.status).toBe(204)
	expect(mocks.core).toHaveBeenCalledOnce()

	mocks.core.mockClear()
	await send('GET', `${base}/${path}`, {})
	expect(mocks.core).toHaveBeenCalledOnce()

	mocks.core.mockClear()
	expect((await send('OPTIONS', `${base}/${path}`)).response.status).toBe(204)
	expect((await send('PUT', `${base}/${path}`)).response.status).toBe(405)
	expect(mocks.core).not.toHaveBeenCalled()
})
