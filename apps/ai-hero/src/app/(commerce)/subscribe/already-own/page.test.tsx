import type { ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'

const getProduct = vi.hoisted(() => vi.fn())
vi.mock('@/lib/product-data.server', () => ({ getProduct }))
vi.mock('@/env.mjs', () => ({
	env: { NEXT_PUBLIC_SUPPORT_EMAIL: 'support@example.test' },
}))
vi.mock('@/components/layout-client', () => ({
	default: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}))

import AlreadyOwnPage from './page'

const page = async (
	type?: string,
	resource?: string,
	forTeamsBody: string | null = 'For teams',
) => {
	getProduct.mockResolvedValue(
		type
			? {
					name: 'The Course',
					type,
					resources: resource
						? [
								{
									resource: {
										type: resource,
										fields: { slug: 'the-course', forTeamsBody },
									},
								},
							]
						: [],
				}
			: null,
	)
	return renderToStaticMarkup(
		await AlreadyOwnPage({ searchParams: Promise.resolve({ product: 'p' }) }),
	)
}

it('sends the owner to the course, or to a team seat for someone else', async () => {
	const html = await page('self-paced', 'workshop')
	expect(html).toContain('Nothing was charged')
	expect(html).toContain('Buy it as a team seat. If you wanted something else')
	expect(html).toContain('mailto:support@example.test')
	expect(html).toContain('href="/workshops/the-course"')
	expect(html).toContain('Go to The Course')
	expect(html).toContain('href="/workshops/the-course/for-teams"')
})

it.each([
	['cohort', 'cohort', '/cohorts/the-course', 'For teams'],
	['self-paced', 'workshop', '/workshops/the-course', null],
])(
	'offers no team seat where there is no team page (%s)',
	async (type, resource, href, forTeamsBody) => {
		const html = await page(type, resource, forTeamsBody)
		expect(html).toContain(`href="${href}"`)
		expect(html).not.toContain('team seat')
		expect(html).toContain('mailto:support@example.test')
	},
)

it.each([[undefined], ['self-paced']])(
	'falls back to their purchases (%s)',
	async (type) => {
		const html = await page(type)
		expect(html).toContain('href="/invoices"')
		expect(html).not.toContain('team seat')
	},
)
