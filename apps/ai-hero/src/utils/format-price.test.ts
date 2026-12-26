import { describe, expect, it } from 'vitest'

import { formatPrice } from './format-price'

describe('formatPrice', () => {
	it.each([
		[299, '$299'],
		[1295, '$1,295'],
		[149.5, '$149.50'],
		[104.65, '$104.65'],
		[0.05, '$0.05'],
		[299.00000000000006, '$299'],
		[194.34999999999997, '$194.35'],
	])('%s reads %s', (amount, text) => {
		expect(formatPrice(amount)).toBe(text)
	})
})
