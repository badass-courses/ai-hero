import * as React from 'react'
import type { Metadata, ResolvingMetadata } from 'next'
import { notFound } from 'next/navigation'
import { CldImage } from '@/components/cld-image'
import { C5PastCohortCallout } from '@/components/c5-past-cohort-callout'
import { CheckoutSurveyBuyButton } from '@/components/commerce/checkout-survey-buy-button'
import { Contributor } from '@/components/contributor'
import LayoutClient from '@/components/layout-client'
import { TYPE } from '@/components/landing/type'
import { formatOpensIn } from '@/lib/cohort-opening'
import { PROSE_MEASURE } from '@/components/mdx/prose'
import { env } from '@/env.mjs'
import { CohortPageProps, type Cohort } from '@/lib/cohort'
import { toClientCohortPageProps } from '@/lib/cohort-client-shape'
import {
	formatAlumniCount,
	getCachedCohortAlumniCount,
} from '@/lib/cohort-stats'
import {
	getCachedCohort,
	loadPublicCohortPageData,
} from '@/lib/cohorts-query'
import {
	CourseStructuredData,
	ProductStructuredData,
} from '@/lib/structured-data'
import type { Workshop } from '@/lib/workshops'
import { compileMDX } from '@/utils/compile-mdx'
import { formatDiscount } from '@/utils/discount-formatter'
import { Markdown as ReactMarkdown } from '@/components/markdown'

import * as Pricing from '@coursebuilder/commerce-next/pricing/pricing'

import { EditWorkshopButton } from '../../workshops/_components/edit-workshop-button'
import {
	cohortCallsToAction,
	cohortEnrollmentPhase,
} from './_components/cohort-coming-soon'
import { CohortContents } from './_components/cohort-contents'
import { CohortEnrollPrice } from './_components/cohort-enroll-price'
import { CohortFactStrip } from './_components/cohort-fact-strip'
import { CohortIncludes } from './_components/cohort-includes'
import {
	CohortStaticBottomContents,
	CohortStaticCanEnroll,
	CohortStaticComingSoonWaitlist,
	CohortStaticDiscountCountdown,
	CohortStaticDiscountDeadline,
	CohortStaticEnroll,
	CohortStaticHasDiscount,
	CohortStaticInlineContentList,
	CohortStaticMetadataSwitch,
	CohortStaticPricingInline,
	CohortStaticPricingRail,
	CohortStaticSidebar,
	CohortStaticWaitlistOnly,
} from './_components/cohort-static-client'
import { CohortTeamLink } from './_components/cohort-team-link'
import { metaDescription } from '@/lib/meta-description'

type Props = {
	params: Promise<{ slug: string }>
}

// Revalidate every 5 minutes as a backstop; content, product, price, coupon,
// and C5 switch writes invalidate immediately via tags ('cohort', 'products',
// 'pricing', 'default-coupon'). All time-sensitive surfaces (pricing widget,
// inline prices, discount guards/deadlines, mobile CTA, enrollment CTAs, and
// JSON-LD offers) also evaluate live client time / live pricing so an ISR
// entry never advertises an expired sale or a closed window.
export const revalidate = 300
export const dynamicParams = true
export const dynamic = 'force-static'

export async function generateStaticParams() {
	// Build no cohort inventory at deploy time; the first signed-out request
	// populates the ISR entry on demand.
	return []
}

export async function generateMetadata(
	props: Props,
	parent: ResolvingMetadata,
): Promise<Metadata> {
	const params = await props.params
	const cohort = await getCachedCohort(params.slug)

	if (!cohort) {
		return parent as Metadata
	}

	return {
		title: cohort.fields.title,
		description: metaDescription(cohort.fields.description),
		alternates: {
			canonical: `/cohorts/${cohort.fields.slug}`,
		},
		openGraph: {
			title: cohort.fields.title,
			images: [
				{
					url:
						cohort?.fields?.image ||
						`${env.NEXT_PUBLIC_URL}/api/og/default?title=${encodeURIComponent(cohort.fields.title)}`,
					alt: cohort?.fields?.title,
				},
			],
		},
	}
}

/**
 * Static ISR cohort sales page served from the Vercel cache for signed-out
 * visitors. Signed-in users and requests carrying `?via=`, `?allowPurchase=`,
 * `?code=`, `?coupon=`, `?claim=`, gift, early-bird, or comp cookies are
 * rewritten by `src/proxy.ts` to `/_cohort-live/[slug]` for full per-request
 * personalization without touching this cache entry.
 */
