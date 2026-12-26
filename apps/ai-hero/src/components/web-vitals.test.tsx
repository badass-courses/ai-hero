// @vitest-environment happy-dom
import { readdir, readFile } from 'node:fs/promises'
import * as React from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { WebVitals } from './web-vitals'

type Report = (metric: unknown) => void

const tab = vi.hoisted(() => {
	// The sender reads this once, when it loads.
	process.env.NEXT_PUBLIC_AXIOM_INGEST_ENDPOINT = 'https://logs.example.test'
	return { pathname: '/', reports: [] as unknown[] }
})
vi.mock('next/navigation', () => ({ usePathname: () => tab.pathname }))
vi.mock('next/web-vitals', () => ({
	useReportWebVitals: (report: unknown) => {
		React.useEffect(() => void tab.reports.push(report), [report])
	},
}))
vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)

const beacon = vi.fn((_url: string, _body: string) => true)
beforeEach(() => {
	vi.useFakeTimers()
	Object.assign(navigator, { sendBeacon: beacon })
})
afterEach(() => {
	vi.useRealTimers()
	beacon.mockClear()
	tab.reports.length = 0
})

/** Opens a page and measures it, and tells what went to the logs. */
async function measure(pathname: string, metrics: unknown[]) {
	tab.pathname = pathname
	const root = createRoot(document.createElement('div'))
	await React.act(async () => root.render(<WebVitals />))
	metrics.forEach((metric) => (tab.reports[0] as Report)(metric))
	vi.runAllTimers()
	await React.act(async () => root.unmount())
	expect(beacon.mock.calls.every(([url]) => url === '/_axiom/web-vitals')).toBe(
		true,
	)
	return beacon.mock.calls.flatMap(([, body]) => JSON.parse(body).webVitals)
}
/** Like what a browser measured, which only shows its fields in JSON. */
const entry = (fields: object) => ({ toJSON: () => fields })

const query =
	'?email=ann%40site.test&ck_subscriber_id=kit-1&sh_kit=hash-1&coupon=coupon-1&session_id=cs_1&anything=else-1#part-1'
const page = `https://site.test/thanks/purchase${query}`

it('sends the numbers, and every address without its query', async () => {
	const sent = await measure('/thanks/purchase', [
		{
			id: 'v5-1',
			name: 'TTFB',
			value: 120.5,
			delta: 120.5,
			rating: 'good',
			navigationType: 'navigate',
			navigationURL: page,
			entries: [
				entry({ name: page, entryType: 'navigation', responseStart: 120.5 }),
			],
		},
		{
			id: 'v5-2',
			name: 'LCP',
			value: 900,
			entries: [
				entry({
					name: '',
					id: 'hero',
					size: 640,
					url: `https://site.test/_next/image${query}`,
				}),
			],
		},
		{
			id: 'v5-3',
			name: 'CLS',
			value: 0.01,
			entries: [
				entry({
					name: 'layout-shift',
					sources: [{ later: { address: `/welcome${query}` } }],
				}),
			],
		},
	])

	expect(sent).toEqual([
		{
			route: '/thanks/purchase',
			id: 'v5-1',
			name: 'TTFB',
			value: 120.5,
			delta: 120.5,
			rating: 'good',
			navigationType: 'navigate',
			navigationURL: 'https://site.test/thanks/purchase',
			entries: [
				{
					name: 'https://site.test/thanks/purchase',
					entryType: 'navigation',
					responseStart: 120.5,
				},
			],
		},
		{
			route: '/thanks/purchase',
			id: 'v5-2',
			name: 'LCP',
			value: 900,
			entries: [
				{
					name: '',
					id: 'hero',
					size: 640,
					url: 'https://site.test/_next/image',
				},
			],
		},
		{
			route: '/thanks/purchase',
			id: 'v5-3',
			name: 'CLS',
			value: 0.01,
			entries: [
				{
					name: 'layout-shift',
					sources: [{ later: { address: '/welcome' } }],
				},
			],
		},
	])
	expect(beacon.mock.calls.join()).not.toMatch(
		/ann|kit-1|hash-1|coupon-1|cs_1|else-1|part-1/,
	)
})

