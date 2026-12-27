import Link from 'next/link'
import LayoutClient from '@/components/layout-client'
import { formatPrice } from '@/utils/format-price'

import { Button } from '@coursebuilder/ui/primitives/button'

/** Shown when the order costs more than the price the buyer clicked. */
export function PriceWentUp({
	quotedCents,
	totalCents,
	backHref,
	signedIn = true,
}: {
	quotedCents: number
	totalCents: number
	backHref: string
	signedIn?: boolean
}) {
	return (
		<LayoutClient withContainer>
			<div className="flex min-h-[60vh] flex-col items-center justify-center px-5 text-center">
				<h1 className="text-4xl font-bold">Your price is different</h1>
				<p className="text-muted-foreground mt-4 max-w-xl text-lg">
					You chose {formatPrice(quotedCents / 100)}. The price{' '}
					{signedIn ? 'for your account is' : 'is now'}{' '}
					{formatPrice(totalCents / 100)}. We haven’t charged you anything.
				</p>
				<Button asChild size="lg" className="mt-8">
					<Link href={backHref}>Back to the course</Link>
				</Button>
			</div>
		</LayoutClient>
	)
}
