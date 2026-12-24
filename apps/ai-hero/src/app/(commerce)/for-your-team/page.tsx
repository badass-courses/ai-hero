import type { Metadata } from 'next'
import { getCrashCourseOfferCopy } from '@/app/boss/[resourceSlug]/components/crash-course-offer'
import { ProductPageView } from '@/components/product-page-view'
import Link from 'next/link'
import { CompanyLogoGrid } from '@/components/landing/company-logo-grid'
import { HeroShader } from '@/components/landing/hero-shader'
import { BADGE_NEUTRAL, TYPE } from '@/components/landing/type'
import { PricingInline } from '@/components/pricing/pricing-inline'
import LayoutClient from '@/components/layout-client'
import { TeamInquiryForm } from '@/components/team-inquiry/team-inquiry-form'
import { TeamInvoiceForm } from '@/components/team-invoice/team-invoice-form'
import { C5TeamCheckout } from '@/components/for-teams/c5-team-checkout'
import { CcCreditNotice } from '@/components/for-teams/cc-credit-notice'
import { env } from '@/env.mjs'
import { checkoutCancelUrl } from '@/lib/checkout-cancel-url'
import { isPreviewDeployment } from '@/lib/preview-deployment.mjs'
import { AI_CODING_COHORT_SLUG } from '@/lib/campaign-landings'
import { getCachedCohort } from '@/lib/cohorts-query'
import { C5SaleCta } from '@/components/c5-sale-cta'
import { C5SaleSwitch } from '@/components/c5-sale-switch'
import { AI_CODING_CRASH_COURSE_SLUG } from '@/lib/crash-course-purchaser-tag'
import { getCachedMinimalWorkshop } from '@/lib/workshops-query'
import {
	ArrowRight,
	ArrowUpRight,
	BarChart3,
	Building2,
	CalendarOff,
	GraduationCap,
	Layers,
	PlayCircle,
	Receipt,
	User,
} from 'lucide-react'

import { cn } from '@coursebuilder/ui/utils/cn'

import { WORKSHOP_CTA_BUTTON } from '../../(content)/workshops/_components/workshop-cta-button'
import { PublicWorkshopPricing } from '../../(content)/workshops/_components/workshop-public-pricing-server'

export const revalidate = 3600
export const dynamic = 'force-static'

const TITLE = 'AI Hero for your team'
const DESCRIPTION =
	'Self-paced team seats available anytime, team progress tracking, annual organization licenses, and licensed live training partners.'

export const metadata: Metadata = {
	title: TITLE,
	description: DESCRIPTION,
	alternates: { canonical: '/for-your-team' },
	openGraph: { title: TITLE, description: DESCRIPTION },
}

/** The four facts a champion forwards to whoever signs off. */
const TEAM_FACTS = [
	{ icon: User, text: 'One license per engineer, assigned from your account' },
	{
		icon: BarChart3,
		text: 'Track seat claims and learner progress in your team dashboard',
	},
	{
		icon: Receipt,
		text: 'Pay by card or Net 30 invoice, with printable quotes for 2 to 100 seats',
	},
	{
		icon: CalendarOff,
		text: 'Buy self-paced seats anytime, with no cohort date to wait for',
	},
] as const

/**
 * Software Factories cohort id, checked for an authored `forTeamsBody` link.
 */
const NEXT_TEAM_COHORT_ID = 'cohort-xdy1m'

/** The inner pad every band shares (DESIGN rules 1 and 3). */
const INNER = 'px-[18px] py-12 sm:px-11 md:py-[52px]'

const OFFER_LINK =
	'group mt-auto inline-flex items-center gap-2 text-foreground underline-offset-4 hover:underline'

/**
 * The generic teams hub. Linked from the nav, footer, and `/courses`
 * "Bringing your team?" banner.
 *
 * Leads with always-open Crash Course and Software Factories team seats plus
 * self-serve invoicing, followed by Annual Organization Licenses, licensed live
 * training partners, the completed cohort note, and team quote intake.
 */
