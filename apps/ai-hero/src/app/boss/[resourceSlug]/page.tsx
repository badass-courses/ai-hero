import type { Metadata, ResolvingMetadata } from 'next'
import { metaDescription } from '@/lib/meta-description'
import { notFound } from 'next/navigation'
import { connection } from 'next/server'
import { TYPE } from '@/components/landing/type'
import LayoutClient from '@/components/layout-client'
import { DiscountCountdown } from '@/components/mdx/mdx-components'
import { DiscountDeadline } from '@/components/pricing/discount-deadline'
import { getCachedDefaultCoupon } from '@/lib/default-coupon'
import { env } from '@/env.mjs'
import { C5_COHORT_SLUG } from '@/lib/c5-pricing/products'
import { getCachedCohort } from '@/lib/cohorts-query'
import { readCrashCoursePricing } from '@/lib/crash-course-pricing'
import { getPage } from '@/lib/pages-query'
import { isPubliclyViewable } from '@/lib/public-content-visibility'
import { getCachedWorkshopProduct } from '@/lib/workshops-query'
import { compileMDX } from '@/utils/compile-mdx'
import { formatDiscount } from '@/utils/discount-formatter'
import { formatInTimeZone } from 'date-fns-tz'

import BossLetterArticle from './components/boss-letter-article'
import { CrashCourseManager } from './components/crash-course-manager'
import {
	CRASH_COURSE_SLUG,
	crashCourseSoloLetter,
	getCrashCourseOfferCopy,
} from './components/crash-course-offer'
import { SoloLetter } from './components/solo-letter'
import {
	SoftwareFactoriesLetter,
	softwareFactoriesTitle,
} from './components/software-factories-letter'

const GENERIC_SLUG = 'boss-letter'

async function getPageWithFallback(resourceSlug: string) {
	const productPage = await getPage(`boss-${resourceSlug}`)
	if (productPage?.fields?.body && isPubliclyViewable(productPage)) {
		return productPage
	}
	const genericPage = await getPage(GENERIC_SLUG)
	return isPubliclyViewable(genericPage) ? genericPage : null
}

// The letter's discount facts come from whatever product the slug names — a
// cohort or a self-paced workshop — so a letter can promise "{discount} off
// through {date}" and stay honest without editing.
async function getDiscountData(resourceSlug: string) {
	const cohort = await getCachedCohort(resourceSlug)
	const productId =
		cohort?.resourceProducts?.[0]?.product?.id ??
		(await getCachedWorkshopProduct(resourceSlug))?.id
	if (!productId) return null

	const couponResult = await getCachedDefaultCoupon([productId])
	return couponResult?.defaultCoupon ?? null
}

function bossDisplayDeadline(expires: Date | string | null | undefined) {
	if (!expires) return null
	const date = new Date(expires)
	// A Pacific midnight is the first instant after the advertised last day.
	return formatInTimeZone(date, 'America/Los_Angeles', 'HH:mm:ss.SSS') ===
		'00:00:00.000'
		? new Date(date.getTime() - 1)
		: date
}

export async function generateMetadata(
	props: { params: Promise<{ resourceSlug: string }> },
	parent: ResolvingMetadata,
): Promise<Metadata> {
	const params = await props.params
	if (params.resourceSlug === C5_COHORT_SLUG) {
		return {
			title: softwareFactoriesTitle,
			description:
				'Ask for self-paced Software Factories team seats, get a printable quote, or request a Net 30 invoice.',
		}
	}
	const page = await getPageWithFallback(params.resourceSlug)

	if (!page) {
		return parent as Metadata
	}

	return {
		title: page.fields.title,
		description: metaDescription(page.fields.description),
		openGraph: {
			title: page.fields.title,
			description: metaDescription(page.fields.description),
			images: [
				{
					url: `${env.NEXT_PUBLIC_URL}/api/og/default?title=${encodeURIComponent(page.fields.title || 'Invest in your team')}`,
				},
			],
		},
	}
}

export default async function BossPage(props: {
	params: Promise<{ resourceSlug: string }>
}) {
	const params = await props.params
	// The CMS letter describes the closed cohort. Team seats are self-paced.
	if (params.resourceSlug === C5_COHORT_SLUG) return <SoftwareFactoriesLetter />
	const page = await getPageWithFallback(params.resourceSlug)

	if (!page || !page.fields?.body) {
		return notFound()
	}

	const isCrashCourse = params.resourceSlug === CRASH_COURSE_SLUG
	// Only the Crash Course needs the dynamic, uncached pricing read.
	if (isCrashCourse) await connection()
	const [defaultCoupon, product] = isCrashCourse
		? await readCrashCoursePricing('boss.crash_course.pricing_read_failed')
		: [await getDiscountData(params.resourceSlug), null]
	const offer = isCrashCourse
		? getCrashCourseOfferCopy({
				coupon: defaultCoupon,
				listPriceUsd: product?.price?.unitAmount,
			})
		: null
	const soloLetter = offer ? crashCourseSoloLetter(offer) : null
	const displayDeadline = bossDisplayDeadline(defaultCoupon?.expires)

	const discountFormatted = defaultCoupon ? formatDiscount(defaultCoupon) : null

	const { content } = await compileMDX(
		page.fields.body || '',
		{
			HasDiscount: ({
				children,
				fallback,
			}: {
				children: React.ReactNode
				fallback?: React.ReactNode
			}) => {
				return defaultCoupon ? (
					<>{children}</>
				) : fallback ? (
					<>{fallback}</>
				) : null
			},
			DiscountAmount: () => <>{discountFormatted}</>,
			DiscountCountdown: () => {
				return defaultCoupon?.expires ? (
					<DiscountCountdown date={new Date(defaultCoupon.expires)} />
				) : null
			},
			DiscountDeadline: ({ format }: { format?: 'short' | 'long' }) => (
				<DiscountDeadline format={format} expires={displayDeadline} />
			),
		},
		{
			scope: defaultCoupon
				? {
						percentOff: parseFloat(
							(Number(defaultCoupon.percentageDiscount) * 100).toFixed(1),
						),
						discountFormatted,
					}
				: {
						percentOff: null,
						discountFormatted: null,
					},
		},
	)

	return (
		<LayoutClient withContainer>
			<main className="py-10 sm:py-16">
				<div className="mb-10 flex flex-col items-center justify-center gap-2">
					<h1 className={`${TYPE.heading} px-[18px] text-center text-balance`}>
						{page.fields.title}
					</h1>
					<h2 className={`${TYPE.body} px-[18px] text-center text-balance`}>
						{soloLetter ? (
							<>
								Copy the request for one seat or{' '}
								<a
									href="#team-letter-heading"
									className="underline underline-offset-4"
								>
									the team letter
								</a>
								. Already approved?{' '}
								<a
									href="#manager-heading"
									className="underline underline-offset-4"
								>
									See payment options
								</a>
								.
							</>
						) : (
							'Copy and paste this letter and send it to your boss.'
						)}
					</h2>
				</div>
				{soloLetter ? (
					<>
						<SoloLetter
							sale={soloLetter.sale}
							standard={soloLetter.standard}
							saleEndsAt={offer?.sale?.endsAt ?? null}
						/>
						<h3
							id="team-letter-heading"
							className={`${TYPE.subhead} mx-auto mb-4 mt-12 w-full max-w-3xl scroll-mt-(--nav-height) px-[18px]`}
						>
							Asking for your team
						</h3>
					</>
				) : null}
				<BossLetterArticle>{content}</BossLetterArticle>
				{offer && <CrashCourseManager offer={offer} />}
			</main>
		</LayoutClient>
	)
}
