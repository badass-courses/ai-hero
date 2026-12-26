import type { ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'

import { getPublicWorkshops } from '@/lib/workshops-query'
import Workshops from './page'

const mocks = vi.hoisted(() => ({
	findWorkshops: vi.fn(),
	findProducts: vi.fn(),
	cachedWorkshops: vi.fn(),
	cachedPricing: vi.fn(async (): Promise<unknown> => null),
	list: vi.fn((_props: unknown) => null),
	pricing: vi.fn((_props: unknown) => null),
}))
vi.mock('@/db', () => ({
	db: {
		query: {
			contentResource: { findMany: mocks.findWorkshops },
			contentResourceProduct: { findMany: mocks.findProducts },
		},
	},
}))
vi.mock('next/cache', () => ({
	unstable_cache: (fn: unknown, [key]: string[]) =>
		key?.startsWith('public-pricing-props-') ? mocks.cachedPricing : fn,
}))
vi.mock('@/lib/workshops-query', async (original) => ({
	...(await original<typeof import('@/lib/workshops-query')>()),
	getCachedPublicWorkshops: mocks.cachedWorkshops,
}))
vi.mock('@/lib/content-navigation-query', () => ({}))
vi.mock('@/lib/content-edit-guard', () => ({}))
vi.mock('@/lib/typesense-query', () => ({}))
vi.mock('@/lib/products-query', () => ({}))
vi.mock('@/lib/seats-taken-query', () => ({}))
vi.mock('@/lib/coupon-display', () => ({}))
vi.mock('@/server/auth', () => ({}))
vi.mock('@/server/logger', () => ({ log: { error: vi.fn() } }))
vi.mock('@/components/layout-client', () => ({
	default: ({ children }: { children: ReactNode }) => children,
}))
vi.mock('./_components/workshops-index-pricing', () => ({
	WorkshopsIndexPricing: mocks.pricing,
	WorkshopsIndexPricingFallback: () => null,
}))
vi.mock('./_components/workshops-index-list', () => ({
	WorkshopsIndexList: mocks.list,
}))

const card = {
	id: 'public',
	fields: {
		slug: 'course',
		title: 'Course',
		description: 'Course description',
		visibility: 'public',
		state: 'published',
	},
}
const row = {
	id: card.id,
	type: 'workshop',
	fields: {
		...card.fields,
		body: 'Sales copy',
		courseSync: { sourceId: 'course' },
	},
}
const lesson = {
	type: 'lesson',
	fields: {
		state: 'draft',
		body: 'Lesson text',
		courseSync: { sourceId: 'video' },
	},
}
const fullWorkshop = {
	...row,
	resources: [
		{ resource: { type: 'section', resources: [{ resource: lesson }] } },
	],
}

it('keeps unlisted published cohort cards, but not drafts or cached trees', async () => {
	const cohort = {
		...fullWorkshop,
		id: 'cohort',
		fields: { ...row.fields, visibility: 'unlisted' },
	}
	const draft = {
		...cohort,
		id: 'draft',
		fields: { ...cohort.fields, state: 'draft' },
	}
	mocks.cachedWorkshops.mockResolvedValueOnce([fullWorkshop, draft])
	mocks.findProducts.mockResolvedValueOnce([
		{
			resource: {
				resources: [fullWorkshop, lesson, draft, cohort].map((resource) => ({
					resource,
				})),
			},
		},
	])

	renderToStaticMarkup(await Workshops())

	expect(mocks.list).toHaveBeenCalledOnce()
	const [props] = mocks.list.mock.calls[0]!
	expect(props).toStrictEqual({
		initialWorkshops: [
			card,
			{ id: 'cohort', fields: { ...card.fields, visibility: 'unlisted' } },
		],
	})
	expect(JSON.stringify(props)).not.toMatch(/body|courseSync|Lesson text/)
})

it('queries only card rows and keeps valid cards alongside null or malformed fields', async () => {
	mocks.findWorkshops.mockResolvedValueOnce([
		row,
		{ ...row, id: 'bad', fields: null },
		{
			...row,
			id: 'nullable',
			fields: {
				...row.fields,
				description: null,
				body: null,
				coverImage: null,
			},
		},
	])
	const workshops = await getPublicWorkshops()
	const [query] = mocks.findWorkshops.mock.calls[0]!
	expect(query).not.toHaveProperty('with')
	expect(query.columns).toStrictEqual({ id: true, type: true, fields: true })
	expect(workshops).toStrictEqual([
		card,
		{ id: 'nullable', fields: { ...card.fields, description: undefined } },
	])
})

it('strips lessons from cached cohort pricing before passing it to the widget', async () => {
	const product = {
		id: 'ticket',
		type: 'cohort',
		status: 1,
		fields: { slug: 'ticket', state: 'published', visibility: 'public' },
		resources: [
			{
				resource: {
					type: 'cohort',
					fields: { slug: 'live' },
					resources: [{ resource: fullWorkshop }],
				},
			},
		],
	}
	mocks.cachedWorkshops.mockResolvedValueOnce([])
	mocks.findProducts.mockResolvedValueOnce([])
	mocks.cachedPricing.mockResolvedValueOnce({
		product,
		allowPurchase: true,
		commerceProps: {
			products: [product, {
				id: 'catalog', type: 'cohort-archive', status: 1,
				fields: { slug: 'ai-hero-catalog-access', state: 'draft', visibility: 'unlisted' },
			}],
		},
		pricingData: {
			formattedPrice: { ...product, calculatedPrice: 89 },
			quantityAvailable: -1,
		},
	})

	renderToStaticMarkup(await Workshops())

	expect(mocks.pricing).toHaveBeenCalledOnce()
	const [props] = mocks.pricing.mock.calls[0]!
	expect(props).toMatchObject({
		purchasedHref: '/cohorts/live',
		product: { id: 'ticket', resources: [] },
		initialCommerceProps: { products: [{ resources: [] }] },
		quantityAvailable: -1,
	})
	const price = await (props as { pricingDataLoader: Promise<unknown> })
		.pricingDataLoader
	expect(price).toMatchObject({
		formattedPrice: { calculatedPrice: 89, resources: [] },
	})
	expect(JSON.stringify(price)).not.toMatch(/body|courseSync|Lesson text/)
	expect(JSON.stringify(props)).not.toContain('ai-hero-catalog-access')
	expect(JSON.stringify(props)).not.toMatch(/body|courseSync|Lesson text/)
})
