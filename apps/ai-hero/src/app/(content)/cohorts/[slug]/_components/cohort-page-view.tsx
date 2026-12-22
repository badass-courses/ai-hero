import type { ParsedUrlQuery } from 'querystring'
import { pageViewFact } from '@/lib/subscriber-marketing/product-events'
import { scheduleProductEvents } from '@/lib/subscriber-marketing/product-events-live'
import * as React from 'react'
import type { Metadata, ResolvingMetadata } from 'next'
import { notFound } from 'next/navigation'
import { CldImage } from '@/components/cld-image'
import { C5PastCohortCallout } from '@/components/c5-past-cohort-callout'
import { WaitlistForm } from '@/components/cohort-waitlist-form'
import { Contributor } from '@/components/contributor'
import LayoutClient from '@/components/layout-client'
import { TYPE } from '@/components/landing/type'
import { formatOpensIn } from '@/lib/cohort-opening'
import { giftSharePresentation, giftShareTitle } from '@/lib/c5-pricing/gift-share'
import { signedGiftFact, giftEnrollmentAccess } from '@/lib/c5-pricing/gift-server'
import { GiftShareAttribution } from '@/components/gift-share-attribution'
import { C5_PRODUCT_ID } from '@/lib/c5-pricing/products'
import { PROSE_MEASURE } from '@/components/mdx/prose'
import { HasPurchased } from '@/components/pricing/has-purchased'
import { PricingInline } from '@/components/pricing/pricing-inline'
import { env } from '@/env.mjs'
import type { CampaignLanding } from '@/lib/campaign-landings'
import { CohortPageProps, type Cohort } from '@/lib/cohort'
import {
	toClientCohortPageProps,
	toPublicWorkshopListing,
} from '@/lib/cohort-client-shape'
import {
	formatAlumniCount,
	getCachedCohortAlumniCount,
} from '@/lib/cohort-stats'
import {
	getCachedCohortAnyState,
	loadCohortPageData,
} from '@/lib/cohorts-query'
import { visibleToViewer } from '@/lib/viewer-visibility'
import { isOnCohortWaitlist } from '@/lib/cta-gating'
import { resolveCohortViewCouponGate } from '@/lib/pricing-decisions'
import { getActiveProductSlugMap } from '@/lib/product-slug-map'
import { startEarly } from '@/lib/start-early'
import { getSubscriberForGating } from '@/lib/subscriber-gate'
import {
	CourseStructuredData,
	ProductStructuredData,
} from '@/lib/structured-data'
import type { Workshop } from '@/lib/workshops'
import { compileMDX } from '@/utils/compile-mdx'
import { formatDiscount } from '@/utils/discount-formatter'
import { CheckCircle } from 'lucide-react'
import { Markdown as ReactMarkdown } from '@/components/markdown'

import { Certificate } from '../../../_components/cohort-certificate-container'
import { EditWorkshopButton } from '../../../workshops/_components/edit-workshop-button'
import {
	cohortCallsToAction,
	cohortEnrollmentPhase,
} from './cohort-coming-soon'
import { CohortCertificateProgress } from './cohort-certificate-progress'
import { CohortContents } from './cohort-contents'
import { CohortFactStrip } from './cohort-fact-strip'
import { CohortBuyerStrip } from './cohort-buyer-strip'
import { discordAccountsForCurrentUser } from '@/lib/users'
import { CohortIncludes } from './cohort-includes'
import { CohortSidebar } from './cohort-sidebar'
import {
	CohortEnrollPricingButton,
	CohortLivePricingRail,
	CohortStaticDiscountCountdown,
	CohortStaticDiscountDeadline,
	CohortStaticHasDiscount,
	CohortStaticPricingInline,
} from './cohort-static-client'
import { PrivateCompOffer } from './private-comp-offer'
import { redactCompBearer } from '@/lib/coupon-batches/telemetry'
import { cohortTeamOptionsHref } from './cohort-team-href'
import { CohortTeamLink } from './cohort-team-link'
import { metaDescription } from '@/lib/meta-description'
import { OfficeHoursSchedule } from '@/components/office-hours-schedule'