export default async function TeamPage() {
	const crashCourse = await getCachedMinimalWorkshop(
		AI_CODING_CRASH_COURSE_SLUG,
	)
	const crashCourseHref = crashCourse?.fields.forTeamsBody
		? `/workshops/${AI_CODING_CRASH_COURSE_SLUG}/for-teams`
		: `/workshops/${AI_CODING_CRASH_COURSE_SLUG}`
	const nextCohort = await getCachedCohort(NEXT_TEAM_COHORT_ID).catch(
		() => null,
	)
	const nextCohortTeamHref = nextCohort?.fields.forTeamsBody
		? `/cohorts/${nextCohort.fields.slug}/for-teams`
		: null

	return (
		<LayoutClient withContainer>
			<ProductPageView />
			<main className="flex min-h-screen w-full flex-col">
				<CcCreditNotice />
				<C5SaleSwitch>
					<C5SaleCta forTeams />
				</C5SaleSwitch>
				{/* Hero: the claim on the left, and on the right the four facts a
				    champion forwards to whoever signs off, as a panel on the band
				    ground so it reads as an object the page hands you. Same stripes
				    ground the workshop hero wears. */}
				<header className="relative overflow-hidden border-b">
					<div className="relative z-10 grid grid-cols-1 md:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
						<div className={cn('flex flex-col items-start', INNER)}>
							<span className={cn(TYPE.badge, BADGE_NEUTRAL, 'mb-5')}>
								For teams
							</span>
							<h1 className={cn(TYPE.title, 'max-w-[16ch] text-balance')}>
								{TITLE}
							</h1>
							<p
								className={cn(
									TYPE.lead,
									'text-foreground/80 mt-5 max-w-[58ch] text-balance',
								)}
							>
								Give your engineers a shared way to plan, build and review
								features with AI. Choose a course below or{' '}
								<Link href="#contact" className="underline underline-offset-4">
									ask about custom terms
								</Link>
								.
							</p>
						</div>
						<div className="flex items-center px-[18px] pb-12 sm:px-11 md:border-l md:py-[52px]">
							<ul
								aria-label="What your team gets"
								className="border-input flex w-full flex-col rounded-[9px] border bg-[color:var(--ah-band)] px-5 py-4"
							>
								<li className={cn(TYPE.groupLabel, 'pb-3')}>
									What your team gets
								</li>
								{TEAM_FACTS.map(({ icon: Icon, text }) => (
									<li
										key={text}
										className={cn(
											TYPE.meta,
											'flex items-center gap-3 border-t border-[color:var(--ah-line-soft)] py-3 font-normal',
										)}
									>
										<span className="border-border bg-background flex size-9 shrink-0 items-center justify-center rounded-[6px] border text-[color:var(--ah-fg-muted)]">
											<Icon className="size-4" aria-hidden="true" />
										</span>
										{text}
									</li>
								))}
							</ul>
						</div>
					</div>
					{/* The page's one colourful moment (DESIGN § color strategy): the
					    brand shader the newsletter page wears, faded into the page
					    ground so the copy stays on neutral. */}
					<div
						aria-hidden
						className="pointer-events-none absolute inset-0 z-0 select-none overflow-hidden"
					>
						<HeroShader
							className="absolute inset-0 opacity-25"
							speed={0.2}
							frequency={7.0}
							displacement={0.018}
							displacementFreq={4.5}
							mouseFollow={0.03}
							mouseInfluence={0.55}
							flowY={0.2}
							flowX={0.2}
							intensity={1.0}
							saturation={1.25}
							sharpness={0.7}
							grain={0.1}
							grainTexture={0.3}
							grainScale={0.5}
							chromaOffset={13.0}
							vignette={0}
							mouseHalo={0.15}
							posterize={0.1}
							colorDrift={0.05}
							seed={10}
						/>
						{/* Two fades: down into the page ground, and from the copy column
						    outward so the words stay on neutral and the colour sits behind
						    the panel. */}
						<div className="bg-linear-to-b to-background absolute inset-0 from-transparent via-transparent" />
						<div className="from-background via-background/70 bg-linear-to-r absolute inset-0 to-transparent" />
					</div>
				</header>

				{/* The offers, in a hairline grid (DESIGN rule 2). Each cell is
				    the same shape: what kind of thing, its name, what a team gets,
				    and the one way in. */}
				<section
					aria-label="Ways to bring AI Hero to your team"
					className="border-b"
				>
					<div className="border-border bg-border grid grid-cols-1 gap-px md:grid-cols-2">
						<article
							className={cn('bg-background flex flex-col', INNER)}
							aria-labelledby="offer-crash-course"
						>
							<span className="border-border bg-background mb-5 flex size-11 items-center justify-center rounded-lg border text-[color:var(--ah-fg-muted)]">
								<PlayCircle className="size-5" aria-hidden="true" />
							</span>
							<div className="mb-4 flex flex-wrap items-center gap-3">
								<p className={cn(TYPE.groupLabel)}>01 / Self-paced course</p>
								<span className={cn(TYPE.badge, BADGE_NEUTRAL)}>Buy today</span>
							</div>
							<h2 id="offer-crash-course" className={cn(TYPE.heading)}>
								{crashCourse?.fields.title ?? 'AI Coding Crash Course'}
							</h2>
							{/* The live per-seat price, so the card answers the first
							    question a champion has before they click. Streams from the
							    same cached pricing the workshop page uses. */}
							<PublicWorkshopPricing moduleSlug={AI_CODING_CRASH_COURSE_SLUG}>
								{(pricing) => {
									if (!pricing.allowPurchase) return null
									const { sale } = getCrashCourseOfferCopy({
										coupon: pricing.defaultCoupon ?? null,
										listPriceUsd: pricing.product?.price?.unitAmount,
									})
									return (
										<p className={cn(TYPE.meta, 'text-muted-foreground mt-3')}>
											<span className={cn(TYPE.statSm, 'text-foreground')}>
												<PricingInline
													type="discounted"
													pricingDataLoader={pricing.pricingDataLoader}
												/>
											</span>{' '}
											per seat
											{sale
												? ` through ${sale.lastDay}. Five seats cost ${sale.fiveSeats}.`
												: !pricing.defaultCoupon &&
													' · volume pricing from five seats'}
										</p>
									)
								}}
							</PublicWorkshopPricing>
							<p
								className={cn(
									TYPE.lead,
									'text-foreground/80 mt-4 max-w-[46ch]',
								)}
							>
								Buy a seat per engineer and assign them from your account.
								Everyone learns Matt’s AI Coding Loop on their own schedule,
								starting the moment you buy.
							</p>
							<div className="hidden md:block md:h-8" />
							{/* The page's one gold action: the path that needs nobody's reply. */}
							<Link
								href={crashCourseHref}
								className={cn(
									WORKSHOP_CTA_BUTTON,
									'group mt-8 inline-flex w-fit items-center gap-2 md:mt-auto',
								)}
							>
								Crash Course team seats
								<ArrowUpRight
									className="size-4 transition-transform group-hover:-translate-y-0.5 group-hover:translate-x-0.5"
									aria-hidden="true"
								/>
							</Link>
							{crashCourse?.fields.forTeamsBody && (
								<p
									className={cn(
										TYPE.meta,
										'mt-4 flex flex-wrap gap-x-5 gap-y-2',
									)}
								>
									<Link
										href="/team-quote"
										className="underline underline-offset-4"
									>
										Print a quote
									</Link>
									<Link
										href={crashCourseHref + '#invoice'}
										className="underline underline-offset-4"
									>
										Request an invoice
									</Link>
								</p>
							)}
						</article>
						<article
							id="software-factories"
							className={cn(
								'bg-background flex scroll-mt-(--nav-height) flex-col',
								INNER,
							)}
							aria-labelledby="offer-c5"
						>
							<span className="border-border bg-background mb-5 flex size-11 items-center justify-center rounded-lg border text-[color:var(--ah-fg-muted)]">
								<Layers className="size-5" aria-hidden="true" />
							</span>
							<div className="mb-4 flex flex-wrap items-center gap-3">
								<p className={cn(TYPE.groupLabel)}>
									02 / Self-paced team seats
								</p>
								<span className={cn(TYPE.badge, BADGE_NEUTRAL)}>
									Buy anytime
								</span>
							</div>
							<h2 id="offer-c5" className={cn(TYPE.heading, 'text-balance')}>
								Software Factories for Real Engineers
							</h2>
							<p className={cn(TYPE.meta, 'text-muted-foreground mt-3')}>
								$1,295 list price. Organizations can buy self-paced team seats
								anytime. Seats include all lessons, exercises, and recorded
								office hours.
							</p>
							<table
								className={cn(TYPE.meta, 'mt-6 w-full max-w-2xl text-left')}
							>
								<caption className="sr-only">
									Software Factories team pricing
								</caption>
								<thead>
									<tr className="border-b border-[color:var(--ah-line-soft)]">
										<th scope="col" className="pb-3 pr-3">
											Seats
										</th>
										<th scope="col" className="pb-3 pr-3">
											Discount
										</th>
										<th scope="col" className="pb-3">
											Per seat
										</th>
									</tr>
								</thead>
								<tbody>
									{[
										// Standard bands from the live policy (teamBands.standard). The
										// early 30/35/40/45 ladder ended 2026-11-03 08:00Z.
										['1 to 4', 'List', '$1,295.00'],
										['5 to 9', '15%', '$1,100.75'],
										['10 to 29', '25%', '$971.25'],
										['30+', '35%', '$841.75'],
									].map(([seats, discount, price]) => (
										<tr
											key={seats}
											className="border-b border-[color:var(--ah-line-soft)]"
										>
											<th scope="row" className="py-3 pr-3 font-normal">
												{seats}
											</th>
											<td className="py-3 pr-3">{discount}</td>
											<td className="py-3 font-mono">{price}</td>
										</tr>
									))}
								</tbody>
							</table>
							{/* After enrollment closes, checkout refuses card orders for
							    teams. Invoices stay open, so they take the button's place. */}
							<C5SaleSwitch
								fallback={
									<a
										href="#c5-team-invoice"
										className={cn(
											WORKSHOP_CTA_BUTTON,
											'mt-6 inline-flex w-fit items-center',
										)}
									>
										Pay by invoice
									</a>
								}
							>
								<C5TeamCheckout
									cancelUrl={checkoutCancelUrl(
										env.NEXT_PUBLIC_URL,
										'/for-your-team',
										isPreviewDeployment(),
									)}
								/>
							</C5SaleSwitch>
							<div
								className={cn(
									TYPE.meta,
									'mt-5 flex flex-wrap gap-x-6 gap-y-3',
								)}
							>
								<Link
									href="/team-quote?product=software-factories"
									className="underline underline-offset-4"
								>
									Get a printable quote
								</Link>
								<a
									href="#c5-team-invoice"
									className="underline underline-offset-4"
								>
									Need an invoice?
								</a>
								<a
									href="mailto:team@aihero.dev"
									className="underline underline-offset-4"
								>
									team@aihero.dev
								</a>
								<a href="#contact" className="underline underline-offset-4">
									Ask about custom terms
								</a>
							</div>
							<p
								className={cn(
									TYPE.meta,
									'text-muted-foreground mt-4 max-w-[65ch]',
								)}
							>
								Self-serve orders start at two seats. For a
								single employer-paid seat, email{' '}
								<a
									href="mailto:team@aihero.dev"
									className="text-foreground underline underline-offset-4"
								>
									team@aihero.dev
								</a>{' '}
								or use the contact form below.
							</p>
							<p
								className={cn(
									TYPE.meta,
									'text-muted-foreground mt-4 max-w-[65ch]',
								)}
							>
								Already bought Crash Course team seats for your organization?{' '}
								<a
									href="mailto:team@aihero.dev"
									className="text-foreground underline underline-offset-4"
								>
									Email us for a quote
								</a>
								. That credit is handled manually.
							</p>
						</article>
					</div>
				</section>

				<section
					id="c5-team-invoice"
					aria-labelledby="c5-invoice-title"
					className="scroll-mt-(--nav-height) border-b"
				>
					<div className={INNER}>
						<p className={cn(TYPE.groupLabel, 'mb-3')}>
							Software Factories · Net 30 or due on receipt
						</p>
						<h2 id="c5-invoice-title" className={cn(TYPE.heading, 'mb-6')}>
							Software Factories team invoice
						</h2>
						<TeamInvoiceForm
							productId="product-s00zs"
							location="/for-your-team#c5-team-invoice"
						/>
					</div>
				</section>

				<section
					aria-label="Organization licenses and live training partners"
					className="border-b"
				>
					<div className="border-border bg-border grid grid-cols-1 gap-px md:grid-cols-2">
						<article
							id="org-license"
							className={cn(
								'bg-background flex scroll-mt-(--nav-height) flex-col',
								INNER,
							)}
							aria-labelledby="offer-org-license"
						>
							<span className="border-border bg-background mb-5 flex size-11 items-center justify-center rounded-lg border text-[color:var(--ah-fg-muted)]">
								<Building2 className="size-5" aria-hidden="true" />
							</span>
							<div className="mb-4 flex flex-wrap items-center gap-3">
								<p className={cn(TYPE.groupLabel)}>03 / Enterprise</p>
								<span className={cn(TYPE.badge, BADGE_NEUTRAL)}>
									100+ seats · Custom quote
								</span>
							</div>
							<h2 id="offer-org-license" className={cn(TYPE.heading)}>
								Annual Organization License
							</h2>
							<p
								className={cn(
									TYPE.lead,
									'text-foreground/80 mt-4 max-w-[46ch]',
								)}
							>
								Keep your engineering org current across the full AI Hero
								catalog and upcoming releases, with team progress reporting and
								a way to share your team’s workflows to help shape upcoming
								courses. Prior team seat purchases credit toward an organization
								license upgrade.
							</p>
							<a
								href="#contact"
								className={cn(TYPE.meta, OFFER_LINK, 'mt-8 h-[46px] md:mt-auto')}
							>
								Ask about an Org License
								<ArrowRight
									className="ease-out-quart size-4 transition-transform duration-300 group-hover:translate-x-1 motion-reduce:transform-none"
									aria-hidden="true"
								/>
							</a>
						</article>
						<article
							id="live-training"
							className={cn(
								'bg-background flex scroll-mt-(--nav-height) flex-col',
								INNER,
							)}
							aria-labelledby="offer-partners"
						>
							<span className="border-border bg-background mb-5 flex size-11 items-center justify-center rounded-lg border text-[color:var(--ah-fg-muted)]">
								<GraduationCap className="size-5" aria-hidden="true" />
							</span>
							<div className="mb-4 flex flex-wrap items-center gap-3">
								<p className={cn(TYPE.groupLabel)}>04 / Live instruction</p>
								<span className={cn(TYPE.badge, BADGE_NEUTRAL)}>
									Licensed partners
								</span>
							</div>
							<h2 id="offer-partners" className={cn(TYPE.heading)}>
								Live Instructor-Led Training
							</h2>
							<p
								className={cn(
									TYPE.lead,
									'text-foreground/80 mt-4 max-w-[46ch]',
								)}
							>
								Want live workshops or a facilitated internal rollout? Our
								licensed training partners (inovex in Europe and This Dot Labs
								outside Europe) deliver AI Hero training remotely or on site.
							</p>
							<Link
								href="/training-partners"
								className={cn(TYPE.meta, OFFER_LINK, 'mt-8 h-[46px] md:mt-auto')}
							>
								Explore training partners
								<ArrowUpRight
									className="size-4 transition-transform group-hover:-translate-y-0.5 group-hover:translate-x-0.5"
									aria-hidden="true"
								/>
							</Link>
						</article>
					</div>
				</section>

				<section aria-labelledby="offer-cohort" className="border-b">
					<div
						className={cn(
							'flex flex-col justify-between gap-6 md:flex-row md:items-center',
							INNER,
							'md:py-9',
						)}
					>
						<div className="max-w-[60ch]">
							<p className={cn(TYPE.groupLabel, 'mb-2')}>
								Completed cohort · Quoted per team
							</p>
							<h2 id="offer-cohort" className={cn(TYPE.subhead)}>
								AI Coding for Real Engineers
							</h2>
							<p className={cn(TYPE.meta, 'text-muted-foreground mt-2')}>
								Self-paced lessons, exercises, and recorded office hours from
								our completed cohort on specification-driven development and
								agent workflows.
							</p>
						</div>
						<div className="flex flex-wrap items-center gap-x-6 gap-y-3">
							<Link
								href={`/cohorts/${AI_CODING_COHORT_SLUG}`}
								className={cn(
									TYPE.meta,
									'text-muted-foreground underline-offset-4 hover:underline',
								)}
							>
								What the cohort covered
							</Link>
							<a
								href="#contact"
								className={cn(
									TYPE.meta,
									'group inline-flex items-center gap-2 text-foreground underline-offset-4 hover:underline',
								)}
							>
								Get a quote for your team
								<ArrowRight
									className="ease-out-quart size-4 transition-transform duration-300 group-hover:translate-x-1 motion-reduce:transform-none"
									aria-hidden="true"
								/>
							</a>
						</div>
					</div>
				</section>

				{nextCohort && nextCohortTeamHref ? (
					<section aria-labelledby="next-cohort" className="border-b">
						<Link
							href={nextCohortTeamHref}
							className={cn(
								'hover:bg-foreground/[0.03] group flex flex-wrap items-center justify-between gap-4 transition-colors',
								INNER,
								'md:py-8',
							)}
						>
							<span className="flex flex-col gap-1">
								<span className={cn(TYPE.groupLabel)}>Next live cohort</span>
								<span id="next-cohort" className={cn(TYPE.subhead)}>
									{nextCohort.fields.title}
								</span>
							</span>
							<span className={cn(TYPE.meta, 'inline-flex items-center gap-2')}>
								Team seats and invoices
								<ArrowUpRight
									className="size-4 transition-transform group-hover:-translate-y-0.5 group-hover:translate-x-0.5"
									aria-hidden="true"
								/>
							</span>
						</Link>
					</section>
				) : null}

				<section className="border-b">
					<CompanyLogoGrid className="pt-8" />
				</section>

				<section
					id="contact"
					aria-labelledby="contact-title"
					className="scroll-mt-(--nav-height)"
				>
					<div className="grid grid-cols-1 md:grid-cols-6">
						<div className={cn('col-span-3 lg:col-span-2', INNER)}>
							<p className={cn(TYPE.groupLabel, 'mb-4')}>Team pricing</p>
							<h2 id="contact-title" className={cn(TYPE.heading)}>
								Get a quote for your team
							</h2>
							<p
								className={cn(
									TYPE.lead,
									'text-foreground/80 mt-5 max-w-[40ch]',
								)}
							>
								Tell us how many people need seats and what they want to learn.
								You can also ask about an annual license, live training, or a
								speaking or event inquiry. We will reply within a working day.
							</p>
						</div>
						<div
							className={cn(
								'col-span-3 md:border-l lg:col-span-4',
								INNER,
								// Stacked under the copy on mobile, the two pads would double up.
								'pt-0 md:pt-[52px]',
							)}
						>
							<div>
								<TeamInquiryForm
									location="/for-your-team"
									defaultIntent="self_paced_seats"
								/>
							</div>
						</div>
					</div>
				</section>
			</main>
		</LayoutClient>
	)
}
