import type Stripe from 'stripe'

/**
 * How many seats one team purchase bought. Add-seat purchases share the team's
 * bulk coupon, whose maxUses is the running total, and no table stores a
 * per-purchase quantity. So this reads the order itself.
 */
export type SeatQuantity = { seats: number } | { hold: string }

export type SeatQuantityStripe = {
	checkout: { sessions: Pick<Stripe['checkout']['sessions'], 'listLineItems'> }
	invoices: Pick<Stripe['invoices'], 'listLineItems'>
}

export type SeatQuantityReader = (purchase: {
	fields: unknown
	/** Stripe checkout session (cs_) or invoice (in_) id. */
	orderIdentifier: string | null
}) => Promise<SeatQuantity>

const seatsOf = (quantity: unknown): SeatQuantity =>
	Number.isSafeInteger(quantity) && Number(quantity) > 0
		? { seats: Number(quantity) }
		: { hold: 'seat_quantity_invalid' }

const isMissing = (error: unknown) =>
	typeof error === 'object' &&
	error !== null &&
	'code' in error &&
	error.code === 'resource_missing'

/**
 * Read-only. A missing or ambiguous order is a hold. Any other Stripe failure
 * throws, so the caller's retry reads it again. Never call inside a database
 * transaction.
 */
export async function readSeatQuantity(
	stripe: () => SeatQuantityStripe,
	{ fields, orderIdentifier }: Parameters<SeatQuantityReader>[0],
): Promise<SeatQuantity> {
	// Early-access grants are the one purchase that records its own quantity.
	const own = (fields ?? {}) as { earlyAccess?: unknown; quantity?: unknown }
	if (own.earlyAccess === true) return seatsOf(own.quantity)

	try {
		if (orderIdentifier?.startsWith('cs_')) {
			const lines = await stripe().checkout.sessions.listLineItems(
				orderIdentifier,
				{ limit: 100 },
			)
			if (lines.has_more || lines.data.length !== 1)
				return { hold: 'checkout_lines_ambiguous' }
			return seatsOf(lines.data[0]!.quantity)
		}
		if (orderIdentifier?.startsWith('in_')) {
			const lines = await stripe().invoices.listLineItems(orderIdentifier, {
				limit: 100,
			})
			// Fulfilment takes the seats from the positive product line. Credits
			// and other negative lines carry none.
			const products = lines.data.filter(
				(line) => line.price?.product && line.amount > 0,
			)
			if (lines.has_more || products.length !== 1)
				return { hold: 'invoice_lines_ambiguous' }
			return seatsOf(products[0]!.quantity)
		}
	} catch (error) {
		if (!isMissing(error)) throw error
		return { hold: 'order_not_found' }
	}
	return { hold: 'order_reference_missing' }
}

let client: Stripe | undefined

export const liveSeatQuantityReader: SeatQuantityReader = async (purchase) => {
	const [{ default: StripeClient }, { env }] = await Promise.all([
		import('stripe'),
		import('@/env.mjs'),
	])
	return readSeatQuantity(
		() =>
			(client ??= new StripeClient(env.STRIPE_SECRET_TOKEN, {
				apiVersion: '2024-06-20' as Stripe.LatestApiVersion,
			})),
		purchase,
	)
}
