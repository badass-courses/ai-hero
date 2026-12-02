import type { Metadata, ResolvingMetadata } from 'next'
import { metaDescription } from '@/lib/meta-description'
import { notFound } from 'next/navigation'
import LayoutClient from '@/components/layout-client'
import { DiscountCountdown } from '@/components/mdx/mdx-components'
import { DiscountDeadline } from '@/components/pricing/discount-deadline'
import { courseBuilderAdapter } from '@/db'
import { getCachedDefaultCoupon } from '@/lib/default-coupon'
import { env } from '@/env.mjs'
import { getCachedCohort } from '@/lib/cohorts-query'
import { getPage } from '@/lib/pages-query'
import { getCachedWorkshopProduct } from '@/lib/workshops-query'
import { compileMDX } from '@/utils/compile-mdx'
import { formatDiscount } from '@/utils/discount-formatter'

import BossLetterArticle from './components/boss-letter-article'
import { CrashCourseManager } from './components/crash-course-manager'
import {
	CRASH_COURSE_PRODUCT_ID,
	CRASH_COURSE_SLUG,
	getCrashCourseOfferCopy,
} from './components/crash-course-offer'

// The letter and offer must be evaluated per request at the sale boundaries.
export const dynamic = 'force-dynamic'

const GENERIC_SLUG = 'boss-letter'

async function getPageWithFallback(resourceSlug: string) {
	const productPage = await getPage(`boss-${resourceSlug}`)
	if (productPage?.fields?.body) return productPage
	return getPage(GENERIC_SLUG)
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

async function getCrashCoursePricing() {
	// Bypass the shared coupon cache so activation is visible on the next request.
	const [result, product] = await Promise.all([
		courseBuilderAdapter.getDefaultCoupon([CRASH_COURSE_PRODUCT_ID]),
		courseBuilderAdapter.getProduct(CRASH_COURSE_PRODUCT_ID, false),
	])
	const coupon = result?.defaultCoupon
	// The adapter query includes equality at expiry. Checkout's close is exclusive.
	const activeCoupon =
		coupon?.status === 1 &&
		(!coupon.expires || new Date(coupon.expires).getTime() > Date.now())
			? coupon
			: null
	return [activeCoupon, product] as const
}

export async function generateMetadata(
	props: { params: Promise<{ resourceSlug: string }> },
	parent: ResolvingMetadata,
): Promise<Metadata> {
	const params = await props.params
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
	const page = await getPageWithFallback(params.resourceSlug)

	if (!page || !page.fields?.body) {
		return notFound()
	}

	const isCrashCourse = params.resourceSlug === CRASH_COURSE_SLUG
	const [defaultCoupon, product] = isCrashCourse
		? await getCrashCoursePricing()
		: [await getDiscountData(params.resourceSlug), null]
	const offer = isCrashCourse
		? getCrashCourseOfferCopy({
				coupon: defaultCoupon,
				listPriceUsd: product?.price?.unitAmount,
			})
		: null
	const displayDeadline =
		offer?.displayDeadline ?? defaultCoupon?.expires ?? null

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
					<h1 className="font-heading w-full text-center text-3xl font-bold lg:text-4xl">
						{page.fields.title}
					</h1>
					<h2 className="font-heading text-primary w-full text-center text-lg font-medium lg:text-xl">
						Copy and paste this letter and send it to your boss.
					</h2>
				</div>
				<BossLetterArticle>{content}</BossLetterArticle>
				{offer && <CrashCourseManager offer={offer} />}
			</main>
		</LayoutClient>
	)
}