export default async function CohortPage(props: Props) {
	const params = await props.params
	const [pageData, alumniCount] = await Promise.all([
		loadPublicCohortPageData(params.slug),
		getCachedCohortAlumniCount().catch(() => 0),
	])

	if (!pageData) {
		notFound()
	}

	const {
		cohort,
		product,
		pricingDataLoader,
		commerceProps,
		purchaseCount,
		quantityAvailable,
		totalQuantity,
		defaultCoupon,
		saleData,
		workshops,
	} = pageData

	// Explicitly pick only anonymous public commerce fields so no per-user
	// identity, purchases, or email can ever cross into the cached client tree.
	const publicCommerceProps = {
		country: commerceProps.country,
		allowPurchase: commerceProps.allowPurchase,
		products: commerceProps.products,
		couponFromCode: commerceProps.couponFromCode,
		couponIdFromCoupon: commerceProps.couponIdFromCoupon,
	}

	const cohortProps: CohortPageProps = {
		...publicCommerceProps,
		cohort,
		availableBonuses: [],
		purchaseCount,
		quantityAvailable,
		totalQuantity,
		product: product ?? undefined,
		pricingDataLoader,
		hasPurchasedCurrentProduct: false,
		existingPurchase: null,
		purchases: undefined,
		userId: undefined,
		organizationId: null,
	}

	const { fields } = cohort
	const PT = fields.timezone || 'America/Los_Angeles'

	const ALLOW_PURCHASE = cohortProps?.product?.fields.state === 'published'
	const productState = cohortProps?.product?.fields?.state
	const hasActiveProduct = cohortProps.product?.status === 1

	const openEnrollment = cohortProps?.product?.fields?.openEnrollment as
		| string
		| undefined
	const closeEnrollment = cohortProps?.product?.fields?.closeEnrollment as
		| string
		| undefined
	const openEnrollmentDate = openEnrollment ? new Date(openEnrollment) : null
	const enrollmentPhase = cohortEnrollmentPhase({
		now: new Date(),
		openEnrollment,
		closeEnrollment,
	})
	const { isComingSoon } = cohortCallsToAction({
		phase: enrollmentPhase,
		productState,
		allowPurchase: undefined,
		hasCohortAccess: false,
		isOnWaitlist: false,
		hasActiveProduct,
		bypassSoldOut: false,
	})

	const enrollmentOpenDateString = openEnrollmentDate
		? formatOpensIn(openEnrollmentDate, PT, new Date())
		: null

	const defaultCouponExpiresIso = defaultCoupon?.expires
		? new Date(defaultCoupon.expires).toISOString()
		: (saleData?.expires ?? null)

	const lessonCount = 0
	const alumniLabel = formatAlumniCount(alumniCount)
	const mdxSource = cohort.fields.body ?? ''
	const workshopProgressMap = new Map<string, Promise<any>>()

	// Keep only public listing fields on workshops so no workshop/lesson body or
	// solution ever crosses into client components like WorkshopLessonList.
	const displayWorkshops = workshops.map((workshop) => ({
		id: workshop.id,
		type: workshop.type,
		fields: {
			title: workshop.fields.title,
			slug: workshop.fields.slug,
			state: workshop.fields.state,
			visibility: workshop.fields.visibility,
			startsAt: workshop.fields.startsAt,
			timezone: workshop.fields.timezone,
		},
		resources: (workshop.resources ?? []).map((resourceItem) => ({
			...resourceItem,
			resource: {
				id: resourceItem.resource.id,
				type: resourceItem.resource.type,
				fields: {
					title: resourceItem.resource.fields?.title,
					slug: resourceItem.resource.fields?.slug,
					state: resourceItem.resource.fields?.state,
					visibility: resourceItem.resource.fields?.visibility,
				},
				resources: [],
			},
		})),
	}))
	const railWorkshops = displayWorkshops.map((workshop) => ({
		title: workshop.fields.title,
		slug: workshop.fields.slug,
	}))
	const teamOptionsHref = fields.forTeamsBody
		? `/cohorts/${fields.slug}/for-teams`
		: undefined

	const clientCohortProps = toClientCohortPageProps(cohortProps)
	const clientCohort = clientCohortProps.cohort
	const displayCohort: Cohort = {
		...clientCohort,
		fields: {
			...clientCohort.fields,
			...(fields.socialImage ? { socialImage: fields.socialImage } : {}),
		},
	}

	const hasInlineContentListTag = /<CohortContentList[\s/>]/.test(
		mdxSource.replace(/```[\s\S]*?```|`[^`\n]*`|\{\/\*[\s\S]*?\*\/\}/g, ''),
	)

	const { content } = await compileMDX(
		mdxSource,
		{
			h1: ({ children }: { children: React.ReactNode }) => (
				<h2 className="mb-5 text-3xl font-semibold tracking-tight">
					{children}
				</h2>
			),
			Enroll: ({ children = 'Enroll Now' }) => {
				if (!clientCohortProps.product) return null

				return (
					<CohortStaticEnroll
						productName={clientCohortProps.product.name}
						productState={productState}
						hasActiveProduct={hasActiveProduct}
						openEnrollment={openEnrollment}
						closeEnrollment={closeEnrollment}
						timezone={PT}
						initialPhase={enrollmentPhase}
						initialOpenDateString={enrollmentOpenDateString}
						enrollButton={
							<Pricing.Root
								{...clientCohortProps}
								product={clientCohortProps.product}
								country={cohortProps.country}
								options={{
									withTitle: false,
									withImage: false,
								}}
								userId={undefined}
								pricingDataLoader={clientCohortProps.pricingDataLoader}
								className="not-prose my-8 items-center justify-center"
							>
								<Pricing.Product>
									<CheckoutSurveyBuyButton
										className="bg-primary text-primary-foreground hover:bg-primary/90 relative h-auto w-full cursor-pointer rounded-lg px-8 font-semibold sm:h-14 sm:w-auto md:px-16"
										trailing={<CohortEnrollPrice />}
									>
										<span className="relative z-10 sm:hidden">Enroll</span>
										<span className="relative z-10 hidden sm:inline">
											{children}
										</span>
										<div
											style={{
												backgroundSize: '200% 100%',
											}}
											className="animate-shine pointer-events-none absolute inset-0 rounded-[inherit] bg-[linear-gradient(120deg,rgba(255,255,255,0)40%,rgba(255,255,255,1)50%,rgba(255,255,255,0)60%)] opacity-10 dark:opacity-20"
										/>
									</CheckoutSurveyBuyButton>
								</Pricing.Product>
							</Pricing.Root>
						}
					/>
				)
			},
			CanEnroll: ({ children }: { children: React.ReactNode }) => (
				<CohortStaticCanEnroll
					productState={productState}
					hasActiveProduct={hasActiveProduct}
					openEnrollment={openEnrollment}
					closeEnrollment={closeEnrollment}
					initialPhase={enrollmentPhase}
				>
					{children}
				</CohortStaticCanEnroll>
			),
			WaitlistOnly: ({ children }: { children: React.ReactNode }) => (
				<CohortStaticWaitlistOnly
					productState={productState}
					hasActiveProduct={hasActiveProduct}
					openEnrollment={openEnrollment}
					closeEnrollment={closeEnrollment}
					initialPhase={enrollmentPhase}
				>
					{children}
				</CohortStaticWaitlistOnly>
			),
			CohortContentList: () => (
				<CohortStaticInlineContentList
					productState={productState}
					hasActiveProduct={hasActiveProduct}
					openEnrollment={openEnrollment}
					closeEnrollment={closeEnrollment}
					initialPhase={enrollmentPhase}
				>
					<CohortContents
						className="not-prose border-border my-8 overflow-hidden rounded-md border"
						variant="inline"
						workshops={displayWorkshops as Workshop[]}
						workshopProgressMap={workshopProgressMap}
						timezone={PT}
					/>
				</CohortStaticInlineContentList>
			),
			HasDiscount: ({
				children,
				fallback,
			}: {
				children: React.ReactNode
				fallback?: React.ReactNode
			}) => (
				<CohortStaticHasDiscount
					hasDiscount={Boolean(saleData || defaultCoupon)}
					expiresIso={defaultCouponExpiresIso}
					fallback={fallback}
				>
					{children}
				</CohortStaticHasDiscount>
			),
			DiscountCountdown: () => (
				<CohortStaticDiscountCountdown expiresIso={defaultCouponExpiresIso} />
			),
			PricingInline: ({ type }: { type: 'original' | 'discounted' }) => (
				<CohortStaticPricingInline
					type={type}
					productId={clientCohortProps.product?.id}
					pricingDataLoader={clientCohortProps.pricingDataLoader}
					defaultCouponExpiresIso={defaultCouponExpiresIso}
				/>
			),
			DiscountDeadline: ({ format }: { format?: 'short' | 'long' }) => (
				<CohortStaticDiscountDeadline
					format={format}
					expiresIso={defaultCouponExpiresIso}
				/>
			),
			// Signed-out visitors own nothing; signed-in users are routed to
			// `/_cohort-live/[slug]` where HasPurchased evaluates against purchases.
			HasPurchased: () => null,
		},
		{
			scope: {
				...(saleData
					? { ...saleData }
					: defaultCoupon
						? {
								percentOff: parseFloat(
									(Number(defaultCoupon.percentageDiscount) * 100).toFixed(1),
								),
								discountFormatted: formatDiscount(defaultCoupon),
								discountType:
									defaultCoupon.amountDiscount &&
									defaultCoupon.amountDiscount > 0
										? 'fixed'
										: 'percentage',
								discountValue:
									defaultCoupon.amountDiscount &&
									defaultCoupon.amountDiscount > 0
										? defaultCoupon.amountDiscount / 100
										: parseFloat(
												(
													Number(defaultCoupon.percentageDiscount) * 100
												).toFixed(1),
											),
							}
						: {
								percentOff: null,
								discountFormatted: null,
								discountType: null,
								discountValue: null,
							}),
			},
		},
	)

	const publicOfferSeed = clientCohortProps.product
		? {
				title: fields.title,
				description: fields.description,
				url: `${env.NEXT_PUBLIC_URL}/cohorts/${fields.slug}`,
				startsAt: fields.startsAt,
				endsAt: fields.endsAt,
				unitAmount: clientCohortProps.product.price?.unitAmount ?? null,
				quantityAvailable,
				openEnrollment,
				closeEnrollment,
			}
		: null

	return (
		<LayoutClient withContainer>
			<main className="relative">
				<C5PastCohortCallout slug={fields.slug ?? cohort.id} />
				<CohortStaticMetadataSwitch
					productState={productState}
					hasActiveProduct={hasActiveProduct}
					openEnrollment={openEnrollment}
					closeEnrollment={closeEnrollment}
					initialPhase={enrollmentPhase}
					publicOfferSeed={publicOfferSeed}
					withOffer={
						<React.Suspense fallback={null}>
							<ResolvedCohortMetadata
								cohort={displayCohort}
								product={clientCohortProps.product}
								pricingDataLoader={clientCohortProps.pricingDataLoader}
							/>
						</React.Suspense>
					}
					withoutOffer={
						<CohortMetadata cohort={displayCohort} product={undefined} />
					}
				/>
				<React.Suspense fallback={null}>
					<EditWorkshopButton
						className=""
						moduleType="cohort"
						moduleSlug={cohort.fields?.slug || cohort.id}
						product={clientCohortProps.product}
					/>
				</React.Suspense>

				<div className="flex flex-col lg:flex-row">
					<div className="min-w-0 flex-1">
						<header
							className={`from-card to-background flex w-full flex-col items-center justify-between bg-gradient-to-b md:gap-10 lg:flex-row lg:pt-[52px] ${fields?.image ? '' : 'pt-6'}`}
						>
							{fields?.image && (
								<CldImage
									className="flex w-full lg:hidden"
									width={383}
									height={204}
									src={fields?.image}
									alt={fields?.title}
								/>
							)}
							<div className="mt-5 flex w-full flex-col items-center px-5 text-center lg:mt-0 lg:items-start lg:px-10 lg:text-left">
								<div className="text-foreground/80 mb-2 flex flex-wrap items-center justify-center gap-2 text-base sm:justify-start">
									<span className="text-xs font-medium uppercase tracking-wider">
										Cohort-based Course
									</span>
								</div>
								<h1 className={`${TYPE.displayLanding} text-balance`}>
									{fields.title}
								</h1>
								{fields.description && (
									<h2 className="text-primary mt-5 text-balance text-lg font-normal tracking-[-0.018em] sm:text-xl lg:text-2xl lg:tracking-[-0.02em]">
										<ReactMarkdown
											components={{
												p: ({ children }) => <>{children}</>,
											}}
										>
											{fields.description}
										</ReactMarkdown>
									</h2>
								)}
								<Contributor
									imageSize={60}
									className="mt-8 [&_div]:text-left"
									withBio
								/>
								<CohortFactStrip
									className="mt-8 max-w-3xl"
									cohort={displayCohort}
									alumniLabel={alumniLabel}
								/>
							</div>
						</header>
						<div className="px-5 pt-10 last:pb-10 sm:px-8 lg:px-10">
							<article
								className={`prose dark:prose-invert sm:prose-lg lg:prose-lg [&>:last-child]:mb-0 ${PROSE_MEASURE}`}
							>
								{content}
							</article>
						</div>

						<CohortStaticBottomContents
							hasInlineContentListTag={hasInlineContentListTag}
							productState={productState}
							hasActiveProduct={hasActiveProduct}
							openEnrollment={openEnrollment}
							closeEnrollment={closeEnrollment}
							initialPhase={enrollmentPhase}
						>
							<CohortContents
								className="py-8"
								variant="full"
								workshops={displayWorkshops as Workshop[]}
								workshopProgressMap={workshopProgressMap}
								timezone={PT}
							/>
						</CohortStaticBottomContents>
					</div>
					<CohortStaticSidebar
						cohort={clientCohort}
						productName={clientCohortProps.product?.name}
						productState={productState}
						hasActiveProduct={hasActiveProduct}
						openEnrollment={openEnrollment}
						closeEnrollment={closeEnrollment}
						initialPhase={enrollmentPhase}
					>
						{fields?.image && (
							<CldImage
								className="hidden w-full lg:flex"
								width={383}
								height={204}
								src={fields?.image}
								alt={fields?.title}
							/>
						)}
						<C5PastCohortCallout slug={fields.slug ?? cohort.id} />
						{ALLOW_PURCHASE ? (
							<CohortStaticPricingRail
								{...clientCohortProps}
								cohort={clientCohort}
								giftEnrollmentOpen={false}
								enrollmentOpenDateString={enrollmentOpenDateString}
								openEnrollment={openEnrollment}
								closeEnrollment={closeEnrollment}
								initialPhase={enrollmentPhase}
								timezone={PT}
								workshops={railWorkshops}
								lessonCount={lessonCount}
								teamOptionsHref={teamOptionsHref}
							/>
						) : isComingSoon && cohortProps.product ? (
							<CohortStaticComingSoonWaitlist
								productName={cohortProps.product.name}
							/>
						) : null}
						{!ALLOW_PURCHASE && teamOptionsHref ? (
							<CohortTeamLink href={teamOptionsHref}>
								{isComingSoon
									? 'Buying for a team?'
									: 'Buying for a team? Seats and invoices'}
							</CohortTeamLink>
						) : null}
						{isComingSoon || ALLOW_PURCHASE ? null : (
							<CohortIncludes
								className="border-t px-5 py-6"
								workshops={railWorkshops}
								lessonCount={lessonCount}
							/>
						)}
					</CohortStaticSidebar>
				</div>
			</main>
		</LayoutClient>
	)
}

const ResolvedCohortMetadata = async ({
	pricingDataLoader,
	...props
}: {
	cohort: Cohort
	product?: CohortPageProps['product']
	pricingDataLoader: CohortPageProps['pricingDataLoader']
}) => {
	if (!props.product) return <CohortMetadata {...props} />
	// Share the widget's existing promise without blocking the outer page or fetching again.
	let quantityAvailable: number | undefined
	try {
		quantityAvailable = (await pricingDataLoader).quantityAvailable
	} catch {
		// Metadata failure must not fail the page; keep both schemas without an offer.
	}
	return <CohortMetadata {...props} quantityAvailable={quantityAvailable} />
}

const CohortMetadata = ({
	cohort,
	product,
	quantityAvailable,
}: {
	cohort: Cohort
	product?: CohortPageProps['product']
	quantityAvailable?: number
}) => {
	return (
		<>
			<CourseStructuredData
				cohort={cohort}
				product={product}
				quantityAvailable={quantityAvailable}
			/>
			{product ? (
				<ProductStructuredData
					product={product}
					quantityAvailable={quantityAvailable}
					canonicalPath={`/cohorts/${cohort.fields.slug}`}
				/>
			) : null}
		</>
	)
}
