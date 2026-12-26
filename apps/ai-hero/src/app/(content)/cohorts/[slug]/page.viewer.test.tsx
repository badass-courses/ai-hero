import type { ReactNode } from 'react'
import { createMongoAbility, type AnyMongoAbility } from '@casl/ability'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
	cohort: vi.fn(),
	data: vi.fn(),
	discord: vi.fn(),
	auth: vi.fn(),
	contents: vi.fn(),
	entitlements: vi.fn(),
	commerce: vi.fn(),
	compile: vi.fn(),
	drawBox: false,
}))
vi.mock('react', async (original) => ({
	...(await original<typeof import('react')>()),
	Suspense: ({ fallback }: { fallback?: ReactNode }) => fallback ?? null,
}))
vi.mock('next/link', () => ({
	default: ({ children, href, ...props }: any) => (
		<a href={href} {...props}>
			{children}
		</a>
	),
}))
vi.mock('next/image', () => ({ default: () => null }))
vi.mock('next/navigation', () => ({
	notFound: () => {
		throw new Error('not found')
	},
}))
vi.mock('@/components/layout-client', () => ({
	default: ({ children }: { children: ReactNode }) => children,
}))
vi.mock('@/lib/cohorts-query', () => ({
	getCachedCohortAnyState: mocks.cohort,
	loadCohortPageData: mocks.data,
}))
vi.mock('@/server/auth', () => ({ getServerAuthSession: mocks.auth }))
// The shared-workshop tests run the real page loader against synthetic rows.
vi.mock('next/cache', () => ({ unstable_cache: (load: unknown) => load }))
vi.mock('next/headers', () => ({ headers: async () => new Headers() }))
vi.mock('@/db', () => ({
	db: {
		select: () => ({ from: () => ({ where: async () => [] }) }),
		query: {
			contentResource: { findFirst: mocks.cohort },
			entitlementTypes: { findFirst: async () => ({ id: 'cohort-access' }) },
		},
	},
	courseBuilderAdapter: { getPurchaseDetails: async () => ({}) },
}))
vi.mock('@/ability', () => ({ createAppAbility: createMongoAbility }))
vi.mock('@/lib/entitlements-query', () => ({
	getAllUserEntitlements: mocks.entitlements,
}))
vi.mock('@/lib/certificates', () => ({
	checkCohortCertificateEligibilityFromWorkshops: async () => ({
		hasCompletedCohort: false,
	}),
}))
vi.mock('@/lib/progress', () => ({
	getModuleProgressForUser: async () => null,
}))
vi.mock('@/lib/coupon-display', () => ({ propsForCommerce: mocks.commerce }))
vi.mock('@/lib/default-coupon', () => ({ getCachedDefaultCoupon: vi.fn() }))
vi.mock('@/lib/purchase-count', () => ({ getPurchaseCount: vi.fn() }))
vi.mock('@/lib/pricing-query', () => ({ getPricingData: vi.fn() }))
vi.mock('@/lib/sale-banner', () => ({ getSaleBannerData: vi.fn() }))
vi.mock('@/server/logger', () => ({ log: { error: vi.fn() } }))
vi.mock('@/lib/users', () => ({
	discordAccountsForCurrentUser: mocks.discord,
}))
vi.mock('@/utils/compile-mdx', () => ({ compileMDX: mocks.compile }))
vi.mock('@/env.mjs', () => ({ env: {} }))
vi.mock('@/lib/subscriber-marketing/product-events', () => ({
	pageViewFact: () => null,
}))
vi.mock('@/lib/subscriber-marketing/product-events-live', () => ({
	scheduleProductEvents: vi.fn(),
}))
vi.mock('@/lib/c5-pricing/gift-server', () => ({
	giftEnrollmentAccess: async () => false,
	signedGiftFact: async () => null,
}))
vi.mock('@/lib/c5-pricing/gift-share', () => ({
	giftSharePresentation: async () => null,
	giftShareTitle: () => '',
}))
vi.mock('@/components/gift-share-attribution', () => ({
	GiftShareAttribution: () => null,
}))
vi.mock('@/lib/cohort-stats', () => ({
	getCachedCohortAlumniCount: async () => 0,
	formatAlumniCount: () => '',
}))
vi.mock('@/lib/product-slug-map', () => ({
	getActiveProductSlugMap: async () => new Map([['ticket', 'product-test']]),
}))
vi.mock('@/lib/subscriber-gate', () => ({
	getSubscriberForGating: async () => null,
}))
vi.mock('@/lib/cta-gating', () => ({ isOnCohortWaitlist: () => false }))
vi.mock('@/components/cld-image', () => ({ CldImage: () => null }))
vi.mock('@/components/c5-past-cohort-callout', () => ({
	C5PastCohortCallout: () => null,
}))
vi.mock('@/components/cohort-waitlist-form', () => ({
	WaitlistForm: () => null,
}))
vi.mock('@/components/commerce/checkout-survey-buy-button', () => ({
	CheckoutSurveyBuyButton: () => null,
}))
vi.mock('@/components/contributor', () => ({ Contributor: () => null }))
vi.mock('@/components/pricing/discount-countdown', () => ({
	DiscountCountdown: ({ date }: { date: Date }) => (
		<span data-countdown={date.toISOString()} />
	),
}))
vi.mock('@/components/pricing/discount-deadline', () => ({
	DiscountDeadline: ({ expires }: { expires: string | Date | null }) => (
		<span data-deadline={String(expires)} />
	),
}))
vi.mock('@/components/pricing/pricing-inline', () => ({
	PricingInline: () => null,
}))
vi.mock('@/lib/structured-data', () => ({
	CourseStructuredData: () => null,
	ProductStructuredData: () => null,
}))
vi.mock('@coursebuilder/commerce-next/pricing/pricing', () => ({}))
vi.mock('../../_components/cohort-certificate-container', () => ({
	Certificate: () => <p>Certificate tile</p>,
}))
vi.mock('../../workshops/_components/edit-workshop-button', () => ({
	EditWorkshopButton: () => null,
}))
vi.mock('./_components/cohort-certificate-progress', () => ({
	CohortCertificateProgress: () => null,
}))
vi.mock('./_components/cohort-fact-strip', () => ({
	CohortFactStrip: () => null,
}))
vi.mock('./_components/cohort-includes', () => ({
	CohortIncludes: () => null,
	cohortLessonFeatures: () => [],
}))
vi.mock('./_components/cohort-sidebar', async (original) => {
	const { CohortSidebar } =
		await original<typeof import('./_components/cohort-sidebar')>()
	return {
		CohortSidebar: (props: any) =>
			mocks.drawBox ? <CohortSidebar {...props} /> : props.children,
	}
})
vi.mock('./_components/cohort-pricing-widget-container', async (original) => {
	const { CohortPricingWidgetContainer } =
		await original<
			typeof import('./_components/cohort-pricing-widget-container')
		>()
	return {
		CohortPricingWidgetContainer: (props: any) =>
			mocks.drawBox ? (
				<CohortPricingWidgetContainer {...props} />
			) : (
				<p>Team or invite path</p>
			),
	}
})
vi.mock('next-auth/react', () => ({
	useSession: () => ({ status: 'unauthenticated' }),
}))
vi.mock('../../workshops/_components/pricing-widget', () => ({
	PricingWidget: () => <form action="/checkout" />,
}))
vi.mock('@/components/cta/conversion-intent-form', () => ({
	ConversionIntentForm: () => <form action="/waitlist" />,
}))
vi.mock('./_components/cohort-enroll-price', () => ({
	CohortEnrollPrice: () => null,
}))
vi.mock('./_components/cohort-contents', () => ({
	CohortContents: (props: any) => {
		mocks.contents(props)
		return <p>The workshops, including locked workshops</p>
	},
}))
vi.mock('@/components/office-hours-schedule', () => ({
	OfficeHoursSchedule: (props: any) => (
		<div data-schedule={JSON.stringify(props)} />
	),
}))

