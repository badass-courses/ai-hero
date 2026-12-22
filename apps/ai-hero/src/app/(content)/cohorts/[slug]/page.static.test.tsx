import type { ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
	cohort: vi.fn(),
	publicData: vi.fn(),
	alumniCount: vi.fn(),
	compile: vi.fn(),
	ctaGate: vi.fn(),
	giftShare: vi.fn(),
}))

vi.mock('react', async (original) => ({
	...(await original<typeof import('react')>()),
	Suspense: () => null,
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
	useRouter: () => ({ push: vi.fn() }),
}))
vi.mock('next-auth/react', () => ({
	useSession: () => ({ status: 'unauthenticated' }),
}))
vi.mock('@/components/layout-client', () => ({
	default: ({ children }: { children: ReactNode }) => children,
}))
vi.mock('@/lib/cohorts-query', () => ({
	getCachedCohort: mocks.cohort,
	getCachedCohortAnyState: mocks.cohort,
	loadPublicCohortPageData: mocks.publicData,
	loadCohortPageData: vi.fn(() => {
		throw new Error('dynamic loadCohortPageData must not run on static page')
	}),
}))
vi.mock('@/hooks/use-cta-gate', () => ({
	useCtaGate: mocks.ctaGate,
}))
vi.mock('@/server/auth', () => ({
	getServerAuthSession: vi.fn(async () => {
		throw new Error('a public cohort must not read the session')
	}),
}))
vi.mock('@/lib/cohort-stats', () => ({
	getCachedCohortAlumniCount: mocks.alumniCount,
	formatAlumniCount: (n: number) => (n >= 1000 ? `${n}+` : null),
}))
vi.mock('@/utils/compile-mdx', () => ({ compileMDX: mocks.compile }))
vi.mock('@/env.mjs', () => ({
	env: {
		NEXT_PUBLIC_URL: 'https://www.aihero.dev',
		NEXT_PUBLIC_APP_NAME: 'ai-hero',
	},
}))
vi.mock('@/lib/users', () => ({
	discordAccountsForCurrentUser: vi.fn(async () => false),
}))
vi.mock('@/lib/subscriber-gate', () => ({
	getSubscriberForGating: vi.fn(async () => null),
}))
vi.mock('@/lib/c5-pricing/gift-server', () => ({
	signedGiftFact: vi.fn(async () => null),
	giftEnrollmentAccess: vi.fn(async () => false),
}))
vi.mock('@/components/gift-share-attribution', () => ({
	GiftShareAttribution: () => null,
}))
vi.mock('@/lib/product-slug-map', () => ({
	getActiveProductSlugMap: vi.fn(async () => new Map()),
}))
vi.mock('@/lib/subscriber-marketing/product-events', () => ({
	pageViewFact: () => null,
}))
vi.mock('@/lib/subscriber-marketing/product-events-live', () => ({
	scheduleProductEvents: vi.fn(),
}))
vi.mock('@/components/pricing/has-purchased', () => ({
	HasPurchased: () => null,
}))
vi.mock('../../_components/cohort-certificate-container', () => ({
	Certificate: () => null,
}))
vi.mock('./_components/cohort-certificate-progress', () => ({
	CohortCertificateProgress: () => null,
}))
vi.mock('./_components/cohort-buyer-strip', () => ({
	CohortBuyerStrip: () => null,
}))
vi.mock('./_components/private-comp-offer', () => ({
	PrivateCompOffer: () => null,
}))
vi.mock('@/components/office-hours-schedule', () => ({
	OfficeHoursSchedule: () => null,
}))
vi.mock('@/lib/c5-pricing/gift-share', () => ({
	giftSharePresentation: mocks.giftShare,
	giftShareTitle: (firstName: string | null, available: boolean) =>
		firstName === null
			? available
				? 'A gift for you'
				: 'An AI Hero legend recommends'
			: available
				? `Gift from ${firstName}`
				: `${firstName} recommends`,
}))
vi.mock('@/components/cld-image', () => ({ CldImage: () => null }))
vi.mock('@/components/c5-past-cohort-callout', () => ({
	C5PastCohortCallout: () => null,
}))
vi.mock('@/components/cohort-waitlist-form', () => ({
	WaitlistForm: ({
		productName,
		knownIdentity,
	}: {
		productName: string
		knownIdentity?: boolean
	}) => (
		<div
			data-waitlist-form={productName}
			data-known-identity={String(Boolean(knownIdentity))}
		/>
	),
}))
vi.mock('@/components/commerce/checkout-survey-buy-button', () => ({
	CheckoutSurveyBuyButton: ({ children }: { children?: ReactNode }) => (
		<button data-checkout-survey-btn="">{children}</button>
	),
}))
vi.mock('@/components/contributor', () => ({ Contributor: () => null }))
vi.mock('@/components/pricing/discount-countdown', () => ({
	DiscountCountdown: ({ date }: { date: Date }) => (
		<span data-countdown={date.toISOString()} />
	),
}))
vi.mock('@/components/pricing/discount-deadline', () => ({
	DiscountDeadline: ({ expires }: { expires: Date | null }) => (
		<span data-deadline={expires ? expires.toISOString() : 'none'} />
	),
}))
vi.mock('@/components/pricing/pricing-inline', () => ({
	PricingInline: ({ type }: { type: string }) => (
		<span data-pricing-inline={type} />
	),
}))
vi.mock('@/lib/structured-data', () => ({
	CourseStructuredData: () => <script id="course-jsonld" />,
	ProductStructuredData: () => <script id="product-jsonld" />,
}))
vi.mock('@coursebuilder/commerce-next/pricing/pricing', () => ({
	Root: ({ children }: { children: ReactNode }) => (
		<div data-pricing-root="">{children}</div>
	),
	Product: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}))
