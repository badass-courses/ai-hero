// @vitest-environment happy-dom
import * as React from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
	getPage: vi.fn(),
	getCachedDefaultCoupon: vi.fn(),
	getCachedWorkshopProduct: vi.fn(),
}))

vi.mock('@/components/layout-client', () => ({
	default: ({ children }: React.PropsWithChildren) => <>{children}</>,
}))
vi.mock('@/components/team-inquiry/team-inquiry-actions', () => ({
	sendTeamInquiry: vi.fn(async () => ({ success: true })),
}))
vi.mock('@/lib/pages-query', () => ({ getPage: mocks.getPage }))
vi.mock('@/lib/default-coupon', () => ({
	getCachedDefaultCoupon: mocks.getCachedDefaultCoupon,
}))
vi.mock('@/lib/cohorts-query', () => ({ getCachedCohort: async () => null }))
vi.mock('@/lib/workshops-query', () => ({
	getCachedWorkshopProduct: mocks.getCachedWorkshopProduct,
}))
vi.mock('@/components/mdx/mdx-components', () => ({
	DiscountCountdown: ({ date }: { date: Date }) => (
		<time dateTime={date.toISOString()}>Countdown</time>
	),
}))
vi.mock('@/utils/compile-mdx', () => ({
	compileMDX: async (
		body: string,
		{
			HasDiscount,
			DiscountAmount,
			DiscountCountdown,
			DiscountDeadline,
		}: {
			HasDiscount: React.ComponentType<React.PropsWithChildren>
			DiscountAmount: React.ComponentType
			DiscountCountdown: React.ComponentType
			DiscountDeadline: React.ComponentType
		},
	) => ({
		content: (
			<>
				<p>{body}</p>
				<HasDiscount>
					<span>
						Save <DiscountAmount />
					</span>
				</HasDiscount>
				<DiscountCountdown />
				<DiscountDeadline />
			</>
		),
	}),
}))

import { sendTeamInquiry } from '@/components/team-inquiry/team-inquiry-actions'
import {
	CRASH_COURSE_TEAM_INVOICE_SOURCE,
	getTeamInquirySchema,
} from '@/components/team-inquiry/team-inquiry-schema'

import BossPage from './page'

const slug = 'ai-coding-crash-course'
const expiry = '2026-12-22T08:00:00Z'
const coupon = { amountDiscount: 15000, expires: new Date(expiry) }
const renderPage = (resourceSlug = slug) =>
	BossPage({ params: Promise.resolve({ resourceSlug }) })

beforeEach(() => {
	mocks.getPage.mockImplementation(async (pageSlug: string) => ({
		fields: { title: 'Ask your boss', body: `CMS letter: ${pageSlug}` },
	}))
	mocks.getCachedWorkshopProduct.mockResolvedValue({ id: 'product-ma254' })
	mocks.getCachedDefaultCoupon.mockResolvedValue({ defaultCoupon: coupon })
	vi.useFakeTimers({ toFake: ['Date'] })
	vi.setSystemTime(new Date('2026-12-07T08:00:00Z'))
})

afterEach(() => {
	vi.clearAllMocks()
	vi.useRealTimers()
	vi.unstubAllGlobals()
})

describe('Crash Course CMS boss letter', () => {
	it('keeps the CMS letter and coupon countdown, with the manager section outside the copied article', async () => {
		const html = renderToStaticMarkup(await renderPage())
		expect(mocks.getPage).toHaveBeenCalledWith(`boss-${slug}`)
		expect(mocks.getCachedDefaultCoupon).toHaveBeenCalledWith(['product-ma254'])
		expect(html).toContain(`CMS letter: boss-${slug}`)
		expect(html).toContain('Save $150')
		expect(html).toContain('2026-12-22T08:00:00.000Z')
		expect(html).toContain('December 21, 2026 (PT)')
		expect(html).toContain('start checkout by 11:59pm PT on December 21')
		expect(html).toContain('team orders of two or more seats')
		expect(html).toContain('href="/workshops/ai-coding-crash-course"')
		expect(html).toContain('Stripe receipt serves as the invoice')
		expect(html).toMatch(
			/<input[^>]*id="invoiceSeatCount"[^>]*min="2"[^>]*required=""/,
		)
		expect(html).toContain('Request team invoice')
		expect(html.match(/\$149 USD/g)).toHaveLength(2)
		expect(html).toContain(
			'Send your team invoice request by 11:59pm PT on December 21 to get the $149 price.',
		)
		expect(html.indexOf('</article>')).toBeLessThan(
			html.indexOf('For managers'),
		)
		expect(html).toContain('Net 30')
		expect(html).not.toContain('W-9')
		expect(html).not.toContain('—')
	})

	it('does not add the manager section to other CMS letters', async () => {
		const html = renderToStaticMarkup(await renderPage('other-workshop'))
		expect(html).toContain('CMS letter: boss-other-workshop')
		expect(html).not.toContain('Request a team invoice')
	})

	it.each(['2026-12-07T07:59:59Z', expiry])(
		'uses the normal terms outside the window (%s)',
		async (time) => {
			vi.setSystemTime(new Date(time))
			const html = renderToStaticMarkup(await renderPage())
			expect(html).toContain('$299 USD')
			expect(html).toContain('Volume pricing starts at five seats')
			expect(html).not.toContain('$149 USD')
			expect(html).not.toContain('Send your team invoice request by')
		},
	)

	it('does not advertise the sale if the matching checkout coupon is missing', async () => {
		mocks.getCachedDefaultCoupon.mockResolvedValueOnce(null)
		const html = renderToStaticMarkup(await renderPage())
		expect(html).not.toContain('$149 USD')
		expect(html).not.toContain('start checkout by')
	})

	it('posts the existing support inquiry payload with team-sale attribution', async () => {
		vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
		const container = document.createElement('div')
		document.body.append(container)
		const root = createRoot(container)
		try {
			const page = await renderPage()
			await act(async () => root.render(page))
			const fields = {
				name: 'Test Buyer',
				email: 'buyer@example.test',
				companyName: 'Example Company',
				invoiceSeatCount: '8',
				message: 'Please invoice us for 8 Crash Course seats.',
			}
			await act(async () => {
				for (const [id, value] of Object.entries(fields)) {
					const field = container.querySelector<
						HTMLInputElement | HTMLTextAreaElement
					>(`#${id}`)!
					Object.getOwnPropertyDescriptor(
						Object.getPrototypeOf(field),
						'value',
					)?.set?.call(field, value)
					field.dispatchEvent(new Event('input', { bubbles: true }))
					field.dispatchEvent(new Event('change', { bubbles: true }))
				}
			})
			vi.setSystemTime(new Date('2026-12-07T08:00:04Z'))
			await act(async () => {
				container
					.querySelector('form')!
					.dispatchEvent(
						new Event('submit', { bubbles: true, cancelable: true }),
					)
			})
			expect(sendTeamInquiry).toHaveBeenCalledTimes(1)
			expect(sendTeamInquiry).toHaveBeenCalledWith({
				...fields,
				invoiceSeatCount: 8,
				teamSize: '1-10',
				website: '',
				timestamp: '2026-12-07T08:00:00.000Z',
				context: {
					url: `/boss/${slug}`,
					source: CRASH_COURSE_TEAM_INVOICE_SOURCE,
				},
			})
			const [payload] = vi.mocked(sendTeamInquiry).mock.calls[0]!
			expect(
				getTeamInquirySchema(payload.context?.source).safeParse(payload)
					.success,
			).toBe(true)
		} finally {
			await act(async () => root.unmount())
			container.remove()
		}
	})
})