import {
	CohortPageView,
	generateDynamicCohortMetadata,
} from './_components/cohort-page-view'

const workshop = (id: string, state: string, startsAt?: string) => ({
	id,
	type: 'workshop',
	fields: {
		slug: id,
		title: id === 'prep' ? 'Before We Start' : id,
		state,
		startsAt,
	},
	resources: [],
})
const sessions = Array.from({ length: 6 }, (_, index) => ({
	id: `office-${index + 1}`,
	title: `Office hours ${index + 1}`,
	startsAt: `2026-11-${String(5 + index).padStart(2, '0')}T17:00:00Z`,
	endsAt: `2026-11-${String(5 + index).padStart(2, '0')}T18:00:00Z`,
	youtubeBroadcastId: `synthetic-private-${index}`,
	youtubeWatchUrl: `https://youtube.com/watch?v=synthetic-private-${index}`,
}))
let cohort: any
let data: any
const render = async () =>
	renderToStaticMarkup(
		await CohortPageView({
			params: Promise.resolve({ slug: 'software-factories' }),
			searchParams: Promise.resolve({}),
		}),
	)
beforeEach(() => {
	vi.clearAllMocks()
	vi.useFakeTimers()
	vi.setSystemTime(new Date('2026-10-29T12:00:00Z'))
	cohort = {
		id: 'cohort-test',
		type: 'cohort',
		createdById: 'author',
		fields: {
			slug: 'software-factories',
			title: 'Software Factories for Real Engineers',
			body: 'Sales pitch',
			startsAt: '2026-11-02T17:00:00Z',
			timezone: 'America/New_York',
			state: 'published',
			visibility: 'public',
			officeHoursSessions: sessions,
		},
		resources: [],
	}
	data = {
		cohort,
		session: { user: { id: 'learner' } },
		hasAccessToCohort: true,
		readableWorkshopIds: new Set(),
		hasPurchasedCurrentProduct: true,
		commerceProps: {},
		workshops: [
			workshop('draft', 'draft'),
			workshop('future', 'published', '2026-12-01T00:00:00Z'),
			workshop('prep', 'published'),
		],
		workshopProgressMap: {},
		pricingDataLoader: Promise.resolve({}),
		product: {
			id: 'product-test',
			name: 'Software Factories',
			status: 1,
			fields: { state: 'published', visibility: 'public' },
		},
	}
	mocks.cohort.mockImplementation(async () => cohort)
	mocks.data.mockImplementation(async () => data)
	mocks.discord.mockResolvedValue(false)
	mocks.compile.mockImplementation(async (source: string) => ({
		content: <p>{source}</p>,
	}))
})
afterEach(() => {
	vi.useRealTimers()
})