vi.mock('../../workshops/_components/edit-workshop-button', () => ({
	EditWorkshopButton: () => null,
}))
vi.mock('./_components/cohort-fact-strip', () => ({
	CohortFactStrip: ({ alumniLabel }: { alumniLabel: string | null }) => (
		<div data-fact-strip={alumniLabel ?? ''} />
	),
}))
vi.mock('./_components/cohort-includes', () => ({
	CohortIncludes: () => <div data-cohort-includes="" />,
}))
vi.mock('./_components/cohort-sidebar', () => ({
	CohortSidebar: ({
		children,
		mobileCta,
	}: {
		children: ReactNode
		mobileCta: string
	}) => <aside data-mobile-cta={mobileCta}>{children}</aside>,
}))
vi.mock('./_components/cohort-pricing-widget-container', () => ({
	CohortPricingWidgetContainer: ({
		isOnWaitlist,
		knownIdentity,
	}: {
		isOnWaitlist: boolean
		knownIdentity: boolean
	}) => (
		<div
			data-pricing-rail=""
			data-on-waitlist={String(isOnWaitlist)}
			data-known-identity={String(knownIdentity)}
		/>
	),
}))
vi.mock('./_components/cohort-enroll-price', () => ({
	CohortEnrollPrice: () => null,
}))
vi.mock('./_components/cohort-contents', () => ({
	CohortContents: () => <div data-cohort-contents="" />,
}))

import CohortPage, {
	dynamic,
	dynamicParams,
	generateMetadata,
	generateStaticParams,
	revalidate,
} from './page'
import { generateDynamicCohortMetadata } from './_components/cohort-page-view'
import {
	CohortStaticComingSoonWaitlist,
	CohortStaticEnroll,
	CohortStaticPricingRail,
	CohortStaticSidebar,
} from './_components/cohort-static-client'

const makeCohort = (overrides: Record<string, unknown> = {}) => ({
	id: 'cohort-c5',
	type: 'cohort',
	fields: {
		slug: 'software-factories-for-real-engineers-xdy1m',
		title: 'Software Factories for Real Engineers',
		description: 'Build production software factories with AI agents.',
		body: 'Public sales body',
		postPurchaseBody: 'Private post-purchase body',
		forTeamsBody: 'Team story',
		image: 'https://res.cloudinary.com/example/c5.png',
		startsAt: '2026-12-15T17:00:00Z',
		timezone: 'America/Los_Angeles',
		state: 'published',
		visibility: 'public',
		officeHoursSessions: [
			{
				id: 'oh-1',
				title: 'Office hours 1',
				startsAt: '2026-12-16T17:00:00Z',
				endsAt: '2026-12-16T18:00:00Z',
				youtubeBroadcastId: 'secret-id',
				youtubeWatchUrl: 'https://youtube.com/watch?v=secret-id',
			},
		],
		...overrides,
	},
	resources: [],
})

