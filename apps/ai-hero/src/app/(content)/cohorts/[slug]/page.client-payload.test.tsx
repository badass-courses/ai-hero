import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const captured = vi.hoisted(() => ({
	clientProps: [] as Array<{ component: string; props: unknown }>,
	cohort: vi.fn(),
	publicData: vi.fn(),
	alumniCount: vi.fn(),
	compile: vi.fn(),
}))

function captureClient(name: string) {
	return (props: Record<string, unknown>) => {
		const { children, ...rest } = props
		captured.clientProps.push({ component: name, props: rest })
		return <div data-client={name}>{children as React.ReactNode}</div>
	}
}

vi.mock('react', async (original) => ({
	...(await original<typeof import('react')>()),
	Suspense: () => null,
}))
vi.mock('next/navigation', () => ({
	notFound: () => {
		throw new Error('not found')
	},
}))
vi.mock('@/env.mjs', () => ({
	env: { NEXT_PUBLIC_URL: 'https://www.aihero.dev' },
}))
vi.mock('@/lib/cohorts-query', () => ({
	getCachedCohort: captured.cohort,
	loadPublicCohortPageData: captured.publicData,
}))
vi.mock('@/lib/cohort-stats', () => ({
	getCachedCohortAlumniCount: captured.alumniCount,
	formatAlumniCount: () => '2,500+',
}))
vi.mock('@/utils/compile-mdx', () => ({ compileMDX: captured.compile }))
vi.mock('@/components/layout-client', () => ({
	default: captureClient('LayoutClient'),
}))
vi.mock('@/components/cld-image', () => ({
	CldImage: captureClient('CldImage'),
}))
vi.mock('@/components/c5-past-cohort-callout', () => ({
	C5PastCohortCallout: captureClient('C5PastCohortCallout'),
}))
vi.mock('@/components/contributor', () => ({
	Contributor: captureClient('Contributor'),
}))
vi.mock('@/components/commerce/checkout-survey-buy-button', () => ({
	CheckoutSurveyBuyButton: captureClient('CheckoutSurveyBuyButton'),
}))
vi.mock('@coursebuilder/commerce-next/pricing/pricing', () => ({
	Root: captureClient('Pricing.Root'),
	Product: captureClient('Pricing.Product'),
}))
vi.mock('../../workshops/_components/edit-workshop-button', () => ({
	EditWorkshopButton: captureClient('EditWorkshopButton'),
}))
vi.mock('./_components/cohort-contents', () => ({
	CohortContents: captureClient('CohortContents'),
}))
vi.mock('./_components/cohort-enroll-price', () => ({
	CohortEnrollPrice: captureClient('CohortEnrollPrice'),
}))
vi.mock('./_components/cohort-fact-strip', () => ({
	CohortFactStrip: () => <div data-fact-strip="" />,
}))
vi.mock('./_components/cohort-includes', () => ({
	CohortIncludes: captureClient('CohortIncludes'),
}))
vi.mock('./_components/cohort-team-link', () => ({
	CohortTeamLink: captureClient('CohortTeamLink'),
}))
vi.mock('./_components/cohort-static-client', () => ({
	CohortStaticSidebar: captureClient('CohortStaticSidebar'),
	CohortStaticPricingRail: captureClient('CohortStaticPricingRail'),
	CohortStaticComingSoonWaitlist: captureClient(
		'CohortStaticComingSoonWaitlist',
	),
	CohortStaticEnroll: captureClient('CohortStaticEnroll'),
	CohortStaticCanEnroll: captureClient('CohortStaticCanEnroll'),
	CohortStaticWaitlistOnly: captureClient('CohortStaticWaitlistOnly'),
	CohortStaticInlineContentList: captureClient('CohortStaticInlineContentList'),
	CohortStaticBottomContents: captureClient('CohortStaticBottomContents'),
	CohortStaticHasDiscount: captureClient('CohortStaticHasDiscount'),
	CohortStaticDiscountDeadline: captureClient('CohortStaticDiscountDeadline'),
	CohortStaticDiscountCountdown: captureClient('CohortStaticDiscountCountdown'),
	CohortStaticPricingInline: captureClient('CohortStaticPricingInline'),
	CohortStaticMetadataSwitch: captureClient('CohortStaticMetadataSwitch'),
}))
vi.mock('@/lib/structured-data', () => ({
	CourseStructuredData: () => null,
	ProductStructuredData: () => null,
}))

import { toClientCohortPageProps } from '@/lib/cohort-client-shape'
import CohortPage from './page'