const signInWith = (ability: AnyMongoAbility) =>
	mocks.auth.mockResolvedValue({ session: null, ability })

it.each([
	['anonymous', false],
	['other', false],
	['product-test', true],
] as const)('serializes only earned cohort MDX for %s', async (viewer, owns) => {
	const anonymous = viewer === 'anonymous'
	data.session = anonymous ? null : { user: { id: 'learner' } }
	data.hasAccessToCohort = data.hasPurchasedCurrentProduct = owns
	data.commerceProps.purchases = anonymous ? [] : [
		{ id: 'PRIVATE_RECEIPT', productId: viewer, status: 'Valid', totalAmount: 10 },
	]
	await render()
	const [, components] = mocks.compile.mock.calls[0]!
	const output = components.HasPurchased({
		productSlug: 'ticket', children: <span>COHORT_OWNER_ONLY</span>,
	})
	const payload = JSON.stringify({ output })
	expect(payload.includes('COHORT_OWNER_ONLY')).toBe(owns)
	expect(payload).not.toMatch(/purchases|productMap|PRIVATE_RECEIPT/)
})

it.each([
	['this product', 'product-test', true],
	['another product', 'other', false],
])(
	'a closed cohort with a coupon for %s',
	async (_, restrictedToProductId, opens) => {
		data.session = null
		data.hasAccessToCohort = data.hasPurchasedCurrentProduct = false
		data.product.fields.openEnrollment = '2026-10-01T00:00:00Z'
		data.product.fields.closeEnrollment = '2026-10-10T00:00:00Z'
		data.commerceProps.couponFromCode = {
			restrictedToProductId,
			fields: { bypassSoldOut: true },
		}
		data.resolvedLoaderCoupon = { usedCouponId: 'coupon', source: 'code' }
		await render()
		const { CanEnroll } = mocks.compile.mock.calls[0]![1]
		expect(renderToStaticMarkup(CanEnroll({ children: 'BUY' }))).toBe(
			opens ? 'BUY' : '',
		)
	},
)

