import * as React from 'react'
import { PurchaseAnchor } from '@/components/for-teams/purchase-anchor'
import { Suspense } from 'react'
import type { Metadata, ResolvingMetadata } from 'next'
import { notFound } from 'next/navigation'
import { EditWorkshopButton } from '@/app/(content)/workshops/_components/edit-workshop-button'
import {
	WorkshopAccessBoundary,
	WorkshopSidebarAccessBoundary,
} from '@/app/(content)/workshops/_components/workshop-access-boundary'
import { LessonDeniedNotice } from '@/app/(content)/workshops/_components/lesson-denied-notice'
import { WorkshopResourceList } from '@/app/(content)/workshops/_components/workshop-resource-list'
import { TeamWelcomeVideo } from '@/app/(content)/workshops/_components/team-welcome-video'
import { WorkshopActionsBar } from '@/app/(content)/workshops/_components/workshop-user-actions'
import { workshopAwardsCertificate } from '@/lib/workshops'
import { Contributor } from '@/components/contributor'
import { EvergreenClaimPanel } from '@/components/evergreen-claim-panel'
import { DiscountDeadline } from '@/components/pricing/discount-deadline'
import { PricingInline } from '@/components/pricing/pricing-inline'
import { TYPE } from '@/components/landing/type'
import LayoutClient from '@/components/layout-client'
import config from '@/config'
import { env } from '@/env.mjs'
import {
	flattenNavigationResources,
	getFirstResourceSlug,
	isCompletionTrackedResource,
} from '@/lib/content-navigation'
import {
	getCachedMinimalWorkshop,
	getCachedWorkshopNavigation,
	getCachedWorkshopProduct,
} from '@/lib/workshops-query'
import { compileMDX } from '@/utils/compile-mdx'
import { Markdown as ReactMarkdown } from '@/components/markdown'
import { toClientProduct } from '@/lib/cohort-client-shape'
import { buildCourseSchema } from '@/lib/course-schema'
import type { Product } from '@coursebuilder/core/schemas'
import { metaDescription } from '@/lib/meta-description'
import { StructuredDataScript } from '@/lib/structured-data'

import { Skeleton } from '@coursebuilder/ui'
import { cn } from '@coursebuilder/ui/utils/cn'

import WorkshopBreadcrumb from '../_components/workshop-breadcrumb'
import { WorkshopEvergreenOfferEndedNotice } from '../_components/workshop-evergreen-offer-ended-notice'
import WorkshopImage from '../_components/workshop-image'
import {
	WorkshopInlineBuyButton,
	WorkshopPricingClient,
	WorkshopPricingFallback,
} from '../_components/workshop-pricing'
import { PublicWorkshopPricing } from '../_components/workshop-public-pricing-server'
import { WorkshopDraftBanner } from '../_components/workshop-draft-banner'
import { C5SaleCta } from '@/components/c5-sale-cta'
import { C5SaleSwitch } from '@/components/c5-sale-switch'
import { WorkshopSaleGate } from '../_components/workshop-sale-gate'

import { WorkshopInterestCta } from '../_components/workshop-interest-cta'
import { WorkshopNotifyButton } from '../_components/workshop-notify-button'
import { WorkshopSidebar } from '../_components/workshop-sidebar'
import { Certificate } from '../../_components/module-certificate-container'
import {
	isWithheldFromPublicRoute,
	publicRouteRobots,
} from '@/lib/public-content-visibility'

type Props = {
	params: Promise<{ module: string }>
}

export const revalidate = 3600
export const dynamicParams = true
export const dynamic = 'force-static'

export async function generateStaticParams() {
	// Build no workshop inventory here. The first request creates the ISR entry.
	// This avoids a build-time fan-out that can itself overwhelm the content
	// database during an active crawl.
	return []
}

