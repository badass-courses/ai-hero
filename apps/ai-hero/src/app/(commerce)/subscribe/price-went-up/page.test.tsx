import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'

const session = vi.hoisted(() => vi.fn(async (): Promise<unknown> => ({})))
vi.mock('@/env.mjs', () => ({
	env: { NEXT_PUBLIC_URL: 'https://www.aihero.dev' },
}))
vi.mock('@/server/auth', () => ({ getServerAuthSession: session }))
vi.mock('@/components/layout-client', () => ({
	default: ({ children }: { children: React.ReactNode }) => children,
}))
vi.mock('next/navigation', () => ({
	notFound: () => {
		throw new Error('404')
	},
}))

import PriceWentUpPage from './page'

const show = async (query: Record<string, string | string[]>) =>
	renderToStaticMarkup(
		await PriceWentUpPage({ searchParams: Promise.resolve(query) }),
	)
const order = {
	shownTotalCents: '23920',
	totalCents: '29900',
	cancelUrl: 'https://www.aihero.dev/workshops/a?b=c',
}

it('says both prices and leads back to the page', async () => {
	const html = await show(order)
	expect(html).toContain('Your price is different')
	expect(html).toContain(
		'You chose $239.20. The price is now $299. We haven’t charged you anything.',
	)
	expect(html).toContain('href="https://www.aihero.dev/workshops/a?b=c"')
})

it('says it is the price for their account when they are signed in', async () => {
	session.mockResolvedValueOnce({ session: { user: { id: 'user-1' } } })
	expect(await show(order)).toContain(
		'You chose $239.20. The price for your account is $299. We haven’t charged you anything.',
	)
})

it.each([
	'https://elsewhere.example/x',
	'//elsewhere.example',
	'javascript:x',
	'',
])('leads home instead of to %s', async (cancelUrl) => {
	expect(await show({ ...order, cancelUrl })).toContain(
		'href="https://www.aihero.dev/"',
	)
})

it.each([
	{ shownTotalCents: '' },
	{ totalCents: 'a lot' },
	{ totalCents: ['1', '2'] },
	{ totalCents: '23920' },
])('is no page for %o', async (more) => {
	await expect(show({ ...order, ...more })).rejects.toThrow('404')
})