// The page takes a discount through checkout. A free place has no discount to
// take, and an ongoing sale can win over a code.
it.each([
	['no coupon', null, 'none', false],
	['a discount for this cohort', {}, 'code', true],
	['a discount for another cohort', { restrictedToProductId: 'x' }, 'code', false],
	['a discount that is used up', { maxUses: 1, usedCount: 1 }, 'code', false],
	['a free place', { percentageDiscount: 1 }, 'none', false],
	['a free place while a sale runs', { percentageDiscount: 1 }, 'default', false],
] as const)(
	'after enrollment closes, the box and the phone bar agree for %s',
	async (_, coupon, source, opens) => {
		mocks.drawBox = true
		data.session = null
		data.hasAccessToCohort = data.hasPurchasedCurrentProduct = false
		data.product.fields.openEnrollment = '2026-10-01T00:00:00Z'
		data.product.fields.closeEnrollment = '2026-10-10T00:00:00Z'
		data.commerceProps = {
			products: [data.product],
			couponFromCode: coupon && {
				id: 'coupon',
				isValid: true,
				restrictedToProductId: 'product-test',
				fields: { bypassSoldOut: true },
				...coupon,
			},
		}
		data.resolvedLoaderCoupon = { usedCouponId: 'coupon', source }
		const html = await render()
		mocks.drawBox = false
		expect({
			box: html.includes('action="/checkout"'),
			waitlist: html.includes('action="/waitlist"'),
			bar: />(Enroll Now|Join Waitlist)<\/a>/.exec(html)?.[1],
		}).toEqual({
			box: opens,
			waitlist: !opens,
			bar: opens ? 'Enroll Now' : 'Join Waitlist',
		})
	},
)

describe('hidden cohorts', () => {
	const hidden = [
		{ state: 'draft', visibility: 'public' },
		{ state: 'archived', visibility: 'public' },
		{ state: 'deleted', visibility: 'public' },
		{ state: 'published', visibility: 'private' },
	]
	const metadata = () =>
		generateDynamicCohortMetadata(
			{
				params: Promise.resolve({ slug: 'software-factories' }),
				searchParams: Promise.resolve({}),
			},
			Promise.resolve({}) as any,
		)

	it.each(hidden)('404s %j for a reader and hides its title', async (fields) => {
		Object.assign(cohort.fields, fields)
		signInWith(createMongoAbility([{ action: 'read', subject: 'Content' }]))
		await expect(render()).rejects.toThrow('not found')
		expect(mocks.data).not.toHaveBeenCalled()
		expect((await metadata()).title).toBeUndefined()
	})

	it('404s a deleted cohort that is still marked published', async () => {
		cohort.deletedAt = '2026-12-01T00:00:00.000Z'
		signInWith(createMongoAbility([]))
		await expect(render()).rejects.toThrow('not found')
	})

	it.each(hidden)('shows %j to someone who can edit it', async (fields) => {
		Object.assign(cohort.fields, fields)
		signInWith(
			createMongoAbility([
				{
					action: 'update',
					subject: 'Content',
					conditions: { createdById: 'author' },
				},
			]),
		)
		expect(await render()).toContain('You have purchased a ticket')
		expect((await metadata()).title).toBe(cohort.fields.title)
	})

	it('shows an unlisted cohort without reading the session', async () => {
		cohort.fields.visibility = 'unlisted'
		await render()
		expect(mocks.auth).not.toHaveBeenCalled()
	})
})

