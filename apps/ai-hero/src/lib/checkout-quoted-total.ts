import { AsyncLocalStorage } from 'node:async_hooks'
import { log } from '@/server/logger'

/** The order now costs more than the price the buyer clicked. */
export const PRICE_WENT_UP = 'price-went-up'

const scope = new AsyncLocalStorage<{
	quotedCents: number
	onHigher: (totalCents: number) => void
}>()

/** The total the buyer's page showed, as the buy form sends it. */
export const readShownTotal = (value: unknown) =>
	typeof value === 'string' && /^\d{1,9}$/.test(value)
		? Number(value)
		: undefined

/**
 * Runs a checkout for somebody who clicked a price of `quotedCents`. `onHigher`
 * hears the total when it is more. Without a quote the checkout runs as it is.
 */
export function withQuotedTotal<T>(
	quotedCents: number | undefined,
	onHigher: (totalCents: number) => void,
	run: () => T,
): T {
	return quotedCents === undefined
		? run()
		: scope.run({ quotedCents, onHigher }, run)
}

/**
 * Called with the final order, before Stripe creates a checkout for it. An order
 * holding one use of a limited coupon goes on: that use belongs to this checkout,
 * so stopping here would keep it from the buyer's next try.
 */
export function stopIfPriceWentUp(
	metadata: Record<string, string | number | null> | null | undefined,
) {
	const quote = scope.getStore()
	const totalCents = Number(metadata?.expectedTotalCents)
	if (
		!quote ||
		!(totalCents > quote.quotedCents) ||
		metadata?.checkoutCouponReservationId
	)
		return
	quote.onHigher(totalCents)
	void log.info('checkout.price_went_up', {
		shownCents: quote.quotedCents,
		totalCents,
	})
	throw new Error(PRICE_WENT_UP)
}
