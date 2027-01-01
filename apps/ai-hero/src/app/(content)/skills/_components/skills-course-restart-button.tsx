'use client'

import * as React from 'react'
import {
	FinishedCourse,
	LessonAlreadySent,
} from '@/components/skills/course-lessons'
import { env } from '@/env.mjs'
import Spinner from '@/components/spinner'

import { cn } from '@coursebuilder/utils/cn'

import {
	resendSkillsCourseLessonOne,
	subscribeAgainForSkills,
} from './skills-course-restart-actions'

export type LessonOneResult =
	| {
			state:
				| 'sent'
				| 'finished'
				| 'course-ended'
				| 'error'
				| 'undeliverable'
				| 'not-identified'
				| 'standing-changed'
	  }
	| {
			state: 'unsubscribed'
			courseOnly?: boolean
			subscribe: () => void
			pending: boolean
	  }
	| { state: 'already-sent'; sentAt: string; running: boolean }

/** What the button found out. */
export function LessonOneAnswer({ result }: { result: LessonOneResult }) {
	switch (result.state) {
		case 'unsubscribed':
			return (
				<div
					className="flex w-full flex-wrap items-center gap-3 text-sm leading-relaxed"
					role="status"
				>
					<p>
						{result.courseOnly
							? 'You unsubscribed from this course, so the lessons stopped.'
							: 'You unsubscribed from our emails, so the lessons stopped.'}
					</p>
					<button
						type="button"
						disabled={result.pending}
						onClick={result.subscribe}
						className="bg-primary text-primary-foreground focus-visible:ring-ring min-h-11 cursor-pointer rounded-md px-4 font-semibold focus-visible:ring-2 disabled:opacity-60"
					>
						{result.pending ? 'Sending confirmation…' : 'Subscribe again'}
					</button>
				</div>
			)
		case 'undeliverable':
			return (
				<p className="w-full text-sm leading-relaxed" role="status">
					Our emails aren’t getting through to this address. For help, email{' '}
					<a
						className="text-primary break-all underline"
						href={`mailto:${env.NEXT_PUBLIC_SUPPORT_EMAIL}`}
					>
						{env.NEXT_PUBLIC_SUPPORT_EMAIL}
					</a>
					.
				</p>
			)
		case 'not-identified':
			return (
				<p role="status">Sign in with the email you used for the course.</p>
			)
		case 'standing-changed':
			return (
				<p role="status">
					Your subscription changed. Refresh the page to check it.
				</p>
			)
		case 'sent':
			return (
				<p className="text-primary w-full text-sm font-medium" role="status">
					Lesson one is on its way.
				</p>
			)
		case 'already-sent':
			return (
				<div className="w-full text-sm leading-relaxed" role="status">
					<LessonAlreadySent
						lesson={{ number: 1, at: result.sentAt }}
						running={result.running}
					/>
				</div>
			)
		case 'course-ended':
			return <FinishedCourse compact showOriginals={false} />
		case 'finished':
			return (
				<div className="w-full" role="status">
					<FinishedCourse heading="p" compact />
				</div>
			)
		case 'error':
			return (
				<p className="text-destructive w-full text-sm" role="alert">
					We couldn&rsquo;t look up lesson one. Please try again.
				</p>
			)
	}
}

/**
 * Its answer can be a whole list, so it sits beside the button in the parent's
 * own layout: a parent row has to wrap.
 */
export function SkillsCourseRestartButton({
	source,
	className,
}: {
	source: string
	className?: string
}) {
	const [isPending, startTransition] = React.useTransition()
	const [result, setResult] = React.useState<LessonOneResult | null>(null)

	const recover = (subscribe = false) => {
		startTransition(async () => {
			const response = await (
				subscribe ? subscribeAgainForSkills() : resendSkillsCourseLessonOne()
			).catch(() => ({ success: false, reason: 'request-failed' }) as const)
			if (response.success) {
				setResult({ state: 'sent' })
			} else if (response.reason === 'finished') {
				setResult({ state: 'finished' })
			} else if (response.reason === 'already-sent') {
				const { sentAt, running } = response
				setResult({ state: 'already-sent', sentAt, running })
			} else if (response.reason === 'confirmation-required') {
				window.location.assign(response.confirmationUrl)
			} else if (response.reason === 'unsubscribed') {
				setResult({
					state: 'unsubscribed',
					courseOnly: response.courseOnly,
					subscribe: () => recover(true),
					pending: false,
				})
			} else if (response.reason !== 'request-failed') {
				setResult({ state: response.reason })
			} else {
				setResult({ state: 'error' })
			}
		})
	}

	if (result?.state === 'unsubscribed')
		return <LessonOneAnswer result={{ ...result, pending: isPending }} />
	if (result?.state === 'undeliverable')
		return <LessonOneAnswer result={result} />

	return (
		<>
			<button
				type="button"
				data-recovery-surface={source}
				onClick={() => recover()}
				disabled={isPending || (result !== null && result.state !== 'error')}
				className={cn(
					'border-primary text-primary hover:bg-primary/10 focus-visible:ring-ring inline-flex h-11 min-w-[184px] cursor-pointer items-center justify-center rounded-[9px] border bg-transparent px-5 text-sm font-bold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-60',
					className,
				)}
			>
				{isPending ? (
					<Spinner className="size-4" />
				) : result?.state === 'sent' ? (
					'Lesson one sent'
				) : (
					"Can't find lesson one?"
				)}
			</button>
			{result ? <LessonOneAnswer result={result} /> : null}
		</>
	)
}

/** Compact completed-state bar shared by course CTA placements. */
export function SkillsCourseRecoveryBar({
	source,
	justEnrolled = false,
	className,
}: {
	source: string
	justEnrolled?: boolean
	className?: string
}) {
	return (
		<aside
			aria-label="AI Skills for Real Engineers course recovery"
			className={cn(
				'border-border bg-muted/40 flex w-full flex-col items-start gap-3 rounded-lg border px-4 py-3 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between',
				className,
			)}
		>
			<p className="text-foreground/80 text-sm leading-relaxed">
				{justEnrolled ? 'You’re' : 'Already'} enrolled in{' '}
				<strong className="text-foreground font-semibold">
					AI Skills for Real Engineers
				</strong>
				{justEnrolled ? '.' : '?'}
			</p>
			<SkillsCourseRestartButton
				source={source}
				className="h-9 min-w-0 shrink-0 rounded-md px-3 text-xs"
			/>
		</aside>
	)
}
