import { beforeEach, expect, it, vi } from 'vitest'
import { plan } from './plan'

const query = vi.hoisted(() => vi.fn())
vi.mock('@/db', async () => {
	const { drizzle } = await import('drizzle-orm/mysql2')
	const schema = await import('@/db/schema')
	const db = drizzle.mock({ schema, mode: 'planetscale' })
	Object.assign(db.$client, { query })
	return { db }
})
vi.mock('@/db/client', async () => import('@/db'))
vi.mock('@/env.mjs', () => ({ env: {} }))
vi.mock('@/lib/youtube-data', () => ({}))
vi.mock('@/lib/kit-data', () => ({}))
vi.mock('@/server/logger', () => ({ log: { warn: vi.fn(), error: vi.fn() } }))
const view = plan.forCaller(new Set(['analytics:read', 'content:read']))
beforeEach(() => {
	query.mockReset().mockResolvedValue([[], []])
})

it('binds the product and window through the actual revenue engine', async () => {
	query.mockResolvedValueOnce([[['9.99', 1]], []])
	expect(
		await view.call('analytics__revenue_summary', {
			productId: 'sample',
			range: '7d',
		}),
	).toEqual({ totalRevenue: 9.99, purchaseCount: 1, avgOrderValue: 9.99 })
	const [{ sql }, values] = query.mock.calls[0]!
	expect(sql).toContain('sum(')
	expect(values).toEqual(
		expect.arrayContaining(['Valid', 'Restricted', 'sample']),
	)
	expect(sql).not.toContain('sample')
})
it('groups PPP in SQL without selecting purchase rows', async () => {
	await view.call('analytics__revenue_countries', { productId: 'sample' })
	const [{ sql }, values] = query.mock.calls[0]!
	expect(sql).toContain('GROUP BY p.country')
	expect(sql).toContain('AS pppRevenue')
	expect(values).toContain('sample')
	expect(sql).not.toMatch(/email|userid|sample/i)
})
it('builds bounded CMS reads against the app schema and binds search input', async () => {
	await view.call('cms__search', { q: 'synthetic', type: 'workshop' })
	const [{ sql }, values] = query.mock.calls[0]!
	expect(values).toEqual(expect.arrayContaining(['workshop', 'synthetic']))
	expect(sql).not.toMatch(/synthetic|questionresponse|ai_user/i)
	await expect(
		view.call('cms__surveys', { slugOrId: 'draft' }),
	).rejects.toMatchObject({ code: 'not_found' })
	expect(query.mock.calls[1]![1]).toContain('draft')
})