export type CohortPageViewProps = {
	params: Promise<{ slug: string }>
	searchParams: Promise<ParsedUrlQuery>
	campaignLanding?: CampaignLanding
	/**
	 * MDX that replaces the CMS body for this render. Only
	 * `/preview/cohorts/[slug]/[draft]` passes it, from a file on disk.
	 */
	bodySource?: string
}

/**
 * Dynamic cohort metadata generator for personalized/query-driven renders
 * (`/_cohort-live/[slug]` when `?via=` gift-share attribution is present).
 */
export async function generateDynamicCohortMetadata(
	props: {
		params: Promise<{ slug: string }>
		searchParams: Promise<{ [key: string]: string | string[] | undefined }>
	},
	parent: ResolvingMetadata,
): Promise<Metadata> {
	const params = await props.params
	const cohort = await visibleToViewer(
		await getCachedCohortAnyState(params.slug),
	)

	if (!cohort) {
		return parent as Metadata
	}

	const via = (await props.searchParams).via
	const share = await giftSharePresentation(
		typeof via === 'string' ? via : undefined,
	).catch(() => null)
	const title = share
		? `${giftShareTitle(share.firstName, share.available)}: ${cohort.fields.title}`
		: cohort.fields.title
	return {
		title,
		description: metaDescription(cohort.fields.description),
		alternates: {
			canonical: `/cohorts/${cohort.fields.slug}`,
		},
		openGraph: {
			title,
			images: [
				{
					url:
						(share && typeof via === 'string'
							? `${env.NEXT_PUBLIC_URL}/api/og/gift?via=${encodeURIComponent(via)}`
							: undefined) ||
						cohort?.fields?.image ||
						`${env.NEXT_PUBLIC_URL}/api/og/default?title=${encodeURIComponent(cohort.fields.title)}`,
					alt: cohort?.fields?.title,
				},
			],
		},
	}
}

/**
 * Renders the dynamic cohort page for signed-in users, gift/comp/coupon/override
 * links, campaign landings, and local body previews.
 */
