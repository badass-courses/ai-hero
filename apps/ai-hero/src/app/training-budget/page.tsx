import type { Metadata } from 'next'
import LayoutClient from '@/components/layout-client'
import { TYPE } from '@/components/landing/type'
import { TeamInquiryForm } from '@/components/team-inquiry/team-inquiry-form'
import { courseBuilderAdapter } from '@/db'

import { cn } from '@coursebuilder/utils/cn'

import { CopyLetter } from './copy-letter'
import { bossOffer, getBossOfferCopy } from './offer'

export const dynamic = 'force-dynamic'

export const metadata: Metadata = {
	title: 'Ask for training budget | AI Hero',
	description:
		'A letter to request training budget for the AI Coding Crash Course.',
	robots: { index: false, follow: false },
}

const sectionContent =
	'grid gap-6 px-[18px] py-12 sm:px-11 md:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)] md:gap-8 md:py-[52px]'

export default async function TrainingBudgetPage() {
	const product = await courseBuilderAdapter.getProduct(
		bossOffer.productId,
		false,
	)
	const { price, deadline } = getBossOfferCopy(product?.price?.unitAmount)

	const letter = [
		'Subject: Training budget request: AI Coding Crash Course',
		'Hi [manager name],',
		'I’d like to use my training budget for AI Hero’s AI Coding Crash Course. It’s a self-paced course on working with coding agents like Claude Code. It covers writing clear requirements, giving the agent useful context, and checking the code it produces.',
		'I’d use it on [upcoming project] and share what works with the team, starting with how we write requirements and review changes made by an agent.',
		deadline
			? `The current price is available until ${deadline}, so could we approve it before then?`
			: 'If I have training budget left this year, could I use it to get started before our next project?',
		price
			? `One seat costs ${price}. I can pay by card on the course page and submit the receipt: ${bossOffer.courseUrl}`
			: `The course page has the current price and card checkout. I can submit the receipt after purchase: ${bossOffer.courseUrl}`,
		`If we’d rather buy seats for the team on a company invoice, we can request one here: ${bossOffer.teamUrl}`,
		'Thanks, [your name]',
	]

	return (
		<LayoutClient withContainer>
			<main>
				<section className="border-b">
					<div className="space-y-4 px-[18px] py-12 sm:px-11 md:py-[52px]">
						<p className={cn(TYPE.eyebrow, 'text-muted-foreground')}>
							AI Coding Crash Course
						</p>
						<h1 className={TYPE.title}>Ask for training budget</h1>
						<p className={cn(TYPE.lead, 'text-muted-foreground max-w-[60ch]')}>
							Copy the letter, fill in the brackets, and send it to your
							manager.
						</p>
					</div>
				</section>

				<section aria-labelledby="letter-heading" className="border-b">
					<div className={sectionContent}>
						<h2 id="letter-heading" className={TYPE.heading}>
							The letter
						</h2>
						<CopyLetter paragraphs={letter} />
					</div>
				</section>

				<section aria-labelledby="manager-heading" className="border-b">
					<div className={sectionContent}>
						<h2 id="manager-heading" className={TYPE.heading}>
							For managers
						</h2>
						<dl className={cn(TYPE.body, 'space-y-5')}>
							<div>
								<dt className={TYPE.cardTitle}>Team seats</dt>
								<dd>
									Buy one seat per learner. After payment, share the team invite
									link so each learner can claim a seat on their own AI Hero
									account. Volume pricing starts at five seats.
								</dd>
							</div>
							<div>
								<dt className={TYPE.cardTitle}>
									Invoices and expense paperwork
								</dt>
								<dd>
									We offer company invoices on Net 30 or shorter terms. Ask us
									for a W-9 if your finance team needs one. You’ll have a
									receipt after payment for your expense claim.
								</dd>
							</div>
							<div>
								<dt className={TYPE.cardTitle}>How to request an invoice</dt>
								<dd>
									Use the form below. In the message, include the number of
									seats, your billing contact, and any payment deadline or
									paperwork you need.
								</dd>
							</div>
						</dl>
					</div>
				</section>

				<section aria-labelledby="invoice-heading">
					<div className={sectionContent}>
						<h2 id="invoice-heading" className={TYPE.heading}>
							Request a team invoice
						</h2>
						<TeamInquiryForm
							location="/training-budget"
							source="ai-coding-crash-course"
						/>
					</div>
				</section>
			</main>
		</LayoutClient>
	)
}
