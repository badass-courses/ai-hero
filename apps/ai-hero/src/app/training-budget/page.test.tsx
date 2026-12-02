// @vitest-environment happy-dom
import * as React from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/components/layout-client', () => ({
	default: ({ children }: React.PropsWithChildren) => <>{children}</>,
}))
vi.mock('@/components/team-inquiry/team-inquiry-actions', () => ({
	sendTeamInquiry: vi.fn(async () => ({ success: true })),
}))
vi.mock('@/db', () => ({
	courseBuilderAdapter: { getProduct: vi.fn() },
}))

import { sendTeamInquiry } from '@/components/team-inquiry/team-inquiry-actions'
import { getTeamInquirySchema } from '@/components/team-inquiry/team-inquiry-schema'
import { courseBuilderAdapter } from '@/db'

import { productSchema } from '@coursebuilder/core/schemas'

import { getBossOfferCopy } from './offer'
import TrainingBudgetPage, { metadata } from './page'

const getProduct = vi.mocked(courseBuilderAdapter.getProduct)

afterEach(() => {
	vi.clearAllMocks()
	vi.useRealTimers()
	vi.unstubAllGlobals()
})

describe('/training-budget', () => {
	it('renders the letter and invoice form without a session and uses the catalog price', async () => {
		getProduct.mockResolvedValueOnce(
			productSchema.parse({
				id: 'product-ma254',
				name: 'AI Coding Crash Course',
				fields: { slug: 'ai-coding-crash-course' },
				createdAt: null,
				price: { id: 'test-price', unitAmount: 319, createdAt: null },
			}),
		)
		const html = renderToStaticMarkup(await TrainingBudgetPage())

		expect(getProduct).toHaveBeenCalledWith('product-ma254', false)
		expect(metadata.robots).toEqual({ index: false, follow: false })
		for (const content of [
			'Ask for training budget',
			'Copy letter',
			'$319 USD',
			'For managers',
			'Net 30',
			'W-9',
			'Request a team invoice',
			'<form',
		]) {
			expect(html).toContain(content)
		}
		expect(html).not.toContain('—')
	})

	it('keeps the letter usable when there is no catalog price', async () => {
		getProduct.mockResolvedValueOnce(null)
		const html = renderToStaticMarkup(await TrainingBudgetPage())
		expect(html).toContain('The course page has the current price')
		expect(html).not.toContain('One seat costs')
	})

	it('copies the visible letter and submits through the existing team inquiry action', async () => {
		vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
		vi.useFakeTimers({ toFake: ['Date'] })
		vi.setSystemTime(new Date('2026-12-02T18:00:00Z'))
		getProduct.mockResolvedValueOnce(null)
		const writeText = vi
			.spyOn(navigator.clipboard, 'writeText')
			.mockResolvedValue()
		const container = document.createElement('div')
		document.body.append(container)
		const root = createRoot(container)
		try {
			const page = await TrainingBudgetPage()
			await act(async () => root.render(page))
			const copyButton = container.querySelector<HTMLButtonElement>(
				'button[type=button]',
			)!
			await act(async () => copyButton.click())
			const letter = [
				...container.querySelectorAll(
					'[aria-labelledby=letter-heading] p:not([role=status])',
				),
			]
				.map((paragraph) => paragraph.textContent)
				.join('\n\n')
			expect(writeText).toHaveBeenCalledWith(letter)
			expect(container.querySelector('[role=status]')?.textContent).toBe(
				'Letter copied.',
			)

			const fields = {
				name: 'Test Buyer',
				email: 'buyer@example.test',
				companyName: 'Example Company',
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
			vi.setSystemTime(new Date('2026-12-02T18:00:04Z'))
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
				teamSize: '1-10',
				website: '',
				timestamp: '2026-12-02T18:00:00.000Z',
				context: { url: '/training-budget', source: 'ai-coding-crash-course' },
			})
			const [payload] = vi.mocked(sendTeamInquiry).mock.calls[0]!
			expect(
				getTeamInquirySchema(payload.context?.source).safeParse(payload)
					.success,
			).toBe(true)
		} finally {
			await act(async () => root.unmount())
			container.remove()
			writeText.mockRestore()
		}
	})

	it('quotes the draft promotion only inside its configured window', () => {
		const promotion = {
			priceUsd: 123,
			startsAt: '2026-12-08T00:00:00-08:00',
			endsAt: '2026-12-09T23:59:00-08:00',
		}
		const at = (time: string) =>
			getBossOfferCopy(299, promotion, new Date(time))
		expect(at('2026-12-07T23:59:59-08:00')).toEqual({
			price: '$299 USD',
			deadline: null,
		})
		expect(at(promotion.startsAt)).toEqual({
			price: '$123 USD',
			deadline: 'December 9, 2026 at 11:59 PM PT',
		})
		expect(at(promotion.endsAt)).toEqual({ price: '$299 USD', deadline: null })
	})
})