it.each([
	['/invoices/made-up-1', '/invoices/removed'],
	['/transfer/made-up-1/accept', '/transfer/removed/accept'],
	['/purchases/made-up-1', '/purchases/removed'],
	['/profile/made-up-1', '/profile/removed'],
	['/certificates/made-up-1', '/certificates/removed'],
	['/team-invoice/confirm/made-up-1', '/team-invoice/confirm/removed'],
	['/invoices', '/invoices'],
	['/posts/invoices/one', '/posts/invoices/one'],
])('sends %s as %s', async (path, clean) => {
	const [sent, withoutAddress] = await measure(path, [
		{ name: 'FCP', navigationURL: `https://site.test${path}`, entries: [] },
		{ name: 'TTFB' },
	])
	expect(sent.route).toBe(clean)
	expect(withoutAddress.route).toBe(clean)
	expect(sent.navigationURL).toBe(`https://site.test${clean}`)
})

it.each(['#token-1', '?token-1', '?a=1#token-1'])(
	'cuts %s off an address',
	async (end) => {
		const [sent] = await measure('/login', [
			{ name: 'FCP', navigationURL: `https://site.test/login${end}` },
		])
		expect(sent.navigationURL).toBe('https://site.test/login')
	},
)

/** What the logs get for one address of a slow picture. */
async function sentFor(url: string) {
	const [sent] = await measure('/', [{ name: 'LCP', entries: [{ url }] }])
	return sent.entries[0].url
}

it.each([
	['https://www.gravatar.com/avatar/hash-1?s=48', 'https://www.gravatar.com'],
	['https://gravatar.com/avatar/hash-1', 'https://gravatar.com'],
	['https://secure.gravatar.com/hash-1.json', 'https://secure.gravatar.com'],
	['HTTPS://WWW.GRAVATAR.COM/avatar/hash-1', 'HTTPS://WWW.GRAVATAR.COM'],
	['//www.gravatar.com/avatar/hash-1', '//www.gravatar.com'],
	['https://notgravatar.com/a.png', 'https://notgravatar.com/a.png'],
	['https://gravatar.com.site.test/a', 'https://gravatar.com.site.test/a'],
	[
		'https://site.test/gravatar.com/a.png',
		'https://site.test/gravatar.com/a.png',
	],
])('sends the picture %s as %s', async (url, clean) => {
	expect(await sentFor(url)).toBe(clean)
})

it.each([
	'https://site.test?made-up-1',
	'https://site.test#made-up-1',
	'/invoices/made-up-1/',
	'/profile/made-up-1/edit?y=1',
	'//site.test/a?x=made-up-1',
	'//site.test/invoices/made-up-1',
	'blob:https://site.test/a?made-up-1',
	'data:text/html,?made-up-1',
	'https://site.test/_next/image?url=%2Finvoices%2Fmade-up-1',
	'https://site.test:3000/invoices/made-up-1',
])('sends nothing private for %s', async (url) => {
	expect(await sentFor(url)).not.toMatch(/made-up-1/)
})

it('files each number under the page it is about', async () => {
	const sent = await measure('/', [
		{ name: 'FCP', navigationURL: 'https://site.test/' },
		{ name: 'FCP', navigationURL: `https://site.test/newsletter${query}` },
		{ name: 'LCP', navigationURL: 'https://site.test/invoices/made-up-1' },
		{ name: 'TTFB' },
	])
	expect(sent.map(({ route }) => route)).toEqual([
		'/',
		'/newsletter',
		'/invoices/removed',
		'/',
	])
})

it('asks for each measurement once, also after a move to another page', async () => {
	const root = createRoot(document.createElement('div'))
	for (const pathname of ['/', '/newsletter']) {
		tab.pathname = pathname
		await React.act(async () => root.render(<WebVitals />))
	}
	expect(tab.reports).toHaveLength(1)
	await React.act(async () => root.unmount())
})

it('is what every page uses, not the one that sends whole addresses', async () => {
	const files = (await readdir('src', { recursive: true })).filter((file) =>
		/(?<!\.test)\.tsx?$/.test(file),
	)
	const texts = await Promise.all(
		files.map((file) => readFile(`src/${file}`, 'utf8')),
	)
	expect(files.length).toBeGreaterThan(100)
	expect(files.filter((_, i) => texts[i]!.includes('AxiomWebVitals'))).toEqual([
		'components/web-vitals.tsx',
	])
	expect(texts[files.indexOf('app/layout.tsx')]).toContain('<WebVitals />')
})