describe('workshop coverage across cohorts', () => {
	const cohortA = ['shared', 'only-a']
	const grant = (contentIds: string[]) => ({
		entitlementType: 'cohort-access',
		metadata: { contentIds },
	})
	beforeEach(async () => {
		const query = await vi.importActual<typeof import('@/lib/cohorts-query')>(
			'@/lib/cohorts-query',
		)
		mocks.data.mockImplementation(query.loadCohortPageData)
		mocks.commerce.mockResolvedValue({})
		mocks.auth.mockResolvedValue({
			session: data.session,
			ability: createMongoAbility([]),
		})
		Object.assign(cohort, {
			id: 'cohort-b',
			organizationId: null,
			createdByOrganizationMembershipId: null,
			createdAt: null,
			updatedAt: null,
			deletedAt: null,
			resources: ['shared', 'only-b'].map((id) => ({
				resourceId: id,
				resourceOfId: 'cohort-b',
				createdAt: null,
				updatedAt: null,
				deletedAt: null,
				resource: {
					...workshop(id, 'published'),
					fields: {
						slug: id,
						title: id,
						state: 'published',
						body: `paid-${id}`,
					},
				},
			})),
		})
		cohort.fields.postPurchaseBody = 'Private B <OfficeHoursSchedule />'
	})

	it('a buyer of A sees the shared workshop but not B-only content, body or office hours', async () => {
		mocks.entitlements.mockResolvedValue([
			grant(cohortA),
			{ ...grant(['only-b']), entitlementType: 'other' },
		])
		const html = await render()
		expect(html).toContain('Sales pitch')
		expect(html).not.toContain('Private B')
		expect(mocks.compile.mock.calls[0]![1].OfficeHoursSchedule).toBeUndefined()
		const sent = JSON.stringify(mocks.contents.mock.calls)
		expect(sent).toContain('paid-shared')
		expect(sent).toContain('only-b')
		expect(sent).not.toContain('paid-only-b')
	})

	it('keeps a cohort buyer covered when a new workshop is missing from the original grant', async () => {
		const product = {
			...data.product,
			type: 'cohort',
			createdAt: null,
			fields: { slug: 'cohort-b', state: 'published' },
		}
		cohort.resourceProducts = [
			{
				resourceId: cohort.id,
				productId: product.id,
				createdAt: null,
				updatedAt: null,
				deletedAt: null,
				product,
			},
		]
		mocks.entitlements.mockResolvedValue([grant(['shared'])])
		mocks.commerce.mockResolvedValue({
			purchases: [{ id: 'seat', productId: product.id, status: 'Valid' }],
		})
		expect(await render()).toContain('Private B')
		expect(JSON.stringify(mocks.contents.mock.calls)).toContain('paid-only-b')
		const widget = mocks.compile.mock.calls[0]![1].OfficeHoursSchedule({})
		expect(renderToStaticMarkup(widget)).toContain('synthetic-private')
	})

	it('does not treat an empty cohort as fully covered', async () => {
		cohort.resources = []
		mocks.entitlements.mockResolvedValue([grant(cohortA)])
		expect(await render()).toContain('Sales pitch')
		expect(mocks.compile.mock.calls[0]![1].OfficeHoursSchedule).toBeUndefined()
	})

	it('combines active grants covering all of B, keeping its workshops and office hours', async () => {
		mocks.entitlements.mockResolvedValue([grant(cohortA), grant(['only-b'])])
		expect(await render()).toContain('Private B')
		expect(JSON.stringify(mocks.contents.mock.calls)).toContain('paid-only-b')
		const widget = mocks.compile.mock.calls[0]![1].OfficeHoursSchedule({})
		expect(renderToStaticMarkup(widget)).toContain('synthetic-private')
	})
})

