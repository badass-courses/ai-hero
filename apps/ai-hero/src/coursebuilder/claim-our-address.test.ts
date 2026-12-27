import { NextRequest } from 'next/server'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { OUR_ADDRESS_REASON } from '@/lib/login-email'

// The real claim route and its real settings. Only the database, the session
// and the outside services are made up.
const mocks = vi.hoisted(() => ({
	redeem: vi.fn(),
	account: vi.fn(),
	token: vi.fn(),
	send: vi.fn(),
	tries: vi.fn(),
}))
vi.mock('next/headers', () => ({
	headers: async () => new Headers(),
	cookies: async () => ({ set: vi.fn() }),
}))
vi.mock('@/env.mjs', () => ({
	env: {
		COURSEBUILDER_URL: 'https://app.example.test',
		NEXT_PUBLIC_URL: 'https://app.example.test',
	},
}))
vi.mock('@/db', () => {
	const adapter = {
		redeemFullPriceCoupon: mocks.redeem,
		// The login link: its token, and the account it is for.
		createVerificationToken: mocks.token,
		findOrCreateUser: mocks.account,
		getUserById: async () => ({ id: 'user-1', email: 'reader@example.test' }),
		getProduct: async () => ({ id: 'product-1', type: 'cohort' }),
	}
	return {
		courseBuilderAdapter: adapter,
		rawCourseBuilderAdapter: adapter,
		db: {},
	}
})
vi.mock('@/lib/held-team-seat', () => ({
	answerHeldTeamSeat: (_db: unknown, redeem: unknown) => redeem,
}))
vi.mock('@/lib/coupon-tries', () => ({ couponTryRefused: mocks.tries }))
vi.mock('@/lib/find-or-create-user', () => ({
	createUserWithPersonalOrg: vi.fn(),
}))
vi.mock('@/inngest/inngest.server', () => ({ inngest: { send: mocks.send } }))
vi.mock('@/server/auth', () => ({
	authOptions: {},
	getServerAuthSession: async () => ({ session: null }),
}))
vi.mock('@/coursebuilder/email-provider', () => ({
	emailProvider: { id: 'postmark', type: 'email', options: {} },
}))
vi.mock('@/coursebuilder/email-list-provider', () => ({
	emailListProvider: { id: 'convertkit', type: 'email-list', options: {} },
}))
vi.mock('@/coursebuilder/openai-provider', () => ({
	openaiProvider: { id: 'openai', type: 'llm', options: {} },
}))
vi.mock('@/coursebuilder/stripe-provider', () => ({
	stripeProvider: { id: 'stripe', type: 'payment', options: {} },
}))
vi.mock('@/coursebuilder/transcript-provider', () => ({
	transcriptProvider: { id: 'deepgram', type: 'transcription', options: {} },
}))
vi.mock('@/lib/paid-coupon-pricing-view', async (original) => ({
	...(await original<object>()),
	paidCouponPricingView: (adapter: object) => ({ ...adapter }),
}))

import { commercePricingHandlers, POST } from './course-builder-config'

const claim = async (
	email: string,
	post: (request: NextRequest) => Promise<Response> = POST,
) => {
	const response = await post(
		new NextRequest(
			'https://app.example.test/api/coursebuilder/redeem/coupon',
			{
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					email,
					couponId: 'team-code',
					productIds: ['product-1'],
				}),
			},
		),
	)
	return response.json()
}

afterEach(() => void vi.unstubAllEnvs())
beforeEach(() => {
	vi.clearAllMocks()
	vi.stubEnv('SKIP_EMAIL', 'true')
	mocks.tries.mockResolvedValue(false)
	mocks.account.mockResolvedValue({ user: { id: 'user-1' } })
	mocks.redeem.mockResolvedValue({
		purchase: { id: 'purchase-1', userId: 'user-1', productId: 'product-1' },
		redeemingForCurrentUser: false,
	})
})

it.each([
	['the claim route', POST],
	['the pricing route', commercePricingHandlers.POST as unknown as typeof POST],
])('%s refuses our own address before it takes a seat', async (_name, post) => {
	expect(await claim('Someone@AIHero.dev', post)).toMatchObject({
		purchase: null,
		error: { message: OUR_ADDRESS_REASON },
	})
	for (const mock of Object.values(mocks)) expect(mock).not.toHaveBeenCalled()
})

it('still claims with any other address', async () => {
	expect(await claim('reader@mail.aihero.dev')).toMatchObject({
		purchase: { id: 'purchase-1' },
		emailSent: true,
	})
	expect(mocks.redeem).toHaveBeenCalledOnce()
	expect(mocks.token).toHaveBeenCalledOnce()
})
