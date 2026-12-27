import type { ParsedUrlQuery } from 'querystring'
import { notFound } from 'next/navigation'
import { PriceWentUp } from '@/app/(commerce)/_components/price-went-up'
import { env } from '@/env.mjs'
import { resolveCheckoutCancelUrl } from '@/lib/checkout-cancel-url'
import { readShownTotal } from '@/lib/checkout-quoted-total'
import { getServerAuthSession } from '@/server/auth'

/** Where checkout sends a buyer whose order costs more than their page showed. */
export default async function PriceWentUpPage({
	searchParams,
}: {
	searchParams: Promise<ParsedUrlQuery>
}) {
	const { shownTotalCents, totalCents, cancelUrl } = await searchParams
	const quoted = readShownTotal(shownTotalCents)
	const total = readShownTotal(totalCents)
	if (quoted === undefined || total === undefined || total <= quoted) notFound()
	const { session } = await getServerAuthSession()

	return (
		<PriceWentUp
			quotedCents={quoted}
			totalCents={total}
			signedIn={Boolean(session?.user)}
			backHref={resolveCheckoutCancelUrl(
				env.NEXT_PUBLIC_URL,
				typeof cancelUrl === 'string' ? cancelUrl : '',
			)}
		/>
	)
}
