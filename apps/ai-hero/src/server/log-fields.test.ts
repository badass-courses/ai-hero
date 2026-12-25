import { inspect } from 'node:util'
import type { ReactElement, ReactNode } from 'react'
import { NextRequest } from 'next/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const EMAIL = 'reader@example.test'
const BODY = 'the worked solution text'

const mocks = vi.hoisted(() => ({
	log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
	logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
	getServerAuthSession: vi.fn(),
	getUserAbilityForRequest: vi.fn(),
	getSolutionForLesson: vi.fn(),
	updateSolutionForLesson: vi.fn(),
	getSubscriptionInfo: vi.fn(),
	getSubscriptionForStripeId: vi.fn(),
	getProduct: vi.fn(),
	failedQuery: vi.fn(),
}))

vi.mock('@/server/logger', () => ({ log: mocks.log }))
vi.mock('@coursebuilder/utils/logger', () => ({ logger: mocks.logger }))
vi.mock('next/headers', () => ({ headers: async () => new Headers() }))
vi.mock('@/server/auth', () => ({
	getServerAuthSession: mocks.getServerAuthSession,
}))
vi.mock('@/server/ability-for-request', () => ({
	getUserAbilityForRequest: mocks.getUserAbilityForRequest,
}))
vi.mock('@/server/with-skill', () => ({
	withSkill: <T>(handler: T) => handler,
}))
vi.mock('@/lib/solutions/solutions.service', () => ({
	getSolutionForLesson: mocks.getSolutionForLesson,
	updateSolutionForLesson: mocks.updateSolutionForLesson,
	createSolutionForLesson: vi.fn(),
	deleteSolutionForLesson: vi.fn(),
	SolutionError: class SolutionError extends Error {},
}))
vi.mock('@/lib/analytics/providers/database', () => ({
	listLearningProducts: async () => [],
}))
vi.mock('@/app/admin/analytics/_components/progressive-dashboard', () => ({
	ProgressiveAnalyticsDashboard: () => null,
}))
vi.mock('@/components/layout-client', () => ({ default: () => null }))
vi.mock('@/components/spinner', () => ({ default: () => null }))
vi.mock('@/coursebuilder/stripe-provider', () => ({
	stripeProvider: { getSubscriptionInfo: mocks.getSubscriptionInfo },
}))
vi.mock('@/lib/certificates', () => ({}))
vi.mock('@/lib/subscriber-marketing/value-path-certificates', () => ({
	isSkillsWorkflowCertificateResource: () => false,
}))
vi.mock(
	'@/lib/subscriber-marketing/value-path-certificate-shares',
	() => ({}),
)
vi.mock('next/og', () => ({ ImageResponse: Response }))
vi.mock('@/db', () => ({
	db: {
		query: {
			contentResource: { findFirst: mocks.failedQuery },
			coupon: { findFirst: mocks.failedQuery },
		},
	},
	courseBuilderAdapter: {
		getSubscriptionForStripeId: mocks.getSubscriptionForStripeId,
		getProduct: mocks.getProduct,
	},
}))
vi.mock('@coursebuilder/commerce-next/post-purchase/login-link', () => ({}))
vi.mock(
	'@coursebuilder/commerce-next/post-purchase/purchase-summary',
	() => ({}),
)

/** Everything logged under one event or message. */
function logged(name?: string) {
	return [mocks.log, mocks.logger]
		.flatMap((sink) => Object.values(sink))
		.flatMap((method) => method.mock.calls)
		.filter(([event]) => name === undefined || event === name)
		.map((call) =>
			call.map((part: unknown) =>
				part instanceof Error ? part.message : part,
			),
		)
}

beforeEach(() => {
	vi.clearAllMocks()
})

describe('the lesson solution route', () => {
	const solution = { id: 'solution-1', fields: { body: BODY } }
	const context = { params: Promise.resolve({ lessonId: 'lesson-1' }) }

	beforeEach(() => {
		mocks.getUserAbilityForRequest.mockResolvedValue({
			ability: {},
			user: { id: 'user-1' },
			authMethod: 'session',
		})
		mocks.getSolutionForLesson.mockResolvedValue(solution)
		mocks.updateSolutionForLesson.mockResolvedValue(solution)
	})

	it.each([
		['GET', 'api.lessons.get.success'],
		['PUT', 'api.lessons.solution.put.success'],
	] as const)(
		'%s logs ids and still returns the solution',
		async (method, event) => {
			const route =
				await import('@/app/api/(content)/lessons/[lessonId]/solution/route')
			const response = await route[method](
				new NextRequest('https://example.test/api', {
					method,
					...(method === 'PUT' && { body: '{}' }),
				}),
				context as never,
			)
			expect(JSON.stringify(await response.json())).toContain(BODY)
			expect(logged(event)).toEqual([
				[
					event,
					{ userId: 'user-1', lessonId: 'lesson-1', solutionId: 'solution-1' },
				],
			])
			expect(JSON.stringify(logged())).not.toContain(BODY)
		},
	)
})