const SENTINELS = [
	'SENTINEL_POST_PURCHASE_BODY_991',
	'SENTINEL_OFFICE_HOURS_URL_992',
	'SENTINEL_OFFICE_HOURS_BROADCAST_993',
	'SENTINEL_DISCORD_ROLE_ID_994',
	'SENTINEL_PURCHASE_ID_995',
	'SENTINEL_EXISTING_PURCHASE_ID_996',
	'sentinel-buyer-997@private.invalid',
	'SENTINEL_LESSON_BODY_998',
	'SENTINEL_LESSON_SOLUTION_999',
] as const

async function serializeDeep(
	value: unknown,
	seen = new WeakSet<object>(),
): Promise<unknown> {
	if (value === null || value === undefined) return value
	if (typeof value === 'function') return '[Function]'
	if (typeof value !== 'object') return value
	if (value instanceof Date) return value.toISOString()
	if (value instanceof Promise) {
		return serializeDeep(await value, seen)
	}
	if (seen.has(value)) return '[Circular]'
	seen.add(value)
	if (Array.isArray(value)) {
		return Promise.all(value.map((item) => serializeDeep(item, seen)))
	}
	if (React.isValidElement(value)) {
		return {
			$$element:
				typeof value.type === 'string'
					? value.type
					: ((value.type as { name?: string })?.name ?? 'Component'),
			props: await serializeDeep(value.props, seen),
		}
	}
	const out: Record<string, unknown> = {}
	for (const [k, v] of Object.entries(value)) {
		out[k] = await serializeDeep(v, seen)
	}
	return out
}

function makeSensitiveCohort() {
	return {
		id: 'cohort-c5',
		type: 'cohort',
		fields: {
			slug: 'software-factories-for-real-engineers-xdy1m',
			title: 'Software Factories for Real Engineers',
			description: 'Public cohort description',
			body: 'Public sales body <Enroll /> <PricingInline type="discounted" /> <HasDiscount>Sale</HasDiscount> <DiscountDeadline />',
			postPurchaseBody: 'Private setup: SENTINEL_POST_PURCHASE_BODY_991',
			forTeamsBody: 'Team story',
			state: 'published',
			visibility: 'public',
			startsAt: '2026-12-15T17:00:00Z',
			timezone: 'America/Los_Angeles',
			discordRoleId: 'SENTINEL_DISCORD_ROLE_ID_994',
			officeHoursSessions: [
				{
					id: 'oh-1',
					title: 'Private office hours',
					startsAt: '2026-12-16T17:00:00Z',
					endsAt: '2026-12-16T18:00:00Z',
					youtubeBroadcastId: 'SENTINEL_OFFICE_HOURS_BROADCAST_993',
					youtubeWatchUrl:
						'https://youtube.com/watch?v=SENTINEL_OFFICE_HOURS_URL_992',
				},
			],
		},
		resources: [
			{
				resource: {
					id: 'ws-1',
					type: 'workshop',
					fields: {
						slug: 'ws-1',
						title: 'Workshop 1',
						body: 'SENTINEL_LESSON_BODY_998',
					},
					resources: [
						{
							resource: {
								id: 'lesson-1',
								type: 'lesson',
								fields: {
									title: 'Lesson 1',
									slug: 'lesson-1',
									body: 'SENTINEL_LESSON_BODY_998',
								},
								solution: 'SENTINEL_LESSON_SOLUTION_999',
								resources: [],
							},
						},
					],
				},
			},
		],
	}
}

