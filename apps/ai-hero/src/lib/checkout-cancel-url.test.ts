import { describe, expect, it } from 'vitest'

import { resolveCheckoutCancelUrl } from './checkout-cancel-url'

const origin = 'https://checkout.example.test'

describe('resolveCheckoutCancelUrl', () => {
	it.each([
		'https://another.example.test/back',
		'//another.example.test/back',
		'//checkout.example.test/back',
		'javascript:void(0)',
		'https://checkout.example.test.another.example.test/back',
		'http://checkout.example.test/back',
		'https://[invalid',
		'',
	])('uses the site root for disallowed or empty input (%s)', (value) => {
		expect(resolveCheckoutCancelUrl(origin, value)).toBe(`${origin}/`)
	})

	it.each(['/back?view=all#top', `${origin}/back?view=all#top`])(
		'keeps a same-origin destination (%s)',
		(value) => {
			expect(resolveCheckoutCancelUrl(origin, value)).toBe(
				`${origin}/back?view=all#top`,
			)
		},
	)
})
