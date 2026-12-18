import * as React from 'react'
import type { Metadata, ResolvingMetadata } from 'next'
import { metaDescription } from '@/lib/meta-description'
import { notFound, redirect } from 'next/navigation'
import {
	isSoftwareFactoriesCohort,
	SOFTWARE_FACTORIES_TEAM_FALLBACK_HREF,
} from '../_components/cohort-team-href'
import { CldImage } from '@/components/cld-image'
import { ForTeamsPage } from '@/components/for-teams/for-teams-page'
import { teamInvoiceBand } from '@/components/for-teams/team-invoice-band'
import { getPurchaseCount } from '@/lib/purchase-count'
import { env } from '@/env.mjs'
import { getCachedCohort } from '@/lib/cohorts-query'
import { toClientPricingProps } from '@/lib/cohort-client-shape'
import { teamSaleState } from '@/lib/team-invoice/sale-state'
import { compileMDX } from '@/utils/compile-mdx'
import { formatInTimeZone } from 'date-fns-tz'

import { productSchema } from '@coursebuilder/core/schemas'
import { Skeleton } from '@coursebuilder/ui'

import {
	WorkshopPricingClient,
	WorkshopPricingFallback,
} from '../../../workshops/_components/workshop-pricing'
import { PublicProductPricing } from '../../../workshops/_components/workshop-public-pricing-server'

type Props = {
	params: Promise<{ slug: string }>
}

// Shorter than the workshop page's hour: whether seats are open depends on
// the enrollment window, and a page that opens late sells nothing.
export const revalidate = 600
export const dynamicParams = true
export const dynamic = 'force-static'

export async function generateStaticParams() {
	return []
}

export async function generateMetadata(
	props: Props,
	parent: ResolvingMetadata,
): Promise<Metadata> {
	const params = await props.params
	const cohort = await getCachedCohort(params.slug)

	if (!cohort?.fields.forTeamsBody) {
		return parent as Metadata
	}

	const title = `${cohort.fields.title} for your team`
	const description = metaDescription(
		cohort.fields.description ??
			'Team seats, invoicing and a shared way to build with AI.',
	)

	return {
		title,
		description,
		alternates: {
			canonical: `/cohorts/${cohort.fields.slug}/for-teams`,
		},
		openGraph: {
			title,
			description,
			images: [
				{
					url:
						cohort.fields.image ||
						`${env.NEXT_PUBLIC_URL}/api/og/default?title=${encodeURIComponent(title)}`,
				},
			],
		},
	}
}

/**
 * The team story for one cohort: `/cohorts/[slug]/for-teams`. Same contract
 * as the workshop team page: the cohort's `forTeamsBody` is the story, an
 * empty body is a 404, and the shared `ForTeamsPage` owns the order.
 *
 * Seats sell here only while the cohort is on sale (published, inside its
 * enrollment window, with room). Before that the page has no checkout: the
 * invoice band takes a request and the inquiry form stays. After close,
 * orgs can still get an invoice (or request one); checkout stays hidden.
 */
export default async function CohortForTeamsPage(props: Props) {
	const params = await props.params
	const cohort = await getCachedCohort(params.slug)

	if (!cohort?.fields.forTeamsBody) {
		if (isSoftwareFactoriesCohort({ id: cohort?.id, slug: params.slug })) {
			redirect(SOFTWARE_FACTORIES_TEAM_FALLBACK_HREF)
		}
		notFound()
	}

	const parsedProduct = productSchema.safeParse(
		cohort.resourceProducts?.[0]?.product,
	)
	const product =
		parsedProduct.success && parsedProduct.data.status === 1
			? parsedProduct.data
			: null
	const purchaseCount = product
		? await getPurchaseCount(product.id)
		: 0
	const now = new Date()
	// Org invoices remain available after close, but this shared checkout
	// widget must not reopen individual enrollment.
	const onSale = product
		? teamSaleState(product, { now, purchaseCount }).onSale &&
			(!product.fields.closeEnrollment ||
				new Date(product.fields.closeEnrollment) > now)
		: false

	const timezone = cohort.fields.timezone || 'America/Los_Angeles'
	const openEnrollment = product?.fields?.openEnrollment
	const opensLabel = openEnrollment
		? formatInTimeZone(new Date(openEnrollment), timezone, 'MMMM d, yyyy')
		: null

	const cohortHref = `/cohorts/${cohort.fields.slug}`
	const location = `${cohortHref}/for-teams`

	const { content: story } = await compileMDX(cohort.fields.forTeamsBody)

	return (
		<ForTeamsPage
			backHref={cohortHref}
			title={cohort.fields.title}
			description={cohort.fields.description}
			heroNote="One licence per person, each assigned from your account."
			cover={
				cohort.fields.image ? (
					<CldImage
						fill
						src={cohort.fields.image}
						alt={cohort.fields.title}
						sizes="(max-width: 768px) 100vw, 50vw"
						className="object-contain"
					/>
				) : null
			}
			story={story}
			seats={
				product && onSale ? (
					<React.Suspense
						fallback={
							<div className="flex w-full flex-col gap-2 p-5">
								<Skeleton className="bg-accent h-10 w-full" />
								<Skeleton className="bg-accent h-10 w-full" />
								<Skeleton className="bg-accent h-10 w-full" />
							</div>
						}
					>
						<PublicProductPricing productId={product.id}>
							{(pricingProps) => {
								const clientPricingProps = toClientPricingProps(pricingProps)
								return (
									<React.Suspense
										fallback={
											<WorkshopPricingFallback
												className="bg-card pb-8"
												teamMode
												{...clientPricingProps}
											/>
										}
									>
										<WorkshopPricingClient
											className="bg-card pb-8"
											teamMode
											{...clientPricingProps}
										/>
									</React.Suspense>
								)
							}}
						</PublicProductPricing>
					</React.Suspense>
				) : null
			}
			invoice={
				product
					? teamInvoiceBand(product, { now, purchaseCount, opensLabel })
					: null
			}
			location={location}
			source={cohort.fields.slug}
		/>
	)
}
