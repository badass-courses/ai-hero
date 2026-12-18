import * as React from 'react'
import type { Metadata, ResolvingMetadata } from 'next'
import { metaDescription } from '@/lib/meta-description'
import Image from 'next/image'
import { notFound } from 'next/navigation'
import {
	FOR_TEAMS_INNER,
	ForTeamsPage,
} from '@/components/for-teams/for-teams-page'
import { C5SaleSwitch } from '@/components/c5-sale-switch'
import { CohortTeamCta } from '@/components/for-teams/cohort-team-cta'
import { teamInvoiceBand } from '@/components/for-teams/team-invoice-band'
import type { InquiryProduct } from '@/components/team-inquiry/team-inquiry-schema'
import { TYPE } from '@/components/landing/type'
import { env } from '@/env.mjs'
import {
	TEAM_INVOICE_MIN_SEATS,
	TEAM_INVOICE_MAX_SEATS,
} from '@/lib/team-invoice/schema'
import { readCrashCourseOffer } from '@/lib/crash-course-pricing'
import { C5_COHORT_SLUG } from '@/lib/c5-pricing/products'
import { AI_CODING_COHORT_SLUG } from '@/lib/campaign-landings'
import {
	AI_CODING_CRASH_COURSE_PRODUCT_ID,
	AI_CODING_CRASH_COURSE_SLUG,
} from '@/lib/crash-course-purchaser-tag'
import {
	getCachedMinimalWorkshop,
	getCachedWorkshopProduct,
} from '@/lib/workshops-query'
import { compileMDX } from '@/utils/compile-mdx'

import { Skeleton } from '@coursebuilder/ui'
import { cn } from '@coursebuilder/ui/utils/cn'

import {
	WorkshopPricingClient,
	WorkshopPricingFallback,
} from '../../_components/workshop-pricing'
import { PublicWorkshopPricing } from '../../_components/workshop-public-pricing-server'

const workshopProducts = new Map<string, InquiryProduct>([
	[AI_CODING_CRASH_COURSE_SLUG, 'ai_coding_crash_course'],
	[C5_COHORT_SLUG, 'software_factories'],
	[AI_CODING_COHORT_SLUG, 'ai_coding_completed_cohort'],
	['software-factories', 'software_factories'],
	['software-factories-for-real-engineers', 'software_factories'],
	['ai-coding-for-real-engineers', 'ai_coding_completed_cohort'],
])

type Props = {
	params: Promise<{ module: string }>
	searchParams?: Promise<{ quoteSeats?: string | string[] }>
}

// Evaluate the C5 sale gate per request; cached HTML must not outlive enrollment.
export const revalidate = 0
export const dynamicParams = true
export const dynamic = 'force-dynamic'

export async function generateStaticParams() {
	return []
}

export async function generateMetadata(
	props: Props,
	parent: ResolvingMetadata,
): Promise<Metadata> {
	const params = await props.params
	const workshop = await getCachedMinimalWorkshop(params.module)

	if (!workshop?.fields.forTeamsBody) {
		return parent as Metadata
	}

	const title = `${workshop.fields.title} for your team`
	const description = metaDescription(
		workshop.fields.description ??
			'Team seats, invoicing and a shared way to build with AI.',
	)

	return {
		title,
		description,
		alternates: {
			canonical: `/workshops/${params.module}/for-teams`,
		},
		openGraph: {
			title,
			description,
			images: [
				{
					url:
						workshop.fields.coverImage?.url ||
						`${env.NEXT_PUBLIC_URL}/api/og/default?title=${encodeURIComponent(title)}`,
				},
			],
		},
	}
}

/**
 * The team story for one workshop: `/workshops/[module]/for-teams`. The
 * shared `ForTeamsPage` owns the order; this adapter supplies the workshop's
 * cover, story, team pricing card and invoice band.
 *
 * No body, no page: a 404 rather than an empty shell, the same contract the
 * skills team page keeps, because nothing alerts on a chrome-only 200.
 */
