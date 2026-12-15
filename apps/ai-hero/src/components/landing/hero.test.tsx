import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'

import { Hero } from './hero'

vi.mock('@/db', () => ({}))
vi.mock('@/lib/cohort-stats', () => ({}))
vi.mock('@/lib/skills-query', () => ({}))
vi.mock('@/components/c5-sale-switch', () => ({ C5SaleSwitch: () => null }))
vi.mock('@/components/c5-join-cta', () => ({ C5JoinCta: () => null }))
vi.mock('../subscriber-count', () => ({ SubscriberCount: () => null }))
vi.mock('./hero-shader', () => ({ HeroShader: () => null }))
vi.mock('./lazy-hero-video', () => ({ HeroVideo: () => null }))

it('renders Markdown bold in the hero heading without rendering raw HTML', async () => {
	const html = renderToStaticMarkup(
		await Hero({ variant: 'page', h1: 'A **real** heading <mark>fixture</mark>' }),
	)
	const heading = html.match(/<h1[^>]*>(.*?)<\/h1>/)?.[1]
	expect(heading).toContain('<span class="font-bold">real</span>')
	expect(heading).not.toContain('<mark>')
})
