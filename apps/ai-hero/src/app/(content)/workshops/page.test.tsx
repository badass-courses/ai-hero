import type { ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'

import { getPublicWorkshops } from '@/lib/workshops-query'
import Workshops from './page'

const mocks = vi.hoisted(() => ({
	findWorkshops: vi.fn(),
	findProducts: vi.fn(),
	cachedWorkshops: vi.fn(),
	list: vi.fn((_props: unknown) => null),
}))
vi.mock('@/db', () => ({
	db: {
		query: {
			contentResource: { findMany: mocks.findWorkshops },
			contentResourceProduct: { findMany: mocks.findProducts },
		},
	},
}))
vi.mock('next/cache', () => ({ unstable_cache: (fn: unknown) => fn }))
vi.mock('@/lib/workshops-query', async (original) => ({
	...(await original<typeof import('@/lib/workshops-query')>()),
	getCachedPublicWorkshops: mocks.cachedWorkshops,
}))
vi.mock('@/lib/content-navigation-query', () => ({}))
vi.mock('@/lib/content-edit-guard', () => ({}))
vi.mock('@/lib/typesense-query', () => ({}))
vi.mock('@/server/auth', () => ({}))
vi.mock('@/server/logger', () => ({ log: { error: vi.fn() } }))
vi.mock('@/lib/pricing-query', () => ({
	getPublicPricingProps: async () => null,
}))
vi.mock('@/components/layout-client', () => ({
	default: ({ children }: { children: ReactNode }) => children,
}))
vi.mock('./_components/workshops-index-pricing', () => ({}))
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
const lesson = {
	type: 'lesson',
	fields: {
		state: 'draft',
		body: 'Lesson text',
		courseSync: { sourceId: 'video' },
	},
}
const fullWorkshop = {
	id: card.id,
	type: 'workshop',
	fields: {
		...card.fields,
		body: 'Sales copy',
		courseSync: { sourceId: 'course' },
	},
	resources: [
		{ resource: { type: 'section', resources: [{ resource: lesson }] } },
	],
}

it('hands only card fields to the client, even for a cached tree and cohort rows', async () => {
	mocks.cachedWorkshops.mockResolvedValueOnce([fullWorkshop])
	mocks.findProducts.mockResolvedValueOnce([
		{
			resource: {
				resources: [
					{ resource: { ...fullWorkshop, fields: { title: 'Duplicate' } } },
					{ resource: lesson },
					{ resource: { ...fullWorkshop, id: 'cohort' } },
				],
			},
		},
	])

	renderToStaticMarkup(await Workshops())

	expect(mocks.list).toHaveBeenCalledOnce()
	const [props] = mocks.list.mock.calls[0]!
	expect(props).toStrictEqual({
		initialWorkshops: [card, { ...card, id: 'cohort' }],
	})
	expect(JSON.stringify(props)).not.toMatch(/body|courseSync|Lesson text/)
})

it('queries public cards without loading sections or lessons', async () => {
	mocks.findWorkshops.mockResolvedValueOnce([fullWorkshop])
	const workshops = await getPublicWorkshops()
	expect(mocks.findWorkshops.mock.calls[0]![0]).not.toHaveProperty('with')
	expect(workshops).toStrictEqual([card])
})
