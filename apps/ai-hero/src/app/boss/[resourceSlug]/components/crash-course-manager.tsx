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
				<h2
					id="manager-heading"
					className={cn(TYPE.heading, 'scroll-mt-(--nav-height)')}
				>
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
									The sale ends {sale.letterDeadline}. Each seat costs{' '}
									{sale.price} USD, or {sale.fiveSeats} for five. Request an
									invoice by then to keep the sale price even if your company
									pays later.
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
					For 2 to 100 seats,{' '}
					<a href="/team-quote" className="underline underline-offset-4">
						print a quote
					</a>{' '}
					to get approval or{' '}
					<a
						href={`/workshops/${CRASH_COURSE_SLUG}/for-teams#seats`}
						className="underline underline-offset-4"
					>
						pay by card
					</a>
					. A quote alone won’t hold the price.
				</p>
				<a
					href={`/workshops/${CRASH_COURSE_SLUG}/for-teams#invoice`}
					className={cn(
						WORKSHOP_CTA_BUTTON,
						'focus-visible:ring-ring inline-flex h-auto min-h-[46px] items-center py-2 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2',
					)}
				>
					Request an invoice for 2–100 seats
				</a>
				<h3 className={TYPE.subhead}>More than 100 seats or custom terms?</h3>
				<p className={TYPE.body}>
					Tell us who to bill and what your purchasing team needs.
				</p>
				<TeamInquiryForm
					location={`/boss/${CRASH_COURSE_SLUG}`}
					source={CRASH_COURSE_TEAM_INVOICE_SOURCE}
				/>
			</section>
		</section>
	)
}
