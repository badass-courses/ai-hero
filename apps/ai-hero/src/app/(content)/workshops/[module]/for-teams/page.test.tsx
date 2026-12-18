import * as React from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Route contract for /workshops/[module]/for-teams after the shared
// ForTeamsPage extraction: same 404 rule, seats only for a self-paced
// product, and the invoice band follows the product's sale state.

const mocks = vi.hoisted(() => ({
	workshop: null as any,
	product: null as any,
	pricingClosed: false,
	readCrashCourseOffer: vi.fn(async (_event: string): Promise<any> => null),
}))

vi.mock('@/lib/crash-course-pricing', () => ({
	readCrashCourseOffer: mocks.readCrashCourseOffer,
}))

vi.mock('@/lib/c5-pricing/switch-server', () => ({
	c5PricingClosed: vi.fn(async () => mocks.pricingClosed),
}))

vi.mock('next/navigation', () => ({
	notFound: () => {
		throw new Error('NEXT_NOT_FOUND')
	},
}))
vi.mock('@/lib/workshops-query', () => ({
	getCachedMinimalWorkshop: vi.fn(async () => mocks.workshop),
	getCachedWorkshopProduct: vi.fn(async () => mocks.product),
}))
vi.mock('@/utils/compile-mdx', () => ({
	compileMDX: vi.fn(async (source: string) => ({ content: source })),
}))
vi.mock('@/lib/team-invoice/team-invoice-server', () => ({
	isTeamInvoicingEnabled: () => true,
}))
vi.mock('@/components/for-teams/for-teams-page', () => ({
	ForTeamsPage: (props: unknown) => props,
	FOR_TEAMS_INNER: '',
}))
vi.mock('../../_components/workshop-pricing', () => ({
	WorkshopPricingClient: () => null,
	WorkshopPricingFallback: () => null,
}))
vi.mock('../../_components/workshop-public-pricing-server', () => ({
	PublicWorkshopPricing: () => null,
}))

import { ForTeamsPage } from '@/components/for-teams/for-teams-page'

import { c5PricingClosed } from '@/lib/c5-pricing/switch-server'

import WorkshopForTeamsPage, { dynamic, revalidate } from './page'

afterEach(() => {
	vi.useRealTimers()
})

const workshop = (forTeamsBody?: string) => ({
	id: 'workshop-test',
	type: 'workshop',
	fields: {
		title: 'Test Workshop',
		slug: 'test-workshop',
		description: 'A test workshop',
		...(forTeamsBody === undefined ? {} : { forTeamsBody }),
	},
})

const product = (overrides: Record<string, unknown> = {}) => ({
	id: 'product-test',
	type: 'self-paced',
	status: 1,
	quantityAvailable: -1,
	fields: { state: 'published', visibility: 'public' },
	...overrides,
})

const render = async () => {
	const element = (await WorkshopForTeamsPage({
		params: Promise.resolve({ module: 'test-workshop' }),
	})) as React.ReactElement<any>
	expect(element.type).toBe(ForTeamsPage)
	return element.props
}