describe('static cohort client payload privacy', () => {
	beforeEach(() => {
		vi.clearAllMocks()
		captured.clientProps.length = 0
		vi.useFakeTimers()
		vi.setSystemTime(new Date('2026-12-10T12:00:00Z'))
		captured.alumniCount.mockResolvedValue(2500)
	})

	afterEach(() => {
		vi.useRealTimers()
	})

	it('strips every private sentinel from toClientCohortPageProps and all client component props in the static page', async () => {
		const cohort = makeSensitiveCohort()
		const product = {
			id: 'product-s00zs',
			organizationId: null,
			name: 'Software Factories for Real Engineers',
			key: 'c5',
			type: 'cohort',
			status: 1,
			quantityAvailable: -1,
			createdAt: new Date('2026-10-01T00:00:00Z'),
			fields: {
				state: 'published',
				visibility: 'public',
				openEnrollment: '2026-12-01T00:00:00Z',
				closeEnrollment: '2026-12-20T00:00:00Z',
				body: 'SENTINEL_LESSON_BODY_998',
			},
			price: {
				id: 'price-1',
				productId: 'product-s00zs',
				unitAmount: 299,
				status: 1,
				fields: {},
			},
			resources: cohort.resources,
		}

		// 1. Direct check on toClientCohortPageProps with private fields attached
		const shaped = toClientCohortPageProps({
			cohort: cohort as any,
			availableBonuses: [],
			purchaseCount: 0,
			quantityAvailable: -1,
			totalQuantity: 0,
			product: product as any,
			products: [product as any],
			pricingDataLoader: Promise.resolve({
				formattedPrice: { unitPrice: 299, calculatedPrice: 149 } as any,
				purchaseToUpgrade: null,
				quantityAvailable: -1,
			}),
			hasPurchasedCurrentProduct: false,
			existingPurchase: null,
			country: 'US',
			allowPurchase: true,
			organizationId: null,
		} as any)

		const shapedSerialized = JSON.stringify(await serializeDeep(shaped))
		for (const sentinel of SENTINELS) {
			expect(shapedSerialized).not.toContain(sentinel)
		}

		// 2. Full static CohortPage render capturing EVERY client component's props.
		// Inject all buyer/private sentinels (including purchases, existingPurchase,
		// user email, Discord ID, postPurchaseBody, officeHoursSessions, lesson
		// body/solution) to prove the static page strips all of them before crossing
		// any client boundary.
		captured.publicData.mockResolvedValue({
			cohort,
			product,
			pricingDataLoader: Promise.resolve({
				formattedPrice: { unitPrice: 299, calculatedPrice: 149 },
				purchaseToUpgrade: null,
				quantityAvailable: -1,
			}),
			commerceProps: {
				country: 'US',
				allowPurchase: true,
				products: [product],
				userId: 'sentinel-user-id',
				email: 'sentinel-buyer-997@private.invalid',
				purchases: [
					{
						id: 'SENTINEL_PURCHASE_ID_995',
						productId: 'product-s00zs',
						status: 'Valid',
						totalAmount: 299,
					},
				],
				existingPurchase: {
					id: 'SENTINEL_EXISTING_PURCHASE_ID_996',
					productId: 'product-s00zs',
					status: 'Valid',
				},
			},
			purchaseCount: 0,
			quantityAvailable: -1,
			totalQuantity: 0,
			defaultCoupon: {
				id: 'coupon-sale-149',
				amountDiscount: 15000,
				percentageDiscount: 0,
				expires: new Date('2026-12-21T08:00:00Z'),
			},
			saleData: null,
			workshops: [cohort.resources[0]!.resource],
		})

		captured.compile.mockImplementation(
			async (_source: string, components: Record<string, any>) => ({
				content: (
					<>
						{components.Enroll({ children: 'Enroll Now' })}
						{components.PricingInline({ type: 'discounted' })}
						{components.HasDiscount({ children: <span>Sale</span> })}
						{components.DiscountDeadline({ format: 'short' })}
						{components.DiscountCountdown({})}
						{components.CanEnroll({ children: <span>Open</span> })}
						{components.WaitlistOnly({ children: <span>Waitlist</span> })}
						{components.CohortContentList({})}
						{components.HasPurchased({
							productId: 'product-s00zs',
							children: <span>SENTINEL_PURCHASE_ID_995</span>,
						})}
					</>
				),
			}),
		)

		const html = renderToStaticMarkup(
			await CohortPage({
				params: Promise.resolve({
					slug: 'software-factories-for-real-engineers-xdy1m',
				}),
			}),
		)

		// Verify we actually intercepted the static page's client boundaries
		const names = new Set(captured.clientProps.map((entry) => entry.component))
		expect(names).toContain('CohortStaticSidebar')
		expect(names).toContain('CohortStaticPricingRail')
		expect(names).toContain('CohortStaticMetadataSwitch')
		expect(names).toContain('CohortStaticEnroll')
		expect(names).toContain('CohortStaticPricingInline')
		expect(names).toContain('CohortStaticHasDiscount')
		expect(names).toContain('CohortStaticDiscountDeadline')
		expect(names).toContain('CohortStaticBottomContents')

		const allClientPropsSerialized = JSON.stringify(
			await serializeDeep(captured.clientProps),
		)

		// None of the private sentinels may appear anywhere in client props or HTML
		for (const sentinel of SENTINELS) {
			expect(allClientPropsSerialized).not.toContain(sentinel)
			expect(html).not.toContain(sentinel)
		}
		// Explicitly confirm no buyer identity, purchases, or private keys exist
		expect(allClientPropsSerialized).not.toContain('postPurchaseBody')
		expect(allClientPropsSerialized).not.toContain('officeHoursSessions')
		expect(allClientPropsSerialized).not.toContain('discordRoleId')
		expect(allClientPropsSerialized).not.toContain('youtubeWatchUrl')
		expect(allClientPropsSerialized).not.toContain('SENTINEL_PURCHASE_ID_995')
		expect(allClientPropsSerialized).not.toContain(
			'SENTINEL_EXISTING_PURCHASE_ID_996',
		)
		expect(allClientPropsSerialized).not.toContain(
			'sentinel-buyer-997@private.invalid',
		)
	})
})