describe('reviewer access', () => {
	const reviewer = { name: 'reviewer', active: true, deletedAt: null }
	const viewAs = (user: object | null, rules: any[] = []) =>
		mocks.auth.mockResolvedValue({
			session: user ? { user } : null,
			ability: createMongoAbility(rules),
		})
	beforeEach(async () => {
		const query = await vi.importActual<typeof import('@/lib/cohorts-query')>(
			'@/lib/cohorts-query',
		)
		mocks.data.mockImplementation(query.loadCohortPageData)
		mocks.commerce.mockResolvedValue({})
		mocks.entitlements.mockResolvedValue([])
		Object.assign(cohort, {
			organizationId: null,
			createdByOrganizationMembershipId: null,
			createdAt: null,
			updatedAt: null,
			deletedAt: null,
			resources: ['one', 'two'].map((id) => ({
				resourceId: id,
				resourceOfId: cohort.id,
				createdAt: null,
				updatedAt: null,
				deletedAt: null,
				resource: {
					...workshop(id, 'published'),
					fields: {
						slug: id,
						title: id,
						state: 'published',
						body: `paid-${id}`,
					},
				},
			})),
		})
		cohort.fields.postPurchaseBody = 'Private body <OfficeHoursSchedule />'
	})

	const expectSalesPage = async () => {
		const html = await render()
		expect(html).toContain('Sales pitch')
		expect(html).not.toContain('Private body')
		expect(mocks.compile.mock.calls[0]![1].OfficeHoursSchedule).toBeUndefined()
		expect(JSON.stringify(mocks.contents.mock.calls)).not.toContain('paid-')
	}

	it('shows a reviewer the buyer body, office hours and every workshop, with nothing owned', async () => {
		viewAs({ id: 'reviewer', roles: [reviewer] }, [
			{ action: 'read', subject: 'Content' },
		])
		const html = await render()
		expect(html).toContain('Private body')
		expect(html).not.toContain('Sales pitch')
		const widget = mocks.compile.mock.calls[0]![1].OfficeHoursSchedule({})
		expect(renderToStaticMarkup(widget)).toContain('synthetic-private')
		const sent = JSON.stringify(mocks.contents.mock.calls)
		expect(sent).toContain('paid-one')
		expect(sent).toContain('paid-two')
		expect(mocks.entitlements).not.toHaveBeenCalled()
		expect(html).not.toContain('You have purchased a ticket')
		expect(html).not.toContain('Certificate tile')
		expect(await mocks.data.mock.results[0]!.value).toMatchObject({
			hasAccessToCohort: true,
			hasPurchasedCurrentProduct: false,
			existingPurchase: null,
		})
	})

	it.each([
		['inactive', { ...reviewer, active: false }],
		['deleted', { ...reviewer, deletedAt: '2026-12-01T00:00:00.000Z' }],
	])('keeps the sales page for a viewer whose reviewer role is %s', async (_, role) => {
		viewAs({ id: 'former-reviewer', roles: [role] })
		await expectSalesPage()
	})

	it.each([
		['an anonymous viewer', null],
		['a plain signed-in user', { id: 'learner', roles: [] }],
	])('keeps the sales page for %s with a conditional read rule', async (_, user) => {
		viewAs(user, [
			{ action: 'read', subject: 'Content', conditions: { id: 'free-lesson' } },
		])
		await expectSalesPage()
	})

	it('keeps the ticket and certificate for a reviewer who bought the cohort', async () => {
		const product = {
			...data.product,
			type: 'cohort',
			createdAt: null,
			fields: { slug: 'software-factories', state: 'published' },
		}
		cohort.resourceProducts = [
			{
				resourceId: cohort.id,
				productId: product.id,
				createdAt: null,
				updatedAt: null,
				deletedAt: null,
				product,
			},
		]
		mocks.commerce.mockResolvedValue({
			purchases: [{ id: 'seat', productId: product.id, status: 'Valid' }],
		})
		viewAs({ id: 'reviewer', roles: [reviewer] })
		const html = await render()
		expect(html).toContain('You have purchased a ticket')
		expect(html).toContain('Certificate tile')
	})
})