describe('/workshops/[module]/for-teams', () => {
	beforeEach(() => {
		mocks.product = product()
		mocks.pricingClosed = false
		vi.clearAllMocks()
	})

	it.each([
		['ai-coding-crash-course', 'ai_coding_crash_course'],
		['software-factories', 'software_factories'],
		['ai-coding-for-real-engineers', 'ai_coding_completed_cohort'],
		['another-workshop', 'unsure'],
	])('preselects the matching course for %s', async (module, expected) => {
		mocks.workshop = workshop('## Team story')
		const page = await WorkshopForTeamsPage({ params: Promise.resolve({ module }) })
		expect(page.props.defaultProducts).toEqual([expected])
	})

	it('404s without a team story', async () => {
		mocks.workshop = workshop()
		await expect(render()).rejects.toThrow('NEXT_NOT_FOUND')
		mocks.workshop = workshop('')
		await expect(render()).rejects.toThrow('NEXT_NOT_FOUND')
	})

	it('sells seats and invoices for a published self-paced product', async () => {
		mocks.workshop = workshop('## Team story')
		const props = await render()
		expect(props.backHref).toBe('/workshops/test-workshop')
		expect(props.location).toBe('/workshops/test-workshop/for-teams')
		expect(props.source).toBe('test-workshop')
		expect(props.story).toBe('## Team story')
		expect(props.seats).not.toBeNull()
		expect(props.invoice).toEqual({
			productId: 'product-test',
			mode: 'invoice',
		})
		expect(props.quoteHref).toBeUndefined()
	})

	it('adds the printable quote route only alongside Crash Course self-serve invoicing', async () => {
		mocks.workshop = workshop('## Team story')
		mocks.product = product({ id: 'product-ma254' })
		const props = await render()
		expect(props.invoice).toEqual({
			productId: 'product-ma254',
			mode: 'invoice',
		})
		expect(props.quoteHref).toBe('/team-quote')
		mocks.product = product({
			id: 'product-ma254',
			fields: { state: 'draft' },
		})
		expect((await render()).quoteHref).toBeUndefined()
	})

	it.each([
		['2', 2],
		['17', 17],
		['100', 100],
		['101', undefined],
		['1', undefined],
		['3.5', undefined],
		[['3', '5'], undefined],
	] as const)(
		'uses only a valid quoted quantity %j for self-service invoicing',
		async (quoteSeats, expected) => {
			mocks.workshop = workshop(
				'If your company has to be invoiced before payment, ask about team access below and we will arrange it.',
			)
			mocks.product = product({ id: 'product-ma254' })
			const page = await WorkshopForTeamsPage({
				params: Promise.resolve({ module: 'ai-coding-crash-course' }),
				searchParams: Promise.resolve({
					quoteSeats:
						typeof quoteSeats === 'string' ? quoteSeats : [...quoteSeats],
				}),
			})
			expect(page.props.invoiceSeats).toBe(expected)
			expect(page.props.story).toContain('](#invoice)')
		},
	)

	it('passes the verified Crash Course sale terms to the page', async () => {
		mocks.workshop = workshop('## Team story')
		mocks.product = product({ id: 'product-ma254' })
		mocks.readCrashCourseOffer.mockResolvedValueOnce({
			standardPrice: null,
			listPrice: '$299',
			sale: {
				price: '$149',
				listPrice: '$299',
				checkoutBy: '11:59pm PT on December 21',
				letterDeadline: 'December 21 at 11:59 pm Pacific',
				lastDay: 'December 21',
				fiveSeats: '$745',
				endsAt: '2026-12-22T08:00:00.000Z',
			},
		})
		const props = await render()
		expect(mocks.readCrashCourseOffer).toHaveBeenCalledWith(
			'for_teams.crash_course.pricing_read_failed',
		)
		expect(props.sale).toEqual({
			perSeat: '$149',
			fiveSeats: '$745',
			lastDay: 'December 21',
			requestBy: '11:59pm PT on December 21',
		})
	})

	it.each([
		['no verified price', null],
		[
			'no active sale',
			{ standardPrice: '$299', listPrice: '$299', sale: null },
		],
	])('prints no sale terms with %s', async (_label, offer) => {
		mocks.workshop = workshop('## Team story')
		mocks.product = product({ id: 'product-ma254' })
		mocks.readCrashCourseOffer.mockResolvedValueOnce(offer)
		const props = await render()
		expect(props.sale).toBeNull()
		expect(props.showVolumePricing).toBe(Boolean(offer?.standardPrice))
	})

	it('reads no Crash Course pricing for other products', async () => {
		mocks.workshop = workshop('## Team story')
		expect((await render()).sale).toBeNull()
		expect(mocks.readCrashCourseOffer).not.toHaveBeenCalled()
	})

	it('offers no seats or invoice for a product that is not self-paced', async () => {
		mocks.workshop = workshop('## Team story')
		mocks.product = product({ type: 'membership' })
		const props = await render()
		expect(props.seats).toBeNull()
		expect(props.invoice).toBeNull()
	})

	it.each([
		['2026-10-25T18:58:59.999Z', false, false],
		['2026-10-25T18:59:00.000Z', false, true],
		['2026-11-01T12:00:00.000Z', false, true],
		['2026-11-01T12:00:00.000Z', true, false],
		['2026-11-10T07:59:59.000Z', false, false],
		['2026-11-11T12:00:00.000Z', false, false],
	])(
		'renders the promotion at %s with pricing closed=%s: %s',
		async (instant, closed, active) => {
			vi.useFakeTimers()
			vi.setSystemTime(new Date(instant))
			mocks.pricingClosed = closed
			mocks.workshop = workshop('## Team story')
			const page = await WorkshopForTeamsPage({
				params: Promise.resolve({ module: 'ai-coding-crash-course' }),
			})
			const html = renderToStaticMarkup(
				<QueryClientProvider client={new QueryClient()}>
					{page.props.promotion}
				</QueryClientProvider>,
			)
			if (active) {
				expect(html).toContain('Take your team further')
				expect(html).toContain('href="/s/c5-site-cta"')
				expect(html).toContain('href="#contact"')
				expect(html).toContain('one seat for each cohort seat')
			} else {
				expect(html).toBe('')
			}
		},
	)

	it('does not load or promote C5 on other workshop team pages', async () => {
		mocks.workshop = workshop('## Team story')
		expect((await render()).promotion).toBeNull()
		expect(c5PricingClosed).not.toHaveBeenCalled()
	})

	it('does not cache time-sensitive route HTML', () => {
		expect(dynamic).toBe('force-dynamic')
		expect(revalidate).toBe(0)
	})

	it('takes an invoice request while the product is unpublished', async () => {
		mocks.workshop = workshop('## Team story')
		mocks.product = product({
			fields: { state: 'draft', visibility: 'public' },
		})
		const props = await render()
		expect(props.invoice).toMatchObject({ mode: 'request' })
	})
})
