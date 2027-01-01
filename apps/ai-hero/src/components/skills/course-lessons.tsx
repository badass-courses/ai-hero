import {
	COURSE_FINISHED,
	SKILLS_COURSE_LESSONS,
	type SentLesson,
} from '@/lib/skills-course/course-lessons'

import { cn } from '@coursebuilder/utils/cn'

/** One lesson's line, with its links and commands. */
function LessonLine({ number }: { number: number }) {
	return SKILLS_COURSE_LESSONS[number - 1]?.map((part, at) =>
		typeof part === 'string' ? (
			part
		) : 'command' in part ? (
			<code key={at} className="text-sm">
				{part.command}
			</code>
		) : (
			<a
				key={at}
				href={part.href}
				rel="noopener"
				className="font-medium underline underline-offset-4"
			>
				{part.label}
			</a>
		),
	)
}

export function SkillsLessonList({ compact = false }: { compact?: boolean }) {
	return (
		<ol className="divide-border border-border divide-y border-y">
			{SKILLS_COURSE_LESSONS.map((_, index) => (
				<li
					key={index}
					className={cn(
						'flex gap-4',
						compact ? 'py-2 text-sm leading-6' : 'py-4 leading-7',
					)}
				>
					<span className="text-muted-foreground w-4 shrink-0 tabular-nums">
						{index + 1}
					</span>
					<p className="min-w-0 break-words">
						<LessonLine number={index + 1} />
					</p>
				</li>
			))}
		</ol>
	)
}

/** Every lesson, for someone the course has nothing left to send. */
export function FinishedCourse({
	heading: Heading,
	compact = false,
	showOriginals = true,
}: {
	showOriginals?: boolean
	/** Leave out where the page already says it. */
	heading?: 'h2' | 'p'
	compact?: boolean
}) {
	return (
		<section
			className={cn('flex w-full flex-col', compact ? 'gap-3' : 'gap-6')}
			data-skills-course="finished"
		>
			{Heading ? (
				<Heading
					className={cn(
						'font-heading text-balance font-bold leading-tight',
						compact ? 'text-base' : 'text-2xl',
					)}
				>
					{COURSE_FINISHED.heading}
				</Heading>
			) : null}
			<p
				className={cn(
					'leading-relaxed',
					compact ? 'text-sm' : 'text-lg font-light',
				)}
			>
				{COURSE_FINISHED.intro}
			</p>
			<SkillsLessonList compact={compact} />
			{showOriginals ? (
				<p
					className={cn(
						'text-muted-foreground',
						compact ? 'text-sm' : 'text-base leading-7',
					)}
				>
					{COURSE_FINISHED.originals}
				</p>
			) : null}
		</section>
	)
}

/** For someone still in the course, about a lesson they already have. */
export function LessonAlreadySent({
	lesson: { number, at },
	running,
	staysOn,
	timeZone,
}: {
	lesson: SentLesson
	/** More lessons really are coming. */
	running: boolean
	/** The path they are on, when they just picked the other one. */
	staysOn?: SentLesson['path']
	/** Theirs, where the browser draws this. */
	timeZone?: string
}) {
	const day = new Intl.DateTimeFormat('en-US', {
		month: 'long',
		day: 'numeric',
		timeZone,
	}).format(new Date(at))
	return (
		<div className="w-full space-y-3" data-skills-course="already-sent">
			<p>
				Lesson {number} already went out on {day}.{' '}
				{"If you can't find it, look in your spam or Promotions folder."}
				{running ? ' The rest come by themselves.' : null}
				{running && staysOn
					? ` You'll keep getting the ${staysOn} lessons.`
					: null}
			</p>
			<p className="break-words">
				Lesson {number} in short: <LessonLine number={number} />.
			</p>
		</div>
	)
}
