import type { Metadata } from 'next'
import Link from 'next/link'
import { WORKSHOP_CTA_BUTTON } from '@/app/(content)/workshops/_components/workshop-cta-button'
import { TYPE } from '@/components/landing/type'
import LayoutClient from '@/components/layout-client'
import {
	INVOICE_TEXT_LIMITS,
	TEAM_INVOICE_MAX_SEATS,
	TEAM_INVOICE_MIN_SEATS,
} from '@/lib/team-invoice/schema'

import { cn } from '@coursebuilder/ui/utils/cn'

export const metadata: Metadata = {
	title: 'Get a Crash Course team quote',
	robots: { index: false, follow: false },
}

const inputStyle =
	'bg-background border-input focus-visible:ring-ring min-h-12 rounded-md border px-3 focus-visible:ring-2 focus-visible:ring-offset-2'

export default function TeamQuotePage() {
	return (
		<LayoutClient withContainer>
			<main className="min-h-[calc(100vh-var(--nav-height))] w-full">
				<section className="border-b">
					<div className="mx-auto flex max-w-xl flex-col gap-4 px-[18px] py-12 sm:px-11 md:py-[52px]">
						<Link
							className={cn(TYPE.meta, 'underline underline-offset-4')}
							href="/workshops/ai-coding-crash-course/for-teams"
						>
							Back to Crash Course for teams
						</Link>
						<h1 className={cn(TYPE.heading)}>Get a team quote</h1>
						<p className={cn(TYPE.body, 'text-muted-foreground')}>
							Make a printable quote for {TEAM_INVOICE_MIN_SEATS} to{' '}
							{TEAM_INVOICE_MAX_SEATS} AI Coding Crash Course seats. No email or
							payment needed.
						</p>
						<form
							method="post"
							action="/team-quote/print"
							className="flex flex-col gap-4"
						>
							<label
								className={cn(TYPE.meta, 'flex flex-col gap-2 font-semibold')}
							>
								Company name
								<input
									required
									name="companyName"
									maxLength={INVOICE_TEXT_LIMITS.companyName}
									autoComplete="organization"
									className={inputStyle}
								/>
							</label>
							<label
								className={cn(TYPE.meta, 'flex flex-col gap-2 font-semibold')}
							>
								Seats
								<input
									required
									name="seats"
									type="number"
									min={TEAM_INVOICE_MIN_SEATS}
									step={1}
									className={inputStyle}
								/>
							</label>
							<button
								className={cn(WORKSHOP_CTA_BUTTON, 'mt-2 self-start')}
								type="submit"
							>
								Generate quote
							</button>
						</form>
						<p className={cn(TYPE.meta, 'border-t pt-4')}>
							A quote alone doesn’t hold the price. To pay later,{' '}
							<Link
								href="/workshops/ai-coding-crash-course/for-teams#invoice"
								className="underline underline-offset-4"
							>
								request an invoice
							</Link>{' '}
							by the deadline on your quote.
						</p>
						<p className={cn(TYPE.meta, 'text-muted-foreground')}>
							<Link
								href="/workshops/ai-coding-crash-course#buy"
								className="underline underline-offset-4"
							>
								Buying one seat?
							</Link>{' '}
							Or{' '}
							<Link
								href="/workshops/ai-coding-crash-course/for-teams#contact"
								className="underline underline-offset-4"
							>
								ask about more than 100 seats
							</Link>
							.
						</p>
					</div>
				</section>
			</main>
		</LayoutClient>
	)
}
