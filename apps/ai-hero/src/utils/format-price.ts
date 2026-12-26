import { formatUsd } from '@coursebuilder/commerce/format-usd'

/** A price in dollars as the buyer reads it: "$299", and "$104.65" when it has cents. */
export function formatPrice(amount: number): string {
	const { dollars, cents } = formatUsd(amount)
	return cents === '00' ? `${dollars}` : `${dollars}.${cents}`
}
