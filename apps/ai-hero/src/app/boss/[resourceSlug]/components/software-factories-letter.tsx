import { WORKSHOP_CTA_BUTTON } from '@/app/(content)/workshops/_components/workshop-cta-button'
import { TYPE } from '@/components/landing/type'
import LayoutClient from '@/components/layout-client'

import { cn } from '@coursebuilder/ui/utils/cn'

import BossLetterArticle from './boss-letter-article'

export const softwareFactoriesTitle =
	'A letter to your boss about Software Factories for Real Engineers'

const teamPath = '/for-your-team#software-factories'
const teamUrl = `https://www.aihero.dev${teamPath}`
const link = 'font-medium underline underline-offset-4'

export function SoftwareFactoriesLetter() {
	return (
		<LayoutClient withContainer>
			<main className="py-12 md:py-[52px]">
				<header className="mx-auto mb-10 max-w-3xl space-y-2 px-[18px] text-center">
					<h1 className={cn(TYPE.heading, 'text-balance')}>
						{softwareFactoriesTitle}
					</h1>
					<p className={TYPE.body}>
						Copy the letter for your manager. Already approved?{' '}
						<a href="#manager-heading" className={link}>
							See payment options
						</a>
						.
					</p>
				</header>
				<BossLetterArticle>
					<p>Hi,</p>
					<p>
						Could we use our training budget for team seats in Software
						Factories for Real Engineers?
					</p>
					<p>
						I’d like us to spend less time catching the same mistakes in code
						review. On our next feature, we could use the course exercises to
						break the work into small tickets and turn our review criteria into
						automated checks that run before an agent opens a pull request.
					</p>
					<p>
						We can start anytime. Each self-paced seat includes the lessons,
						exercises, and recorded office hours. Volume pricing starts at five
						seats.
					</p>
					<p>
						We can get a printable quote, pay by card, or request a Net 30
						invoice at{' '}
						<a className="break-words" href={teamUrl}>
							{teamUrl}
						</a>
						.
					</p>
				</BossLetterArticle>
				<section
					aria-labelledby="manager-heading"
					className="mx-auto max-w-3xl pt-12 md:pt-[52px]"
				>
					<div className="space-y-5 px-[18px] sm:px-8">
						<h2
							id="manager-heading"
							className={cn(TYPE.heading, 'scroll-mt-(--nav-height)')}
						>
							For managers
						</h2>
						<p className={TYPE.body}>
							Buy one seat per learner. For 2 to 100 seats, you can{' '}
							<a href="/team-quote?product=software-factories" className={link}>
								get a printable quote
							</a>{' '}
							or{' '}
							<a href="/for-your-team#c5-team-invoice" className={link}>
								request a Net 30 invoice
							</a>
							.
						</p>
						<a
							href={teamPath}
							className={cn(
								WORKSHOP_CTA_BUTTON,
								'inline-flex min-h-12 items-center',
							)}
						>
							See team pricing and pay by card
						</a>
						<p className={TYPE.body}>
							Track learner progress and download CSV reports from your{' '}
							<a href="/team" className={link}>
								team dashboard
							</a>
							.
						</p>
					</div>
				</section>
			</main>
		</LayoutClient>
	)
}
