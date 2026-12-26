import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'

const usePricing = vi.hoisted(() => vi.fn())
vi.mock('@coursebuilder/commerce-next/pricing/pricing-context', () => ({
	usePricing,
}))

import { UnusedCreditNote } from './unused-credit-note'

const draw = (unusedCredit: unknown, status = 'success') => {
	usePricing.mockReturnValue({ formattedPrice: { unusedCredit }, status })
	return renderToStaticMarkup(<UnusedCreditNote />)
}

it.each([
	[
		{ amount: 100, discountType: 'fixed', reason: 'does-not-fit' },
		'Your $100 credit doesn’t fit this price. It stays on your account.',
	],
	[
		{ amount: 1249.5, discountType: 'fixed', reason: 'lower-without' },
		'This price is lower than with your $1,249.50 credit. The credit stays on your account.',
	],
	[
		{ amount: 0.07, discountType: 'percentage', reason: 'same-without' },
		'Your 7% credit wouldn’t lower this price. It stays on your account.',
	],
])('says a credit stays on the account (%o)', (credit, words) => {
	expect(draw(credit)).toContain(words)
	// While a new price loads, the old one stays on the page, and so does this.
	expect(draw(credit, 'pending')).toContain(words)
})

it.each([
	[
		{ amount: 200, discountType: 'fixed', reason: 'does-not-fit' },
		'Your $200 credit doesn’t fit this price, so we didn’t use it.',
	],
	[
		{ amount: 100, discountType: 'fixed', reason: 'lower-without' },
		'This price is lower than with your $100 credit, so we didn’t use the credit.',
	],
	[
		{ amount: 99, discountType: 'fixed', reason: 'same-without' },
		'Your $99 credit wouldn’t lower this price, so we didn’t use it.',
	],
])(
	'promises nothing later for a credit only this product takes (%o)',
	(credit, words) => {
		const said = draw({ ...credit, onlyThisProduct: true })
		expect(said).toContain(words)
		expect(said).not.toContain('stays')
	},
)

it('says nothing without an unused credit, or without a price', () => {
	expect(draw(undefined)).toBe('')
	expect(
		draw(
			{ amount: 100, discountType: 'fixed', reason: 'does-not-fit' },
			'error',
		),
	).toBe('')
	usePricing.mockReturnValue({ status: 'pending' })
	expect(renderToStaticMarkup(<UnusedCreditNote />)).toBe('')
})
