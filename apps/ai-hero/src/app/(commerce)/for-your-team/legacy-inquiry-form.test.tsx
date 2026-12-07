import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'

vi.mock('next-auth/react', () => ({
	useSession: () => ({ status: 'unauthenticated', data: null }),
}))
vi.mock('@/components/layout-client', () => ({
	default: ({ children }: React.PropsWithChildren) => <>{children}</>,
}))
vi.mock('@/components/c5-sale-switch', () => ({
	C5SaleSwitch: ({ fallback }: { fallback: React.ReactNode }) => fallback,
}))
vi.mock('@/components/landing/company-logo-grid', () => ({
	CompanyLogoGrid: () => null,
}))
vi.mock('@/components/landing/hero-shader', () => ({ HeroShader: () => null }))
vi.mock('@/components/pricing/pricing-inline', () => ({
	PricingInline: () => null,
}))
vi.mock('@/components/team-invoice/team-invoice-form', () => ({
	TeamInvoiceForm: () => null,
}))
vi.mock('@/components/team-inquiry/team-inquiry-actions', () => ({
	sendTeamInquiry: vi.fn(),
}))
vi.mock('@/lib/cohorts-query', () => ({ getCachedCohort: async () => null }))
vi.mock('@/lib/workshops-query', () => ({
	getCachedMinimalWorkshop: async () => null,
}))
vi.mock('@/env.mjs', () => ({ env: { NEXT_PUBLIC_URL: 'http://localhost' } }))
vi.mock(
	'../../(content)/workshops/_components/workshop-public-pricing-server',
	() => ({ PublicWorkshopPricing: () => null }),
)

import TeamPage from './page'

it('renders the legacy team-size quote form on /for-your-team', async () => {
	const html = renderToStaticMarkup(await TeamPage())
	expect(html).toContain('id="teamSize"')
	expect(html).toContain('Get team pricing')
	expect(html).not.toContain('id="invoiceSeatCount"')
	expect(html).not.toContain('Request team invoice')
})