export default async function WorkshopForTeamsPage(props: Props) {
	const params = await props.params
	const workshop = await getCachedMinimalWorkshop(params.module)

	if (!workshop?.fields.forTeamsBody) notFound()

	const product = await getCachedWorkshopProduct(params.module)
	const sellsSeats = product?.type === 'self-paced'
	const invoice = sellsSeats ? teamInvoiceBand(product) : null
	const quoteHref =
		invoice?.mode === 'invoice' &&
		invoice.productId === AI_CODING_CRASH_COURSE_PRODUCT_ID
			? '/team-quote'
			: undefined
	// The same fresh coupon read the boss letter trusts. Any doubt about the
	// price hides both sale terms and volume discount claims.
	const offer =
		sellsSeats &&
		product?.id === AI_CODING_CRASH_COURSE_PRODUCT_ID &&
		product.fields.state === 'published' &&
		product.fields.visibility === 'public'
			? await readCrashCourseOffer('for_teams.crash_course.pricing_read_failed')
			: null
	const crashCourseSale = offer?.sale
	const sale = crashCourseSale
		? {
				perSeat: crashCourseSale.price,
				fiveSeats: crashCourseSale.fiveSeats,
				lastDay: crashCourseSale.lastDay,
				requestBy: crashCourseSale.checkoutBy,
			}
		: null
	// Only the count travels with a public quote. Contact and billing
	// details stay out of URLs. The invoice action revalidates the input.
	const raw = quoteHref ? (await props.searchParams)?.quoteSeats : undefined
	const count = typeof raw === 'string' && /^\d+$/.test(raw) ? Number(raw) : 0
	const invoiceSeats =
		count >= TEAM_INVOICE_MIN_SEATS && count <= TEAM_INVOICE_MAX_SEATS
			? count
			: undefined
	const workshopHref = `/workshops/${params.module}`
	const location = `${workshopHref}/for-teams`

	// The older CMS FAQ refers buyers to the assisted inquiry even when
	// the product has a self-service invoice form on this very page.
	const storySource = quoteHref
		? workshop.fields.forTeamsBody.replace(
				'ask about team access below and we will arrange it.',
				'[request an invoice for 2 to 100 seats](#invoice).',
			)
		: workshop.fields.forTeamsBody
	const { content: story } = await compileMDX(storySource)

	return (
		<ForTeamsPage
			backHref={workshopHref}
			title={workshop.fields.title}
			description={workshop.fields.description}
			cover={
				workshop.fields.coverImage?.url ? (
					<Image
						priority
						fill
						src={workshop.fields.coverImage.url}
						alt={workshop.fields.coverImage.alt ?? workshop.fields.title}
						sizes="(max-width: 768px) 100vw, 50vw"
						className="object-contain"
					/>
				) : null
			}
			story={story}
			promotion={
				params.module === 'ai-coding-crash-course'
					? await C5SaleSwitch({ children: <CohortTeamCta /> })
					: null
			}
			seats={
				sellsSeats ? (
					<React.Suspense
						fallback={
							<div className="flex w-full flex-col gap-2 p-5">
								<Skeleton className="bg-accent h-10 w-full" />
								<Skeleton className="bg-accent h-10 w-full" />
								<Skeleton className="bg-accent h-10 w-full" />
							</div>
						}
					>
						<PublicWorkshopPricing moduleSlug={params.module}>
							{(pricingProps) =>
								pricingProps.allowPurchase ? (
									<React.Suspense
										fallback={
											<WorkshopPricingFallback
												className="bg-card pb-8"
												teamMode
												{...pricingProps}
											/>
										}
									>
										<WorkshopPricingClient
											className="bg-card pb-8"
											teamMode
											{...pricingProps}
										/>
									</React.Suspense>
								) : (
									<div className={cn('flex flex-col gap-3', FOR_TEAMS_INNER)}>
										<p className={cn(TYPE.subhead)}>
											Team seats open with the course.
										</p>
										<p className={cn(TYPE.meta, 'text-muted-foreground')}>
											Get a quote below and we will let you know the moment
											seats are on sale.
										</p>
									</div>
								)
							}
						</PublicWorkshopPricing>
					</React.Suspense>
				) : null
			}
			invoice={invoice}
			invoiceSeats={invoiceSeats}
			quoteHref={quoteHref}
			location={location}
			source={params.module}
			defaultProducts={[workshopProducts.get(params.module) ?? 'unsure']}
			sale={sale}
			showVolumePricing={
				product?.id !== AI_CODING_CRASH_COURSE_PRODUCT_ID ||
				Boolean(offer?.standardPrice)
			}
		/>
	)
}
