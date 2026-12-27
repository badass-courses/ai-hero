import { readShownTotal, withQuotedTotal } from '@/lib/checkout-quoted-total'
import type { NextRequest } from 'next/server'

/**
 * Runs a checkout. A buyer whose order costs more than their page showed is told
 * so instead of being sent to Stripe. Older pages don't say what they showed.
 */
export async function withClickedTotal(
	request: NextRequest,
	run: () => Promise<Response>,
): Promise<Response> {
	const { searchParams } = request.nextUrl
	const quotedCents = readShownTotal(searchParams.get('shownTotalCents'))
	let higherCents: number | undefined
	const response = await withQuotedTotal(
		quotedCents,
		(totalCents) => {
			higherCents = totalCents
		},
		run,
	)
	if (quotedCents === undefined || higherCents === undefined) return response
	const told = new URLSearchParams({
		shownTotalCents: String(quotedCents),
		totalCents: String(higherCents),
		cancelUrl: searchParams.get('cancelUrl') ?? '',
	})
	return Response.redirect(
		new URL(`/subscribe/price-went-up?${told}`, request.url),
		303,
	)
}
