import { TYPE } from '@/components/landing/type'
import { TeamInquiryForm } from '@/components/team-inquiry/team-inquiry-form'
import { CRASH_COURSE_TEAM_INVOICE_SOURCE } from '@/components/team-inquiry/team-inquiry-schema'

import { cn } from '@coursebuilder/utils/cn'

export const CRASH_COURSE_SLUG = 'ai-coding-crash-course'

const offer = {
	startsAt: Date.parse('2026-12-07T00:00:00-08:00'),
	endsAt: Date.parse('2026-12-22T00:00:00-08:00'),
	standardPriceUsd: 299,
	salePriceUsd: 149,
}

type Coupon = {
	expires?: Date | string | null
	amountDiscount?: number | null
	percentageDiscount?: number | string | null
}

export function getCampaignDeadline(coupon: Coupon | null) {
	if (!coupon?.expires) return null
	const expiresAt = new Date(coupon.expires).getTime()
	const standardCents = offer.standardPriceUsd * 100
	const discountCents =
		coupon.amountDiscount && coupon.amountDiscount > 0
			? coupon.amountDiscount
			: Math.round(standardCents * Number(coupon.percentageDiscount))
	// Match the campaign coupon, not just any default discount. Allow the
	// expiry to be stored as the last second or the exclusive midnight cutoff.
	return expiresAt >= offer.endsAt - 1000 &&
		expiresAt <= offer.endsAt &&
		standardCents - discountCents === offer.salePriceUsd * 100
		? new Date(expiresAt)
		: null
}

export function CrashCourseManager({ coupon }: { coupon: Coupon | null }) {
	const deadline = getCampaignDeadline(coupon)
	const now = Date.now()
	const saleActive =
		deadline && now >= offer.startsAt && now < deadline.getTime()

	return (
		<div className="mx-auto max-w-3xl space-y-10 px-[18px] pt-12 sm:px-8 md:pt-[52px]">
			<section aria-labelledby="manager-heading" className="space-y-5">
				<h2 id="manager-heading" className={TYPE.heading}>
					For managers
				</h2>
				<dl className={cn(TYPE.body, 'space-y-5')}>
					<div>
						<dt className={TYPE.cardTitle}>Team seats</dt>
						<dd>
							Buy one seat per learner. After payment, share the team invite
							link so each learner can claim a seat on their own AI Hero
							account.
						</dd>
					</div>
					<div>
						<dt className={TYPE.cardTitle}>Price and timing</dt>
						{saleActive ? (
							<dd>
								The course is ${offer.salePriceUsd} USD per seat from Monday,
								December 7 through Monday, December 21. For a card purchase,
								start checkout by 11:59pm PT on December 21. On a company
								invoice, team orders of two or more seats are $
								{offer.salePriceUsd} USD per seat. Send your team invoice
								request by 11:59pm PT on December 21 to get the $
								{offer.salePriceUsd} price.
							</dd>
						) : (
							<dd>
								The standard price is ${offer.standardPriceUsd} USD per seat.
								Volume pricing starts at five seats.
							</dd>
						)}
					</div>
					<div>
						<dt className={TYPE.cardTitle}>Invoices and expense paperwork</dt>
						<dd>
							For two or more seats, we offer company invoices on Net 30 or
							shorter terms. You’ll have a receipt after payment for your
							expense claim.
						</dd>
					</div>
					<div>
						<dt className={TYPE.cardTitle}>Buying one seat?</dt>
						<dd>
							<a
								href="/workshops/ai-coding-crash-course"
								className="font-medium underline underline-offset-4"
							>
								Buy it on the course page
							</a>
							. You can use a company card, and the Stripe receipt serves as the
							invoice for your expense claim.
						</dd>
					</div>
				</dl>
			</section>

			<section
				aria-labelledby="invoice-heading"
				className="space-y-5 border-t pt-8"
			>
				<h2 id="invoice-heading" className={TYPE.heading}>
					Request a team invoice
				</h2>
				<p className={cn(TYPE.body, 'text-muted-foreground')}>
					For two or more seats. In the message, include your billing contact
					and any payment deadline or paperwork you need.
				</p>
				<TeamInquiryForm
					location={`/boss/${CRASH_COURSE_SLUG}`}
					source={CRASH_COURSE_TEAM_INVOICE_SOURCE}
				/>
			</section>
		</div>
	)
}
