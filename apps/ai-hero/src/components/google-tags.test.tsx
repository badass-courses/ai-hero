// @vitest-environment happy-dom
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/env.mjs', () => ({
	env: {
		NEXT_PUBLIC_GOOGLE_ANALYTICS: 'G-TEST1',
		NEXT_PUBLIC_GOOGLE_ADS_ID: 'AW-TEST1',
	},
}))
const at = vi.hoisted(() => ({ path: '/' }))
vi.mock('next/navigation', () => ({ usePathname: () => at.path }))
vi.mock('next/script', () => ({
	default: (props: { id?: string; src?: string }) => (
		<script id={props.id} src={props.src} />
	),
}))
vi.mock('@next/third-parties/google', () => ({
	GoogleAnalytics: ({ gaId }: { gaId: string }) => <script id={gaId} />,
}))

import { createRoot } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'

import { GoogleTags } from './google-tags'

beforeEach(() => {
	// Preview builds are production builds.
	vi.stubEnv('NODE_ENV', 'production')
	at.path = '/'
})
afterEach(() => {
	vi.unstubAllEnvs()
})

describe('GoogleTags', () => {
	it.each(['preview', 'development', ''])(
		'renders no Google script when VERCEL_ENV is "%s"',
		(deployment) => {
			vi.stubEnv('VERCEL_ENV', deployment)
			expect(renderToStaticMarkup(<GoogleTags />)).toBe('')
		},
	)

	it('renders Analytics and Ads on production', () => {
		vi.stubEnv('VERCEL_ENV', 'production')
		const html = renderToStaticMarkup(<GoogleTags />)
		expect(html).toContain('G-TEST1')
		expect(html).toContain('gtag/js?id=AW-TEST1')
		expect(html).toContain('google-ads-remarketing')
	})

	it.each([
		'/invoices/abc',
		'/transfer/abc',
		'/team-invoice/confirm/abc',
		'/profile/abc',
		'/certificates/abc',
	])('renders neither on %s', (path) => {
		vi.stubEnv('VERCEL_ENV', 'production')
		at.path = path
		const html = renderToStaticMarkup(<GoogleTags />)
		expect(html).not.toContain('G-TEST1')
		expect(html).not.toContain('AW-TEST1')
	})

	it.each(['/invoices', '/profile', '/posts/invoices/abc'])(
		'renders both on %s',
		(path) => {
			vi.stubEnv('VERCEL_ENV', 'production')
			at.path = path
			const html = renderToStaticMarkup(<GoogleTags />)
			expect(html).toContain('G-TEST1')
			expect(html).toContain('AW-TEST1')
		},
	)

	it.each([
		{
			opened: '/certificates/abc',
			then: ['/profile/abc', '/', '/invoices/abc'],
			tags: ['', '', 'Analytics', 'Analytics'],
		},
		{
			opened: '/',
			then: ['/invoices/abc', '/'],
			tags: ['Analytics Ads', 'Analytics Ads', 'Analytics Ads'],
		},
	])('in a tab opened on $opened', async ({ opened, then, tags }) => {
		vi.stubEnv('VERCEL_ENV', 'production')
		vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
		const container = document.createElement('div')
		const root = createRoot(container)
		const seen: string[] = []
		for (const path of [opened, ...then]) {
			at.path = path
			await act(async () => root.render(<GoogleTags />))
			seen.push(
				[
					container.querySelector('#G-TEST1') && 'Analytics',
					container.querySelector('#google-ads-remarketing') && 'Ads',
				]
					.filter(Boolean)
					.join(' '),
			)
		}
		await act(async () => root.unmount())
		vi.unstubAllGlobals()
		expect(seen).toEqual(tags)
	})
})
