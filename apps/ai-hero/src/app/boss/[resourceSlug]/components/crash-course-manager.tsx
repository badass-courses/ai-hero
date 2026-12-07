import { WORKSHOP_CTA_BUTTON } from '@/app/(content)/workshops/_components/workshop-cta-button'
import { TYPE } from '@/components/landing/type'
import { TeamInquiryForm } from '@/components/team-inquiry/team-inquiry-form'
import { CRASH_COURSE_TEAM_INVOICE_SOURCE } from '@/components/team-inquiry/team-inquiry-schema'

import { cn } from '@coursebuilder/utils/cn'

import {
	CRASH_COURSE_SLUG,
	type getCrashCourseOfferCopy,
} from './crash-course-offer'

export function CrashCourseManager({
	offer,
}: {
	offer: ReturnType<typeof getCrashCourseOfferCopy>
}) {
	const { sale, standardPrice } = offer

	return (
		<section
			aria-labelledby="manager-heading"
			className="mx-auto max-w-3xl space-y-10 px-[18px] pt-12 sm:px-8 md:pt-[52px]"
		>
			<div className="space-y-5">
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
					{(sale || standardPrice) && (
						<div>
							<dt className={TYPE.cardTitle}>Price and timing</dt>
							{sale ? (
								<dd>
									The course is {sale.price} USD per seat. For a card purchase,
									start checkout by {sale.checkoutBy}. On a company invoice,
									team orders of two or more seats are {sale.price} USD per
									seat. Send your team invoice request by {sale.checkoutBy} to
									get the {sale.price} price.
								</dd>
							) : (
								<dd>
									The standard price is {standardPrice} USD per seat. Volume
									pricing starts at five seats.
								</dd>
							)}
						</div>
					)}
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
							</a>{' '}
							with a personal or company card. After checkout, download an
							invoice with your company name and billing address from{' '}
							<a
								href="/invoices"
								className="font-medium underline underline-offset-4"
							>
								aihero.dev/invoices
							</a>{' '}
							for your expense claim.
						</dd>
					</div>
				</dl>
			</div>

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
				<a
					href={`/workshops/${CRASH_COURSE_SLUG}/for-teams`}
					className={cn(
						WORKSHOP_CTA_BUTTON,
						'focus-visible:ring-ring inline-flex h-auto min-h-[46px] items-center py-2 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2',
					)}
				>
					Get an instant team quote or invoice
				</a>
				<TeamInquiryForm
					location={`/boss/${CRASH_COURSE_SLUG}`}
					source={CRASH_COURSE_TEAM_INVOICE_SOURCE}
				/>
			</section>
		</section>
	)
}
