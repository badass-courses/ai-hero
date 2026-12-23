// @vitest-environment happy-dom
import * as React from 'react'
import { PostNewsletterForm } from '@/app/(content)/_components/post-newsletter-form'
import { CohortPricingWidgetContainer } from '@/app/(content)/cohorts/[slug]/_components/cohort-pricing-widget-container'
import { ListNewsletterForm } from '@/app/(content)/lists/[slug]/_components/list-newsletter-form'
import { WorkshopPricingWidgetContainer } from '@/app/(content)/workshops/_components/workshop-pricing-widget-container'
import { WaitlistForm } from '@/components/cohort-waitlist-form'
import { completeKnownConversionIntent } from '@/lib/cta/conversion-intent-actions'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import type { Product } from '@coursebuilder/core/schemas'

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }))
vi.mock('next-auth/react', () => ({
	useSession: () => ({ status: 'authenticated' }),
}))
vi.mock('@/lib/cta/conversion-intent-actions', () => ({
	completeKnownConversionIntent: vi.fn(),
}))
vi.mock('@/utils/analytics', () => ({ track: vi.fn() }))
// Keep the anonymous form and checkout integrations out of these one-click tests.
vi.mock('@/components/cta/conversion-intent-form', () => ({
	ConversionIntentForm: () => null,
}))
vi.mock('@/app/(content)/workshops/_components/pricing-widget', () => ({
	PricingWidget: () => null,
}))
vi.mock('@/app/(content)/workshops/_components/regional-pricing-note', () => ({
	RegionalPricingNote: () => null,
}))
vi.mock('@/components/commerce/checkout-survey-buy-button', () => ({
	CheckoutSurveyBuyButton: () => null,
}))

const newsletterCopy =
	"New here? Check your inbox to confirm. Already subscribed? You're all set."
const waitlistCopy =
	"New here? Check your inbox to confirm your spot. Already on the list? You're all set."

const product: Product = {
	id: 'product-test',
	name: 'Test product',
	status: 1,
	createdAt: null,
	quantityAvailable: -1,
	resources: [],
	fields: {
		slug: 'test-product',
		action: 'Buy now',
		state: 'published',
		visibility: 'public',
		openEnrollment: '2026-01-01T00:00:00Z',
		closeEnrollment: '2026-01-02T00:00:00Z',
	},
}
const commerceProps = {
	quantityAvailable: -1,
	pricingDataLoader: Promise.resolve({ quantityAvailable: -1 }),
	availableBonuses: [],
}

let host: HTMLDivElement
let root: Root

beforeEach(() => {
	vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
	vi.useFakeTimers({ now: new Date('2026-01-03T00:00:00Z') })
	vi.mocked(completeKnownConversionIntent).mockResolvedValue({
		success: true,
		confirmationRequired: true,
	})
	host = document.createElement('div')
	root = createRoot(host)
})

afterEach(async () => {
	await act(async () => root.unmount())
	vi.useRealTimers()
	vi.unstubAllGlobals()
})

it.each([
	{
		form: 'post newsletter',
		view: <PostNewsletterForm knownIdentity />,
		copy: newsletterCopy,
	},
	{
		form: 'list newsletter',
		view: <ListNewsletterForm knownIdentity />,
		copy: newsletterCopy,
	},
	{
		form: 'cohort waitlist',
		view: (
			<WaitlistForm
				actionLabel="Join the waitlist"
				productName={product.name}
				surface="homepage-cohort"
			/>
		),
		copy: waitlistCopy,
	},
	{
		form: 'cohort pricing waitlist',
		view: (
			<CohortPricingWidgetContainer
				{...commerceProps}
				cohort={{
					id: 'cohort-test',
					type: 'cohort',
					createdById: 'test-author',
					organizationId: null,
					createdByOrganizationMembershipId: null,
					createdAt: null,
					updatedAt: null,
					deletedAt: null,
					resources: [],
					fields: {
						title: 'Test Cohort',
						slug: 'test-cohort',
						state: 'published',
						visibility: 'public',
						timezone: 'America/Los_Angeles',
						startsAt: undefined,
						endsAt: undefined,
						officeHoursSessions: [],
					},
				}}
				products={[product]}
				totalQuantity={0}
				purchaseCount={0}
				isOnWaitlist={false}
				knownIdentity
				workshops={[]}
				lessonCount={0}
			/>
		),
		copy: waitlistCopy,
	},
	{
		form: 'workshop pricing waitlist',
		view: (
			<WorkshopPricingWidgetContainer
				{...commerceProps}
				product={product}
				hasPurchasedCurrentProduct={false}
				hasPurchaseRecord={false}
			/>
		),
		copy: waitlistCopy,
	},
])(
	'$form does not promise every reader a confirmation email',
	async ({ view, copy }) => {
		await act(async () => root.render(view))
		const button = host.querySelector('button')
		if (!button) throw new Error('Expected a one-click signup button')
		await act(async () => button.click())

		expect(host.textContent).toContain(copy)
	},
)
