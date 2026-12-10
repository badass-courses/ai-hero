import * as React from 'react'
import { PreviewDeploymentContext } from '@/components/preview-deployment-context'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'

import { EventPricingWidgetContainer } from './event-pricing-widget-container'

vi.mock('@/env.mjs', () => ({
	env: { NEXT_PUBLIC_URL: 'https://canonical.example.test' },
}))
vi.mock('@/hooks/use-cta-gate', () => ({ useCtaGate: () => ({}) }))
vi.mock('@/components/cld-image', () => ({ CldImage: () => null }))
vi.mock('@/convertkit', () => ({ SubscribeToConvertkitForm: () => null }))
vi.mock('@/utils/analytics', () => ({ track: vi.fn() }))
vi.mock('./logged-in-waitlist-button', () => ({
	LoggedInWaitlistButton: () => null,
}))
vi.mock('@/app/(content)/workshops/_components/pricing-widget', () => ({
	PricingWidget: ({
		pricingWidgetOptions,
	}: {
		pricingWidgetOptions: { cancelUrl: string }
	}) => <form data-cancel-url={pricingWidgetOptions.cancelUrl} />,
}))

const inherited = 'https://canonical.example.test/inherited'
const override = 'https://canonical.example.test/override'

it.each([
	{ preview: true, expected: '/events/test-event' },
	{ preview: false, expected: override },
])(
	'resolves checkout cancel URLs with preview=$preview',
	({ preview, expected }) => {
		// The mocked pricing widget does not use the full commerce payload.
		const fixture = {
			event: { id: 'event-id', fields: { slug: 'test-event' } },
			searchParams: { allowPurchase: 'true' },
			products: [{ id: 'product-id', name: 'Test Event', status: 1 }],
			quantityAvailable: 10,
			totalQuantity: 10,
			purchaseCount: 0,
			availableBonuses: [],
			pricingDataLoader: new Promise(() => {}),
			pricingWidgetOptions: { cancelUrl: inherited },
			pricingWidgetOptionsOverride: { cancelUrl: override },
		} as unknown as React.ComponentProps<typeof EventPricingWidgetContainer>
		const html = renderToStaticMarkup(
			<PreviewDeploymentContext.Provider value={preview}>
				<EventPricingWidgetContainer {...fixture} />
			</PreviewDeploymentContext.Provider>,
		)
		expect(html).toContain(`data-cancel-url="${expected}"`)
		expect(html).not.toContain(inherited)
		if (preview) expect(html).not.toContain(override)
	},
)
