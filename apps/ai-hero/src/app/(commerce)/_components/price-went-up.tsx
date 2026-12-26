import Link from 'next/link'
import LayoutClient from '@/components/layout-client'

import { formatUsd } from '@coursebuilder/commerce/format-usd'
import { Button } from '@coursebuilder/ui/primitives/button'

const usd = (cents: number) => {
	const price = formatUsd(cents / 100)
	return price.cents === '00'
		? price.dollars
		: `${price.dollars}.${price.cents}`
}

/** Shown after sign-in when the order costs more than the price the buyer clicked. */
export function PriceWentUp({
	quotedCents,
	totalCents,
	backHref,
}: {
	quotedCents: number
	totalCents: number
	backHref: string
}) {
	return (
		<LayoutClient withContainer>
			<div className="flex min-h-[60vh] flex-col items-center justify-center px-5 text-center">
				<h1 className="text-4xl font-bold">Your price is different</h1>
				<p className="text-muted-foreground mt-4 max-w-xl text-lg">
					You chose {usd(quotedCents)}. The price for your account is{' '}
					{usd(totalCents)}. We haven’t charged you anything.
				</p>
				<Button asChild size="lg" className="mt-8">
					<Link href={backHref}>Back to the course</Link>
				</Button>
			</div>
		</LayoutClient>
	)
}
