import { SKILLS_PORTABLE_INSTALL_COMMAND } from '@/lib/skills-content'

/** Plain words, a link that opens signed out, or a command to run. */
export type LessonPart =
	| string
	| { label: string; href: string }
	| { command: string }

const guide = (label: string, slug: string) => ({
	label,
	href: `https://www.aihero.dev/${slug}`,
})

/**
 * What each lesson covers, in order. The personal and team paths use the same
 * guides, so this is right for both. Lessons 1 and 7 have no page of their own.
 */
export const SKILLS_COURSE_LESSONS: readonly (readonly LessonPart[])[] = [
	[
		'Install the skills with ',
		{ command: SKILLS_PORTABLE_INSTALL_COMMAND },
		', then run ',
		{ command: '/setup-matt-pocock-skills' },
		' once in each repo',
	],
	[
		guide('/grill-with-docs', 'grill-with-docs'),
		', to agree on the plan before your agent builds',
	],
	[
		guide('/prototype', 'skills-prototype'),
		', to answer a design question with throwaway code, and ',
		guide('/handoff', 'skills-handoff'),
		', to continue in a fresh session',
	],
	[
		guide('/to-spec', 'skills-to-spec'),
		' and ',
		guide('/to-tickets', 'skills-to-tickets'),
		', to turn the plan into small tickets',
	],
	[
		{ label: 'Sandcastle', href: 'https://github.com/mattpocock/sandcastle' },
		', to run agents in a sandbox',
	],
	[
		guide('/code-review', 'skills-code-review'),
		' and ',
		guide(
			'/improve-codebase-architecture',
			'skills-improve-codebase-architecture',
		),
		', to check the work and improve the codebase',
	],
	['The full loop, start to finish'],
]

/** For someone the course has nothing left to send, whichever path they took. */
export const COURSE_FINISHED = {
	heading: 'Your course has already finished.',
	intro:
		"There are no more lesson emails to come. Here's what the lessons cover, in order. You don't need to sign in.",
	originals: 'The original emails may be in your spam or Promotions folder.',
}

/** A lesson someone already has. Both paths share lesson 1. */
export type SentLesson = {
	number: number
	at: string
	path?: 'personal' | 'team'
}