describe('static ISR /cohorts/[slug] route', () => {
	beforeEach(() => {
		vi.clearAllMocks()
		vi.useFakeTimers()
		vi.setSystemTime(new Date('2026-12-10T12:00:00Z'))
		mocks.ctaGate.mockReturnValue({ subscriber: null, isResolved: true })
		mocks.alumniCount.mockResolvedValue(2500)
		mocks.compile.mockImplementation(async (source: string) => ({
			content: <p>{source}</p>,
		}))
	})

	afterEach(() => {
		vi.useRealTimers()
	})

	it('exports static ISR route config so signed-out views are served from cache', async () => {
		expect(dynamic).toBe('force-static')
		expect(dynamicParams).toBe(true)
		expect(revalidate).toBe(300)
		expect(await generateStaticParams()).toEqual([])
	})

	it('generates canonical metadata without reading searchParams', async () => {
		const cohort = makeCohort()
		mocks.cohort.mockResolvedValue(cohort)

		const meta = await generateMetadata(
			{
				params: Promise.resolve({
					slug: 'software-factories-for-real-engineers-xdy1m',
				}),
			},
			Promise.resolve({}) as any,
		)

		expect(meta.title).toBe('Software Factories for Real Engineers')
		expect(meta.alternates?.canonical).toBe(
			'/cohorts/software-factories-for-real-engineers-xdy1m',
		)
		expect((meta.openGraph?.images as any)?.[0]?.url).toBe(
			'https://res.cloudinary.com/example/c5.png',
		)
		expect(mocks.giftShare).not.toHaveBeenCalled()
	})

	it('preserves gift-share OG metadata on dynamic metadata generator for ?via= links', async () => {
		const cohort = makeCohort()
		mocks.cohort.mockResolvedValue(cohort)
		mocks.giftShare.mockResolvedValue({
			firstName: 'Alice',
			available: true,
			closed: false,
			codeRef: 'gift-1',
			expiresAt: null,
		})

		const meta = await generateDynamicCohortMetadata(
			{
				params: Promise.resolve({
					slug: 'software-factories-for-real-engineers-xdy1m',
				}),
				searchParams: Promise.resolve({ via: 'alice-gift' }),
			},
			Promise.resolve({}) as any,
		)

		expect(meta.title).toBe(
			'Gift from Alice: Software Factories for Real Engineers',
		)
		expect((meta.openGraph?.images as any)?.[0]?.url).toBe(
			'https://www.aihero.dev/api/og/gift?via=alice-gift',
		)
	})

	it('renders public sales shell with pricing rail, active sale coupon scope, and never leaks buyer-only content', async () => {
		const cohort = makeCohort()
		const product = {
			id: 'product-s00zs',
			name: 'Software Factories for Real Engineers',
			status: 1,
			quantityAvailable: -1,
			fields: {
				state: 'published',
				visibility: 'public',
				openEnrollment: '2026-12-01T00:00:00Z',
				closeEnrollment: '2026-12-20T00:00:00Z',
			},
		}
		const defaultCoupon = {
			id: 'coupon-sale-149',
			amountDiscount: 15000,
			percentageDiscount: 0,
			expires: new Date('2026-12-21T07:59:59Z'),
		}
		mocks.publicData.mockResolvedValue({
			cohort,
			product,
			pricingDataLoader: Promise.resolve({
				formattedPrice: { unitPrice: 299, calculatedPrice: 149 },
				purchaseToUpgrade: null,
				quantityAvailable: -1,
			}),
			commerceProps: { country: 'US', products: [product] },
			purchaseCount: 0,
			quantityAvailable: -1,
			totalQuantity: 0,
			defaultCoupon,
			saleData: null,
			workshops: [],
		})

		const html = renderToStaticMarkup(
			await CohortPage({
				params: Promise.resolve({
					slug: 'software-factories-for-real-engineers-xdy1m',
				}),
			}),
		)

		expect(html).toContain('Public sales body')
		expect(html).toContain('data-pricing-rail=""')
		expect(html).toContain('data-mobile-cta="enroll"')
		expect(html).toContain('data-fact-strip="2500+"')
		expect(html).not.toContain('Private post-purchase body')
		expect(html).not.toContain('secret-id')
		expect(html).not.toContain('youtubeWatchUrl')

		const [source, components, options] = mocks.compile.mock.calls[0]!
		expect(source).toBe('Public sales body')
		expect(components.OfficeHoursSchedule).toBeUndefined()
		expect(options.scope).toMatchObject({
			discountType: 'fixed',
			discountValue: 150,
		})
		expect(
			renderToStaticMarkup(components.HasDiscount({ children: 'Sale live' })),
		).toBe('Sale live')
		expect(
			renderToStaticMarkup(components.HasPurchased({ children: 'Secret' })),
		).toBe('')
	})

	it('renders coming-soon waitlist shell when product is still draft', async () => {
		const cohort = makeCohort()
		const product = {
			id: 'product-draft',
			name: 'Upcoming Cohort',
			status: 1,
			quantityAvailable: -1,
			fields: { state: 'draft', visibility: 'public' },
		}
		mocks.publicData.mockResolvedValue({
			cohort,
			product,
			pricingDataLoader: Promise.resolve({
				formattedPrice: null,
				purchaseToUpgrade: null,
				quantityAvailable: -1,
			}),
			commerceProps: { country: 'US', products: [product] },
			purchaseCount: 0,
			quantityAvailable: -1,
			totalQuantity: 0,
			defaultCoupon: null,
			saleData: null,
			workshops: [],
		})

		const html = renderToStaticMarkup(
			await CohortPage({
				params: Promise.resolve({ slug: 'upcoming-cohort' }),
			}),
		)

		expect(html).toContain('data-mobile-cta="waitlist"')
		expect(html).toContain('data-waitlist-form="Upcoming Cohort"')
		expect(html).not.toContain('data-pricing-rail=""')
	})

	it('hydrates waitlist membership and known identity on the client from useCtaGate', () => {
		mocks.ctaGate.mockReturnValue({
			subscriber: {
				state: 'active',
				hasIdentity: true,
				fields: { waitlist_upcoming_cohort: '2026-12-01' },
			},
			isResolved: true,
		})

		const sidebarHtml = renderToStaticMarkup(
			<CohortStaticSidebar
				cohort={makeCohort() as any}
				productName="Upcoming Cohort"
				productState="draft"
				hasActiveProduct
				initialPhase="before-open"
			>
				<div />
			</CohortStaticSidebar>,
		)
		expect(sidebarHtml).toContain('data-mobile-cta="on-waitlist"')

		const railHtml = renderToStaticMarkup(
			<CohortStaticPricingRail
				{...({
					cohort: makeCohort(),
					product: { name: 'Upcoming Cohort' },
					workshops: [],
					lessonCount: 0,
					initialPhase: 'before-open',
					timezone: 'America/Los_Angeles',
				} as any)}
			/>,
		)
		expect(railHtml).toContain('data-on-waitlist="true"')
		expect(railHtml).toContain('data-known-identity="true"')

		const comingSoonHtml = renderToStaticMarkup(
			<CohortStaticComingSoonWaitlist productName="Upcoming Cohort" />,
		)
		expect(comingSoonHtml).toContain('You are on the waitlist')

		const inlineHtml = renderToStaticMarkup(
			<CohortStaticEnroll
				productName="Upcoming Cohort"
				productState="draft"
				hasActiveProduct
				timezone="America/Los_Angeles"
				initialPhase="before-open"
				initialOpenDateString="December 15"
				enrollButton={<button>Enroll</button>}
			/>,
		)
		expect(inlineHtml).toContain('You are on the waitlist')
		expect(inlineHtml).toContain('Enrollment opens December 15')
	})
})
