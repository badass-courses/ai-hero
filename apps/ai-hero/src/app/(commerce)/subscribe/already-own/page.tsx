import Link from 'next/link'
import LayoutClient from '@/components/layout-client'
import { env } from '@/env.mjs'
import { getProduct } from '@/lib/product-data.server'

import { Button } from '@coursebuilder/ui/primitives/button'
import { getResourcePath } from '@coursebuilder/utils/resource-paths'

/** Where checkout sends somebody who already has what they tried to buy. */
export default async function AlreadyOwnPage({
	searchParams,
}: {
	searchParams: Promise<{ [key: string]: string | string[] | undefined }>
}) {
	const { product: productId } = await searchParams
	const product =
		typeof productId === 'string' ? await getProduct(productId) : null
	const resource = product?.resources?.[0]?.resource
	const slug = resource?.fields?.slug
	const href =
		resource?.type && slug ? getResourcePath(resource.type, slug, 'view') : null
	// The team page sells one seat or more, to owners too. It is a 404 until
	// somebody writes it, and only self-paced workshops sell seats there.
	const teamHref =
		product?.type === 'self-paced' &&
		resource?.type === 'workshop' &&
		resource.fields?.forTeamsBody &&
		href
			? `${href}/for-teams`
			: null

	return (
		<LayoutClient withContainer>
			<div className="flex min-h-[60vh] flex-col items-center justify-center px-5 text-center">
				<h1 className="text-4xl font-bold">You already have this</h1>
				<p className="text-muted-foreground mt-4 max-w-xl text-lg">
					We didn’t start a checkout. Nothing was charged.{' '}
					{teamHref ? (
						'Buying for someone else? Buy it as a team seat.'
					) : (
						<>
							If you wanted something else, write to{' '}
							<a
								className="underline"
								href={`mailto:${env.NEXT_PUBLIC_SUPPORT_EMAIL}`}
							>
								{env.NEXT_PUBLIC_SUPPORT_EMAIL}
							</a>
							.
						</>
					)}
				</p>
				<div className="mt-8 flex flex-wrap items-center justify-center gap-3">
					<Button asChild size="lg">
						<Link href={href ?? '/invoices'}>
							{href ? `Go to ${product?.name}` : 'See your purchases'}
						</Link>
					</Button>
					{teamHref && (
						<Button asChild variant="outline" size="lg">
							<Link href={teamHref}>Buy a team seat</Link>
						</Button>
					)}
				</div>
			</div>
		</LayoutClient>
	)
}