describe('cohort page viewers', () => {
	it('sends a non-buyer listing fields only for each workshop', async () => {
		data.hasAccessToCohort = false
		data.hasPurchasedCurrentProduct = false
		const paid = workshop('paid', 'published')
		data.workshops = [
			{
				...paid,
				fields: { ...paid.fields, body: 'SECRET_WORKSHOP_BODY' },
				resourceProducts: [{ product: { name: 'SECRET_PRODUCT_ROW' } }],
				resources: [
					{
						resource: {
							id: 'lesson-1',
							type: 'lesson',
							fields: { title: 'Lesson 1', body: 'SECRET_LESSON_BODY' },
						},
					},
				],
			},
		]
		await render()
		const sent = JSON.stringify(mocks.contents.mock.calls)
		expect(sent).toContain('Lesson 1')
		expect(sent).not.toContain('SECRET_')
	})

	it('a buyer without post-purchase copy keeps the standard page and never sees the sales pitch', async () => {
		const html = await render()
		expect(html).toContain('You have purchased a ticket to this cohort.')
		expect(html).not.toContain('Sales pitch')
		expect(mocks.compile.mock.calls[0]![0]).toBe('')
	})
	it('team buyer without a seat keeps the existing team or invite path and no private sessions', async () => {
		data.hasAccessToCohort = false
		data.hasPurchasedCurrentProduct = false
		data.existingPurchase = null
		data.commerceProps = {
			purchases: [
				{
					id: 'team-purchase',
					productId: 'product-test',
					bulkCouponId: 'team-coupon',
					status: 'Valid',
				},
			],
		}
		const html = await render()
		expect(html).not.toContain('You have purchased a ticket')
		expect(html).toContain('Team or invite path')
		expect(html).not.toContain('youtubeWatchUrl')
		expect(html).not.toContain('synthetic-private')
		expect(mocks.discord).not.toHaveBeenCalled()
	})
	it('a direct purchase keeps the buyer body and office hours even without workshop grants', async () => {
		data.hasAccessToCohort = false
		cohort.fields.postPurchaseBody =
			'Setup steps, Discord, Before We Start <OfficeHoursSchedule variant="lesson" />'
		const html = await render()
		expect(html).toContain('Setup steps, Discord, Before We Start')
		expect(html).toContain('You have purchased a ticket to this cohort.')
		expect(html).not.toContain('Sales pitch')
		const components = mocks.compile.mock.calls[0]![1]
		const widget = renderToStaticMarkup(components.OfficeHoursSchedule({}))
		expect(widget).toContain('synthetic-private')
	})
	it('a non-buyer sees the unchanged sales body with no private session props or MDX override', async () => {
		data.session = null
		data.hasAccessToCohort = false
		data.hasPurchasedCurrentProduct = false
		const html = await render()
		expect(html).toContain('Sales pitch')
		expect(html).not.toContain('youtubeWatchUrl')
		expect(html).not.toContain('synthetic-private')
		expect(mocks.compile.mock.calls[0]![1].OfficeHoursSchedule).toBeUndefined()
	})
	it('routes personalized HasDiscount, DiscountDeadline, and DiscountCountdown through shared expiry islands with identical pre-deadline SSR', async () => {
		data.hasAccessToCohort = false
		data.hasPurchasedCurrentProduct = false
		data.defaultCoupon = {
			id: 'coupon-sale-149',
			amountDiscount: 15000,
			percentageDiscount: 0,
			expires: new Date('2026-12-22T07:59:59.000Z'),
		}
		await render()
		const components = mocks.compile.mock.calls[0]![1]
		const hasDiscountEl = components.HasDiscount({
			children: <span>Sale live</span>,
			fallback: <span>Full price</span>,
		})
		expect(hasDiscountEl.props).toMatchObject({
			hasDiscount: true,
			expiresIso: '2026-12-22T07:59:59.000Z',
		})
		expect(renderToStaticMarkup(hasDiscountEl)).toBe('<span>Sale live</span>')
		expect(renderToStaticMarkup(components.DiscountDeadline({ format: 'short' }))).toContain(
			'data-deadline="2026-12-22T07:59:59.000Z"',
		)
		expect(renderToStaticMarkup(components.DiscountCountdown({}))).toContain(
			'data-countdown="2026-12-22T07:59:59.000Z"',
		)

		// When saleData exists without defaultCoupon, its expires is still forwarded.
		mocks.compile.mockClear()
		data.defaultCoupon = null
		data.saleData = {
			discountType: 'fixed',
			discountValue: 150,
			discountFormatted: '$150',
			expires: '2026-12-23T07:59:59.000Z',
		}
		await render()
		const saleOnlyComponents = mocks.compile.mock.calls[0]![1]
		expect(
			saleOnlyComponents.HasDiscount({ children: <span>Banner sale</span> })
				.props,
		).toMatchObject({
			hasDiscount: true,
			expiresIso: '2026-12-23T07:59:59.000Z',
		})
	})
})