export async function generateMetadata(
	props: Props,
	parent: ResolvingMetadata,
): Promise<Metadata> {
	const params = await props.params
	const workshop = await getCachedMinimalWorkshop(params.module)

	if (!workshop || isWithheldFromPublicRoute(workshop.fields)) {
		return parent as Metadata
	}

	return {
		robots: publicRouteRobots(workshop.fields),
		title: workshop.fields?.title,
		description: metaDescription(workshop.fields?.description),
		alternates: {
			canonical: `/workshops/${params.module}`,
		},
		openGraph: {
			images: [
				{
					// The cover art IS the share card — it already carries the title
					// and the "build production-grade software" framing. The generated
					// title card is only the fallback for workshops without art.
					url:
						workshop.fields?.coverImage?.url ||
						`${env.NEXT_PUBLIC_URL}/api/og/default?title=${workshop.fields?.title}`,
				},
			],
		},
	}
}

export default async function ModulePage(props: Props) {
	const params = await props.params
	const workshop = await getCachedMinimalWorkshop(params.module)

	if (!workshop || isWithheldFromPublicRoute(workshop.fields)) {
		notFound()
	}

	// Pre-launch: a not-yet-published workshop we expose as an interest-capture
	// landing page (Matt drives traffic here to get people on the list).
	const isPreLaunch = workshop.fields?.state !== 'published'
	const navigation = await getCachedWorkshopNavigation(params.module)
	const hasContent = Boolean(getFirstResourceSlug(navigation))

	// Facts for the sidebar list's header (prototype: "27 lessons · 5 sections").
	const trackedLessonCount = flattenNavigationResources(navigation).filter(
		isCompletionTrackedResource,
	).length
	const sectionCount =
		navigation?.resources?.filter((row) => row.resource.type === 'section')
			.length ?? 0

	// Raised header over the content list when the sidebar IS the content list
	// (purchased / no-product): names the thing the list belongs to, in the
	// column the reader is scanning. The list itself is hidden on mobile there,
	// so the header hides with it.
	const SidebarListHeader = () => (
		<div className="bg-card hidden flex-col gap-0.5 border-b px-4 py-3.5 md:flex">
			<span className={cn(TYPE.meta, 'font-semibold')}>
				{workshop.fields?.title}
			</span>
			<span className={cn(TYPE.metaMark)}>
				{trackedLessonCount} lessons
				{sectionCount > 0 ? ` · ${sectionCount} sections` : ''}
			</span>
		</div>
	)

	const product = await getCachedWorkshopProduct(params.module)
	const hasSelfPacedProduct = product?.type === 'self-paced'
	// The team page exists only when its body does (it 404s otherwise), so the
	// card and the mobile bar offer it on the same condition.
	const teamOptionsHref = workshop.fields.forTeamsBody
		? `/workshops/${params.module}/for-teams`
		: undefined
	const shouldShowPricingSidebar = hasSelfPacedProduct || isPreLaunch
	const metadataWithoutOffers = (
		<WorkshopMetadata
			title={workshop.fields?.title || ''}
			description={workshop.fields?.description || ''}
			imageUrl={workshop.fields?.coverImage?.url}
			slug={params.module}
		/>
	)
	const bodySource = workshop.fields.body || ''
	// The body placing the curriculum itself replaces the auto-appended list.
	// Code fences/inline code are stripped first so a body that merely *shows*
	// the tag in an example doesn't suppress the real list, and the tag must
	// close or take props so `<WorkshopContentListFoo>` doesn't match.
	const bodyHasInlineContentList = /<WorkshopContentList[\s/>]/.test(
		bodySource.replace(/```[\s\S]*?```|`[^`\n]*`/g, ''),
	)
	const { content: body } = await compileMDX(bodySource, {
		// A welcome video for ONE organization, keyed by resource id. Safe on a
		// `force-static` page because the tag carries no playback id: the client
		// component asks `/api/restricted-videos/:id`, which reads the viewer's
		// session, and renders nothing for everybody else.
		TeamWelcomeVideo: ({
			resourceId,
			title,
		}: {
			resourceId: string
			title?: string
		}) => <TeamWelcomeVideo resourceId={resourceId} title={title} />,
		// Dynamic commerce copy: same vocabulary as the cohort page
		// (content/cohort-copy.mdx). All render from the cached public pricing
		// props, so they stay correct on the static page: PricingInline shows
		// live prices, HasDiscount gates sale copy on an active default coupon,
		// DiscountDeadline names the sale's last day in Pacific time.
		PricingInline: ({ type }: { type: 'original' | 'discounted' }) => (
			<PublicWorkshopPricing moduleSlug={params.module}>
				{(workshopProps) => (
					<PricingInline
						type={type}
						pricingDataLoader={workshopProps.pricingDataLoader}
					/>
				)}
			</PublicWorkshopPricing>
		),
		DiscountDeadline: ({ format }: { format?: 'short' | 'long' }) => (
			<PublicWorkshopPricing moduleSlug={params.module}>
				{(workshopProps) => (
					<DiscountDeadline
						format={format}
						expires={workshopProps.defaultCoupon?.expires ?? null}
					/>
				)}
			</PublicWorkshopPricing>
		),
		HasDiscount: ({
			children,
			fallback,
		}: {
			children: React.ReactNode
			fallback?: React.ReactNode
		}) => (
			<PublicWorkshopPricing moduleSlug={params.module}>
				{(workshopProps) =>
					workshopProps.defaultCoupon ? (
						<>{children}</>
					) : (
						<>{fallback ?? null}</>
					)
				}
			</PublicWorkshopPricing>
		),
		// Inline curriculum: the same styled sections/lessons list the page
		// appends under the body in the buy state, but placed exactly where the
		// copy calls for it. When the body uses it, the auto-appended copy below
		// the article is suppressed so the list appears once.
		WorkshopContentList: () =>
			hasContent ? (
				<div className="not-prose border-border my-8 max-w-4xl overflow-hidden rounded-md border">
					<WorkshopResourceList
						isCollapsible={false}
						defaultAllClosed
						className="border-r-0! [&_button]:rounded-none! [&_button]:bg-card! [&_button]:hover:text-primary [&_button]:hover:bg-card w-full max-w-none [&_button]:cursor-pointer [&_ol>li]:last-of-type:[&_button]:border-b-0"
						withHeader={false}
						maxHeight="h-auto"
						wrapperClassName="overflow-hidden pb-0"
					/>
				</div>
			) : null,
		EnrollNow: (props) => (
			<PublicWorkshopPricing moduleSlug={params.module}>
				{(workshopProps) => {
					// allowPurchase forces the buy state; a pre-launch workshop instead
					// points at the sidebar interest-capture form.
					if (workshopProps.allowPurchase) {
						return (
							<WorkshopAccessBoundary
								member={null}
								anonymousWithoutCta={null}
								anonymous={
									<React.Suspense fallback={null}>
										<WorkshopInlineBuyButton
											resource={workshop}
											pricingDataLoader={workshopProps.pricingDataLoader}
											pricingProps={workshopProps as any}
											centered={false}
											resourceType="workshop"
											pricingOptions={{
												withTitle: false,
												withImage: false,
											}}
										/>
									</React.Suspense>
								}
							/>
						)
					}
					if (isPreLaunch) {
						return <WorkshopNotifyButton workshopSlug={params.module} />
					}
					return null
				}}
			</PublicWorkshopPricing>
		),
	})

	// The no-pricing sidebar is the content list either way; `purchased` only
	// changes the mobile bar's offer (Continue instead of nothing).
	const listSidebar = (purchased: boolean) => (
		<WorkshopSidebar workshop={workshop} purchased={purchased}>
			<SidebarListHeader />
			<WorkshopResourceList
				isCollapsible={false}
				className="border-r-0! w-full max-w-none"
				withHeader={false}
				maxHeight="h-auto"
				wrapperClassName="overflow-hidden pb-0"
			/>
		</WorkshopSidebar>
	)

	return (
		<LayoutClient withContainer>
			{params.module === 'ai-coding-crash-course' &&
				product?.id === 'product-ma254' && (
					<>
						{/* An expired offer link says so instead of a silent full price. */}
						<React.Suspense fallback={null}>
							<WorkshopEvergreenOfferEndedNotice
								endpoint="/api/evergreen/offer-status"
								productId={product.id}
							/>
						</React.Suspense>
						<EvergreenClaimPanel
							pilotOnly
							endpoint="/api/evergreen/claim"
							productPath="/workshops/ai-coding-crash-course"
						/>
					</>
				)}
			<main className="flex min-h-screen w-full flex-col">
				<LessonDeniedNotice />
				<WorkshopSaleGate>
					<C5SaleSwitch>
						<C5SaleCta />
					</C5SaleSwitch>
				</WorkshopSaleGate>
				{isPreLaunch && (
					<React.Suspense fallback={null}>
						<WorkshopDraftBanner
							state={workshop.fields?.state}
							type={workshop.type}
						/>
					</React.Suspense>
				)}
				{!shouldShowPricingSidebar ? metadataWithoutOffers : null}
				{/* The cover bleeds to the container's top, right and bottom edges,
				    square-cornered, on the same six-column rhythm as the body below —
				    its left edge continues the sidebar's hairline. The text column
				    keeps the page's padding and vertical centering. */}
				<header className="relative flex items-center justify-center overflow-hidden">
					<div className="relative z-10 mx-auto flex h-full w-full flex-col-reverse items-center gap-5 md:grid md:grid-cols-6 md:items-stretch md:gap-0">
						<div className="col-span-4 flex w-full shrink-0 flex-col items-center px-5 pb-10 md:items-start md:justify-center md:px-8 md:py-10 lg:px-10">
							<WorkshopBreadcrumb />
							<h1 className="w-full text-center text-3xl font-bold tracking-tight sm:text-4xl md:text-left lg:text-5xl dark:text-white">
								{workshop.fields?.title}
							</h1>
							{workshop.fields?.description && (
								<ReactMarkdown
									className={cn(
										'mt-4 text-balance text-center leading-tight sm:text-lg md:text-left lg:text-xl',
									)}
									components={{
										p: ({ children }) => (
											<h2 className="font-normal">{children}</h2>
										),
									}}
								>
									{workshop.fields?.description}
								</ReactMarkdown>
							)}
							<div className="mt-5 flex items-center gap-2 sm:mt-10">
								<Contributor />
							</div>
							{!isPreLaunch &&
								params.module === 'ai-coding-crash-course' &&
								product?.id === 'product-ma254' && (
									<nav
										aria-label="Crash Course options"
										className={cn(
											TYPE.meta,
											'mt-5 flex flex-wrap justify-center gap-x-5 gap-y-3 md:justify-start',
										)}
									>
										<a
											href="/workshops/ai-coding-crash-course/the-grill-execute-clear-loop-fac85414"
											className="underline underline-offset-4"
										>
											Watch a free lesson
										</a>
										<a
											href="/boss/ai-coding-crash-course"
											className="underline underline-offset-4"
										>
											Ask your manager
										</a>
										{teamOptionsHref && (
											<a
												href={teamOptionsHref}
												className="underline underline-offset-4"
											>
												Team pricing
											</a>
										)}
									</nav>
								)}
						</div>
						<div className="relative col-span-2 w-full">
							{workshop.fields?.coverImage?.url && (
								<WorkshopImage imageUrl={workshop.fields.coverImage.url} />
							)}
						</div>
					</div>
					<div className={cn('absolute right-0 top-0 z-0 w-full', {})}>
						<div
							className="bg-stripes opacity-8! h-[320px] w-full"
							aria-hidden="true"
						/>
						<div
							className="to-background via-background bg-linear-to-bl absolute left-0 top-0 z-10 h-full w-full from-transparent"
							aria-hidden="true"
						/>
					</div>
					<Suspense fallback={null}>
						<EditWorkshopButton
							className="absolute right-5 top-5 z-10"
							moduleType="workshop"
							moduleSlug={params.module}
							product={product ? toClientProduct(product) : null}
						/>
					</Suspense>
				</header>

				<>
					<div className="mx-auto flex w-full grow grid-cols-6 flex-col border-t md:grid">
						<div className="col-span-4 flex flex-col border-b md:border-b-0">
							<Suspense fallback={null}>
								<WorkshopActionsBar
									workshop={workshop}
									moduleSlug={params.module}
									productType={product?.type}
								/>
							</Suspense>
							<div className="pt-10">
								{/* Synced workshops can arrive without a body. Render nothing
								    rather than a "No description found." message. */}
								{workshop.fields?.body ? (
									<article className="prose dark:prose-invert sm:prose-lg lg:prose-lg prose-p:max-w-4xl prose-headings:max-w-4xl prose-ul:max-w-4xl prose-table:max-w-4xl prose-pre:max-w-4xl **:data-pre:max-w-4xl max-w-none px-5 pb-10 sm:px-8 lg:px-10">
										{body}
									</article>
								) : null}
								{hasSelfPacedProduct &&
									hasContent &&
									!bodyHasInlineContentList && (
										<div className="">
											<hr className="border-border mb-6 mt-8 w-full" />
											<h3
												className={cn(
													TYPE.subhead,
													'mb-3 mt-5 px-5 sm:px-8 lg:px-10',
												)}
											>
												Content
											</h3>
											<WorkshopResourceList
												isCollapsible={false}
												className="border-r-0! [&_button]:rounded-none! [&_button]:bg-card! [&_button]:hover:text-primary [&_button]:hover:bg-card w-full max-w-none [&_button]:cursor-pointer [&_ol>li]:last-of-type:[&_button]:border-b-0"
												withHeader={false}
												maxHeight="h-auto"
												wrapperClassName="overflow-hidden pb-0 border-t border-border"
											/>
										</div>
									)}
							</div>
						</div>
						<div className="bg-background relative z-20 col-span-2 flex h-full flex-col md:border-l">
							{shouldShowPricingSidebar ? (
								<React.Suspense
									fallback={
										<>
											{metadataWithoutOffers}
											<div className="bg-background relative z-10 flex w-full flex-col gap-2 p-5 pb-16">
												<Skeleton className="bg-accent h-10 w-full" />
												<Skeleton className="bg-accent h-10 w-full" />
												<Skeleton className="bg-accent h-10 w-full" />
												<Skeleton className="bg-accent h-10 w-full" />
											</div>
										</>
									}
								>
									<PublicWorkshopPricing
										moduleSlug={params.module}
										structuredData={(pricingProps) => (
											<WorkshopMetadata
												title={workshop.fields?.title || ''}
												description={workshop.fields?.description || ''}
												imageUrl={workshop.fields?.coverImage?.url}
												slug={params.module}
												product={isPreLaunch ? undefined : pricingProps.product}
												quantityAvailable={pricingProps.quantityAvailable}
											/>
										)}
									>
										{(pricingProps) => {
											// allowPurchase always forces the buy state; otherwise a
											// pre-launch workshop shows the interest-capture form.
											const showInterestCapture =
												isPreLaunch && !pricingProps.allowPurchase
											const memberSidebar = (
												<WorkshopSidebar workshop={workshop} purchased>
													<SidebarListHeader />
													<WorkshopResourceList
														isCollapsible={false}
														className="border-r-0! w-full max-w-none"
														withHeader={false}
														maxHeight="h-auto"
														wrapperClassName="overflow-hidden pb-0 hidden md:block"
													/>
													{workshopAwardsCertificate(workshop.fields) && (
														<div className="p-3">
															<Certificate resourceSlugOrId={params.module} />
														</div>
													)}
												</WorkshopSidebar>
											)
											const pricingWidget = (
												<React.Suspense
													fallback={
														<WorkshopPricingFallback
															className="bg-card"
															{...pricingProps}
														/>
													}
												>
													<WorkshopPricingClient
														className="bg-card"
														teamOptionsHref={teamOptionsHref}
														{...pricingProps}
													/>
												</React.Suspense>
											)
											const anonymousSidebar = pricingProps.product ? (
												<WorkshopSidebar
													pricingProps={pricingProps}
													workshop={workshop}
													interestCapture={showInterestCapture}
													teamOptionsHref={teamOptionsHref}
												>
													{pricingProps.allowPurchase &&
														product?.id === 'product-ma254' && (
															<PurchaseAnchor page="course" />
														)}
													{pricingProps.allowPurchase ? (
														pricingWidget
													) : showInterestCapture ? (
														<WorkshopInterestCta
															workshopSlug={params.module}
															workshopTitle={workshop.fields?.title}
														/>
													) : (
														<>
															<SidebarListHeader />
															<WorkshopResourceList
																isCollapsible={false}
																className="border-r-0! w-full max-w-none"
																withHeader={false}
																maxHeight="h-auto"
																wrapperClassName="overflow-hidden pb-0"
															/>
														</>
													)}
												</WorkshopSidebar>
											) : showInterestCapture ? (
												<WorkshopSidebar
													workshop={workshop}
													pricingProps={pricingProps}
													interestCapture
												>
													<WorkshopInterestCta
														workshopSlug={params.module}
														workshopTitle={workshop.fields?.title}
													/>
												</WorkshopSidebar>
											) : (
												<WorkshopResourceList
													isCollapsible={false}
													className="border-r-0! w-full max-w-none"
													withHeader={false}
													maxHeight="h-auto"
													wrapperClassName="overflow-hidden pb-0"
												/>
											)
											// The resource list with no buy or notify ask, desktop or
											// mobile bar: what a viewer sees until we know they don't own it.
											const sidebarWithoutCta = listSidebar(false)
											const forcedPurchaseSidebar = pricingProps.product ? (
												<WorkshopSidebar
													pricingProps={{
														...pricingProps,
														allowPurchase: true,
													}}
													workshop={workshop}
												>
													<React.Suspense
														fallback={
															<WorkshopPricingFallback
																className="bg-card"
																searchParams={{ allowPurchase: 'true' }}
																{...pricingProps}
															/>
														}
													>
														<WorkshopPricingClient
															className="bg-card"
															{...pricingProps}
														/>
													</React.Suspense>
												</WorkshopSidebar>
											) : (
												anonymousSidebar
											)

											return (
												<React.Suspense
													fallback={
														<WorkshopAccessBoundary
															anonymous={anonymousSidebar}
															anonymousWithoutCta={sidebarWithoutCta}
															member={memberSidebar}
															showErrorNote
														/>
													}
												>
													<WorkshopSidebarAccessBoundary
														anonymous={anonymousSidebar}
														anonymousWithoutCta={sidebarWithoutCta}
														member={memberSidebar}
														forcedPurchase={forcedPurchaseSidebar}
													/>
												</React.Suspense>
											)
										}}
									</PublicWorkshopPricing>
								</React.Suspense>
							) : (
								<WorkshopAccessBoundary
									anonymous={listSidebar(false)}
									anonymousWithoutCta={listSidebar(false)}
									member={listSidebar(true)}
									showErrorNote
								/>
							)}
						</div>
					</div>
					{/* The bar again at the end of the read — same object, so a reader
					    who finished the argument doesn't scroll back up to act on it. */}
					{!isPreLaunch && workshop?.fields?.body && (
						<Suspense fallback={null}>
							<WorkshopActionsBar
								workshop={workshop}
								moduleSlug={params.module}
								productType={product?.type}
								variant="bottom"
							/>
						</Suspense>
					)}
				</>
			</main>
		</LayoutClient>
	)
}

const WorkshopMetadata = ({
	title,
	description,
	imageUrl,
	slug,
	product,
	quantityAvailable,
}: {
	title: string
	description: string
	imageUrl?: string
	slug: string
	product?: Product
	quantityAvailable?: number
}) => {
	const jsonLd = {
		...buildCourseSchema({
			title,
			description,
			url: new URL(`/workshops/${slug}`, config.siteUrl).href,
			product,
			quantityAvailable,
		}),
		creator: { '@type': 'Person' as const, name: config.author },
		...(imageUrl ? { thumbnailUrl: imageUrl } : {}),
	}
	return <StructuredDataScript id="course-jsonld" data={jsonLd} />
}
