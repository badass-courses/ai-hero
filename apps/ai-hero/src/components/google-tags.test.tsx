import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/env.mjs', () => ({
	env: {
		NEXT_PUBLIC_GOOGLE_ANALYTICS: 'G-TEST1',
		NEXT_PUBLIC_GOOGLE_ADS_ID: 'AW-TEST1',
	},
}))
vi.mock('next/script', () => ({
	default: (props: { id?: string; src?: string }) => (
		<script id={props.id} src={props.src} />
	),
}))
vi.mock('@next/third-parties/google', () => ({
	GoogleAnalytics: ({ gaId }: { gaId: string }) => <script id={gaId} />,
}))

import { renderToStaticMarkup } from 'react-dom/server'

import { GoogleTags } from './google-tags'

beforeEach(() => {
	// Preview builds are production builds.
	vi.stubEnv('NODE_ENV', 'production')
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
})