export async function CohortPageView(props: CohortPageViewProps) {
	// Defense in depth for callers of the shared view (campaigns/previews).
	const searchParams = Object.fromEntries(
		Object.entries(await props.searchParams).filter(
			([, values]) =>
				![values]
					.flat()
					.some(
						(value) =>
							typeof value === 'string' && redactCompBearer(value) !== value,
					),
		),
	)
	const { allowPurchase } = searchParams
	const params = await props.params

	const cohort = await visibleToViewer(
		await getCachedCohortAnyState(params.slug),
	)

	if (!cohort) {
		notFound()
	}

	const gatingSubscriberRead = startEarly(() => getSubscriberForGating())
	const productMapRead = startEarly(() => getActiveProductSlugMap())
	const alumniCountRead = getCachedCohortAlumniCount().catch(() => 0)

	const pageData = await loadCohortPageData(params.slug, searchParams)

	const {
		session,
		currentOrganization,
		hasCompletedCohort,
		product,
		pricingDataLoader,
		commerceProps,
		privateCompAvailable,
		purchaseCount,
		quantityAvailable,
		totalQuantity,
		hasPurchasedCurrentProduct,
		hasAccessToCohort,
		isReviewOnlyAccess,
		readableWorkshopIds,
		existingPurchase,
		defaultCoupon,
		resolvedLoaderCoupon,
		saleData,
		workshops,
		workshopProgressMap,
	} = pageData

	const viewedPage = pageViewFact(`/cohorts/${params.slug}`)
	if (viewedPage && session?.user?.email) {
		const email = session.user.email
		scheduleProductEvents(async () => email, [viewedPage])
	}

	const share =
		product?.id === C5_PRODUCT_ID
			? await giftSharePresentation(
					typeof searchParams.via === 'string' ? searchParams.via : undefined,
				).catch(() => null)
			: null
	const giftFact =
		product?.id === C5_PRODUCT_ID ? await signedGiftFact() : null
	const giftEnrollmentOpen = await giftEnrollmentAccess(
		giftFact && 'value' in giftFact ? giftFact.value : null,
	).catch(() => false)
	const giftBanner =
		!share || share.closed
			? null
			: !share.available
				? 'This gift has been used.'
				: giftFact &&
					  'value' in giftFact &&
					  giftFact.value?.codeRef === share.codeRef
					? giftShareTitle(share.firstName, true)
					: giftShareTitle(share.firstName, false)

	const gatingSubscriber = await gatingSubscriberRead
	const isOnWaitlist = isOnCohortWaitlist(gatingSubscriber, product?.name)
	const hasKnownWaitlistIdentity = Boolean(
		gatingSubscriber?.email_address || session?.user?.email,
	)

	const cohortProps: CohortPageProps = {
		cohort,
		availableBonuses: [],
		purchaseCount,
		quantityAvailable,
		totalQuantity,
		product: product ?? undefined,
		pricingDataLoader,
		hasPurchasedCurrentProduct,
		existingPurchase,
		...commerceProps,
		organizationId: currentOrganization,
	}

	const { fields } = cohort
	const hasCohortAccess = hasPurchasedCurrentProduct || hasAccessToCohort
	// A reviewer reads the buyer page without a ticket or a certificate.
	const showsOwnership = hasCohortAccess && !isReviewOnlyAccess
	const campaignVariant = hasCohortAccess
		? undefined
		: props.campaignLanding?.variant

	const PT = fields.timezone || 'America/Los_Angeles'

	const ALLOW_PURCHASE =
		giftEnrollmentOpen ||
		allowPurchase === 'true' ||
		cohortProps?.product?.fields.state === 'published'

	const openEnrollment = cohortProps?.product?.fields?.openEnrollment
	const closeEnrollment = cohortProps?.product?.fields?.closeEnrollment
	const openEnrollmentDate = openEnrollment
		? new Date(openEnrollment as string)
		: null
	const enrollmentPhase = giftEnrollmentOpen
		? 'open'
		: cohortEnrollmentPhase({
				now: new Date(),
				openEnrollment: openEnrollment as string | undefined,
				closeEnrollment: closeEnrollment as string | undefined,
			})
	const { isComingSoon, mobileCta, offerInJsonLd, curriculumAnnounced } =
		cohortCallsToAction({
			phase: enrollmentPhase,
			productState: cohortProps?.product?.fields?.state,
			allowPurchase: giftEnrollmentOpen ? 'true' : allowPurchase,
			hasCohortAccess,
			isOnWaitlist,
			hasActiveProduct: cohortProps.product?.status === 1,
			bypassSoldOut:
				privateCompAvailable ||
				cohortProps.couponFromCode?.fields?.bypassSoldOut === true,
		})

	const enrollmentOpensLater = enrollmentPhase === 'before-open'
	const enrollmentOpenDateString = openEnrollmentDate
		? formatOpensIn(openEnrollmentDate, PT, new Date())
		: null

	const defaultCouponExpiresIso = defaultCoupon?.expires
		? new Date(defaultCoupon.expires).toISOString()
		: (saleData?.expires ?? null)
	const {
		activeDefaultCouponExpiresIso,
		clientCouponId,
		clearExplicitCouponProps,
	} = resolveCohortViewCouponGate({
		resolvedLoaderCoupon,
		defaultCouponExpiresIso,
	})

	const [alumniCount, productMap] = await Promise.all([
		alumniCountRead,
		productMapRead,
	])
	const lessonCount = 0
	const alumniLabel = formatAlumniCount(alumniCount)

	const buyerBody = props.bodySource ?? cohort.fields.postPurchaseBody
	const mdxSource = hasCohortAccess
		? buyerBody || ''
		: (props.bodySource ?? cohort.fields.body ?? '')

	const displayWorkshops = workshops.map((workshop) =>
		hasCohortAccess || readableWorkshopIds.has(workshop.id)
			? workshop
			: toPublicWorkshopListing(workshop),
	)
	const railWorkshops = displayWorkshops.map((workshop) => ({
		title: workshop.fields.title,
		slug: workshop.fields.slug,
	}))
	const teamOptionsHref = cohortTeamOptionsHref(cohort)
	const displayCohort = hasCohortAccess
		? cohort
		: {
				...cohort,
				resources: (cohort.resources ?? []).map((resourceItem) => ({
					...resourceItem,
					resource: {
						...resourceItem.resource,
						resources: [],
					},
				})),
			}

	const clientCohortProps = toClientCohortPageProps(cohortProps)
	const pricingClientCohortProps = clearExplicitCouponProps
		? {
				...clientCohortProps,
				couponIdFromCoupon: undefined,
				couponFromCode: undefined,
			}
		: {
				...clientCohortProps,
				couponIdFromCoupon:
					clientCouponId ?? clientCohortProps.couponIdFromCoupon,
			}
	const clientCohort = clientCohortProps.cohort

	const showsInlineContentList =
		mobileCta === 'enroll' &&
		/<CohortContentList[\s/>]/.test(
			mdxSource.replace(
				/```[\s\S]*?```|`[^`\n]*`|\{\/\*[\s\S]*?\*\/\}/g,
				'',
			),
		)

	const { content } = await compileMDX(
		mdxSource,
		{
			...(hasCohortAccess
				? {
						OfficeHoursSchedule: (
							props: Omit<
								React.ComponentProps<typeof OfficeHoursSchedule>,
								'sessions'
							>,
						) => (
							<OfficeHoursSchedule
								{...props}
								sessions={fields.officeHoursSessions}
							/>
						),
					}
				: {}),
			h1: ({ children }: { children: React.ReactNode }) => (
				<h2 className="mb-5 text-3xl font-semibold tracking-tight">
					{children}
				</h2>
			),
			Enroll: ({ children = 'Enroll Now' }) => {
				if (!clientCohortProps.product || hasCohortAccess) return null

				if (mobileCta === 'waitlist' || mobileCta === 'on-waitlist') {
					return (
						<div className="not-prose mx-auto my-8 flex max-w-xl flex-col items-center gap-2.5 text-center">
							{mobileCta === 'waitlist' ? (
								<WaitlistForm
									actionLabel="Join Waitlist"
									productName={clientCohortProps.product.name}
									surface="cohort-page"
									knownIdentity={hasKnownWaitlistIdentity}
								/>
							) : (
								<p className={`${TYPE.subhead} flex items-center gap-2`}>
									<CheckCircle
										className="text-primary size-5 shrink-0"
										aria-hidden="true"
									/>
									You are on the waitlist
								</p>
							)}
							{enrollmentOpensLater && enrollmentOpenDateString ? (
								<p className="text-muted-foreground text-sm">
									Enrollment opens {enrollmentOpenDateString}
								</p>
							) : null}
						</div>
					)
				}

				if (mobileCta !== 'enroll') return null
				if (privateCompAvailable) return <a href="#buy">Claim your seat · $0</a>

				return (
					<CohortEnrollPricingButton
						defaultCouponExpiresIso={activeDefaultCouponExpiresIso}
						pricingProps={{
							...pricingClientCohortProps,
							product: pricingClientCohortProps.product!,
							country: cohortProps.country,
							userId: pricingClientCohortProps.userId,
							pricingDataLoader: pricingClientCohortProps.pricingDataLoader,
							label: children,
						}}
					/>
				)
			},
			CanEnroll: ({ children }: { children: React.ReactNode }) =>
				mobileCta === 'enroll' ? <>{children}</> : null,
			WaitlistOnly: ({ children }: { children: React.ReactNode }) =>
				mobileCta === 'waitlist' || mobileCta === 'on-waitlist' ? (
					<>{children}</>
				) : null,
			CohortContentList: () =>
				mobileCta === 'enroll' ? (
					<CohortContents
						className="not-prose border-border my-8 overflow-hidden rounded-md border"
						variant="inline"
						workshops={displayWorkshops as Workshop[]}
						workshopProgressMap={workshopProgressMap}
						timezone={PT}
					/>
				) : null,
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
			PricingInline: ({ type }: { type: 'original' | 'discounted' }) =>
				activeDefaultCouponExpiresIso ? (
					<CohortStaticPricingInline
						type={type}
						productId={clientCohortProps.product?.id}
						pricingDataLoader={clientCohortProps.pricingDataLoader}
						defaultCouponExpiresIso={activeDefaultCouponExpiresIso}
					/>
				) : (
					<PricingInline
						type={type}
						pricingDataLoader={clientCohortProps.pricingDataLoader}
					/>
				),
			DiscountDeadline: ({ format }: { format?: 'short' | 'long' }) => (
				<CohortStaticDiscountDeadline
					format={format}
					expiresIso={defaultCouponExpiresIso}
				/>
			),
			HasPurchased: ({
				productSlug,
				productId,
				children,
			}: {
				productSlug?: string
				productId?: string
				children: React.ReactNode
			}) => (
				<HasPurchased
					productSlug={productSlug}
					productId={productId}
					purchases={clientCohortProps.purchases || []}
					productMap={productMap}
				>
					{children}
				</HasPurchased>
			),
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

	return (
		<LayoutClient withContainer>
			<main className="relative">
				<C5PastCohortCallout slug={fields.slug ?? cohort.id} />
				{share && typeof searchParams.via === 'string' ? (
					<GiftShareAttribution slug={searchParams.via} />
				) : null}
				{giftBanner ? (
					<section className="border-border bg-muted text-foreground border-b">
						<p className={`${TYPE.meta} px-[18px] py-4 sm:px-11`}>
							{giftBanner}
						</p>
					</section>
				) : null}
				<React.Suspense fallback={null}>
					<DynamicResolvedCohortMetadata
						cohort={displayCohort}
						product={offerInJsonLd ? cohortProps.product : undefined}
						pricingDataLoader={pricingDataLoader}
					/>
				</React.Suspense>
				<EditWorkshopButton
					className=""
					moduleType="cohort"
					moduleSlug={cohort.fields?.slug || cohort.id}
					product={clientCohortProps.product}
				/>

				{showsOwnership ? (
					<div className="px-4.5 flex w-full flex-col items-center justify-between gap-3 border-b py-2 text-left sm:flex-row">
						<div className="flex items-center text-sm">
							<CheckCircle className="mr-2 size-4 text-emerald-600 dark:text-emerald-300" />{' '}
							You have purchased a ticket to this cohort.
						</div>
					</div>
				) : null}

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
										{campaignVariant?.eyebrow ?? 'Cohort-based Course'}
									</span>
								</div>
								<h1 className={`${TYPE.displayLanding} text-balance`}>
									{campaignVariant?.headline ?? fields.title}
								</h1>
								{(campaignVariant?.subhead || fields.description) && (
									<h2 className="text-primary mt-5 text-balance text-lg font-normal tracking-[-0.018em] sm:text-xl lg:text-2xl lg:tracking-[-0.02em]">
										<ReactMarkdown
											components={{
												p: ({ children }) => <>{children}</>,
											}}
										>
											{campaignVariant?.subhead ?? fields.description ?? ''}
										</ReactMarkdown>
									</h2>
								)}
								{campaignVariant && (
									<section className="border-border bg-background/70 mt-8 w-full max-w-3xl rounded-lg border p-5 text-left shadow-sm">
										<h2 className="text-lg font-semibold leading-tight tracking-tight">
											This is for you if
										</h2>
										<ul className="mt-3 space-y-2 text-sm sm:text-base">
											{campaignVariant.bullets.map((bullet) => (
												<li key={bullet} className="flex gap-2">
													<CheckCircle className="text-primary mt-0.5 size-4 shrink-0" />
													<span>{bullet}</span>
												</li>
											))}
										</ul>
										<div className="border-border mt-5 border-t pt-4">
											<h3 className="font-semibold leading-tight tracking-tight">
												{campaignVariant.proofTitle}
											</h3>
											<p className="text-foreground/80 mt-2 text-sm sm:text-base">
												{campaignVariant.proofBody}
											</p>
										</div>
									</section>
								)}
								<Contributor
									imageSize={60}
									className="mt-8 [&_div]:text-left"
									withBio
								/>
								{hasCohortAccess ? (
									<React.Suspense
										fallback={
											<div className="border-border mt-8 h-[74px] w-full max-w-3xl rounded-lg border" />
										}
									>
										<CohortBuyerStrip
											className="mt-8 max-w-3xl"
											cohort={cohort}
											workshops={workshops as Workshop[]}
											workshopProgressMap={workshopProgressMap}
											isDiscordConnected={discordAccountsForCurrentUser()}
										/>
									</React.Suspense>
								) : (
									<CohortFactStrip
										className="mt-8 max-w-3xl"
										cohort={displayCohort}
										alumniLabel={alumniLabel}
									/>
								)}
							</div>
						</header>
						<div className="px-5 pt-10 last:pb-10 sm:px-8 lg:px-10">
							<article
								className={`prose dark:prose-invert sm:prose-lg lg:prose-lg [&>:last-child]:mb-0 ${PROSE_MEASURE}`}
							>
								{content}
							</article>
						</div>

						{!curriculumAnnounced || showsInlineContentList ? null : (
							<CohortContents
								className="py-8"
								variant="full"
								workshops={displayWorkshops as Workshop[]}
								workshopProgressMap={workshopProgressMap}
								timezone={PT}
							/>
						)}
					</div>
					<CohortSidebar cohort={clientCohort} mobileCta={mobileCta}>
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
						{hasCohortAccess ? (
							<div>
								<CohortContents
									variant="rail"
									workshops={displayWorkshops as Workshop[]}
									workshopProgressMap={workshopProgressMap}
									timezone={PT}
								/>
								{showsOwnership ? (
									<div className="border-t p-3">
										<React.Suspense
											fallback={
												<Certificate
													isCompleted={hasCompletedCohort}
													resourceSlugOrId={cohort.fields?.slug}
												/>
											}
										>
											<CohortCertificateProgress
												isCompleted={hasCompletedCohort}
												resourceSlugOrId={cohort.fields?.slug}
												workshopProgressMap={workshopProgressMap}
											/>
										</React.Suspense>
									</div>
								) : null}
							</div>
						) : privateCompAvailable && product ? (
							<PrivateCompOffer
								productId={product.id}
								path={`/cohorts/${encodeURIComponent(params.slug)}`}
								email={session?.user?.email}
							/>
						) : ALLOW_PURCHASE ? (
							<CohortLivePricingRail
								{...pricingClientCohortProps}
								cohort={clientCohort}
								giftEnrollmentOpen={giftEnrollmentOpen}
								searchParams={searchParams}
								enrollmentOpenDateString={enrollmentOpenDateString}
								isOnWaitlist={isOnWaitlist}
								knownIdentity={hasKnownWaitlistIdentity}
								workshops={railWorkshops}
								lessonCount={lessonCount}
								teamOptionsHref={teamOptionsHref}
								defaultCouponExpiresIso={activeDefaultCouponExpiresIso}
							/>
						) : isComingSoon && cohortProps.product ? (
							<div className="p-5">
								{isOnWaitlist ? (
									<p className="inline-flex items-center text-center text-lg font-medium">
										<CheckCircle className="text-primary mr-2 size-5" />
										You are on the waitlist
									</p>
								) : (
									<WaitlistForm
										actionLabel="Join Waitlist"
										productName={cohortProps.product.name}
										surface="cohort-page"
										knownIdentity={hasKnownWaitlistIdentity}
									/>
								)}
							</div>
						) : null}
						{!hasCohortAccess && !ALLOW_PURCHASE && teamOptionsHref ? (
							<CohortTeamLink href={teamOptionsHref}>
								{isComingSoon
									? 'Buying for a team?'
									: 'Buying for a team? Seats and invoices'}
							</CohortTeamLink>
						) : null}
						{isComingSoon || (!hasCohortAccess && ALLOW_PURCHASE) ? null : (
							<CohortIncludes
								className="border-t px-5 py-6"
								workshops={railWorkshops}
								lessonCount={lessonCount}
							/>
						)}
					</CohortSidebar>
				</div>
			</main>
		</LayoutClient>
	)
}

const DynamicResolvedCohortMetadata = async ({
	pricingDataLoader,
	...props
}: {
	cohort: Cohort
	product?: CohortPageProps['product']
	pricingDataLoader: CohortPageProps['pricingDataLoader']
}) => {
	if (!props.product) return <DynamicCohortMetadata {...props} />
	let quantityAvailable: number | undefined
	try {
		quantityAvailable = (await pricingDataLoader).quantityAvailable
	} catch {
		// Metadata failure must not fail the page; keep both schemas without an offer.
	}
	return (
		<DynamicCohortMetadata {...props} quantityAvailable={quantityAvailable} />
	)
}

const DynamicCohortMetadata = ({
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