describe('the analytics admin page', () => {
	const open = async (allowed: boolean) => {
		mocks.getServerAuthSession.mockResolvedValue({
			ability: { can: () => allowed, rules: [] },
			session: { user: { id: 'user-1', email: EMAIL, roles: [] } },
		})
		const { default: Page } = await import('@/app/admin/analytics/page')
		return Page({ searchParams: Promise.resolve({}) })
	}

	it('logs who opened it by id only', async () => {
		await open(true)
		await expect(open(false)).rejects.toThrow()
		for (const event of [
			'admin.analytics.page-load',
			'admin.analytics.access-denied',
		]) {
			expect(logged(event)).toEqual([
				[event, expect.objectContaining({ userId: 'user-1' })],
			])
		}
		expect(JSON.stringify(logged())).not.toContain(EMAIL)
	})
})

describe('the subscription thanks page', () => {
	const open = async () => {
		mocks.getServerAuthSession.mockResolvedValue({
			session: { user: { email: EMAIL } },
		})
		const { default: Page } =
			await import('@/app/(commerce)/thanks/subscription/page')
		const page = (await Page({
			searchParams: Promise.resolve({ session_id: 'cs_1', provider: 'stripe' }),
		})) as ReactElement<{
			children: ReactElement<object, (props: object) => Promise<ReactNode>>
		}>
		const loaded = page.props.children
		return loaded.type(loaded.props)
	}

	it('logs ids, not the buyer', async () => {
		mocks.getSubscriptionInfo.mockResolvedValue({
			email: EMAIL,
			subscriptionIdentifier: 'sub_1',
			product: { name: 'Fixture' },
		})
		mocks.getSubscriptionForStripeId.mockResolvedValue({
			id: 'subscription-1',
			productId: 'product-1',
			user: { email: EMAIL },
		})
		mocks.getProduct.mockResolvedValue({ id: 'product-1' })

		await expect(open()).rejects.toThrow('NEXT_REDIRECT')
		expect(logged('Got subscription')).toEqual([
			['Got subscription', { subscriptionId: 'subscription-1' }],
		])
		expect(JSON.stringify(logged())).not.toContain(EMAIL)
	})

	it('logs a failed lookup without the value in the query', async () => {
		const print = vi.spyOn(console, 'log').mockImplementation(() => undefined)
		mocks.getSubscriptionInfo.mockRejectedValue(
			new Error(`Duplicate entry '${EMAIL}' for key 'AI_User.email'`),
		)
		await expect(open()).rejects.toThrow()
		expect(JSON.stringify(logged())).toContain(
			'Error getting subscription info',
		)
		expect(JSON.stringify([logged(), print.mock.calls])).not.toContain(EMAIL)
		print.mockRestore()
	})
})

describe('the image routes', () => {
	it.each([
		['certificates', () => import('@/app/api/certificates/route'), 500],
		['og/default', () => import('@/app/api/og/default/route'), 200],
	])(
		'%s logs a failed query without its value',
		async (_name, load, status) => {
			vi.spyOn(console, 'log').mockImplementation(() => undefined)
			const print = vi
				.spyOn(console, 'error')
				.mockImplementation(() => undefined)
			const message = `Duplicate entry '${EMAIL}' for key 'AI_User.email'`
			mocks.failedQuery.mockRejectedValue(
				Object.assign(new Error(message), {
					code: 'ER_DUP_ENTRY',
					sql: `select '${EMAIL}'`,
				}),
			)
			const { GET } = await load()
			const response = await GET(
				new Request('https://example.test/api?resource=a&user=b'),
			)
			expect(response.status).toBe(status)
			const printed = inspect(print.mock.calls, { depth: Infinity })
			expect(printed).toContain('ER_DUP_ENTRY')
			expect(printed).not.toContain(EMAIL)
			vi.restoreAllMocks()
		},
	)
})
