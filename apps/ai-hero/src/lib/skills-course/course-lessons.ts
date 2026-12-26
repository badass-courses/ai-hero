import { SKILLS_PORTABLE_INSTALL_COMMAND } from '@/lib/skills-content'

/** The course sends one of two paths. Each has seven lessons and a last email. */
export type SkillsCoursePath = 'personal' | 'team'

export type SkillsCourseLesson = {
	number: number
	title: string
	/** A command from the lesson, for one that has no page. */
	command?: string
	/** The pages the lesson links to. All of them open signed out. */
	links: readonly { label: string; href: string }[]
}

const page = (label: string, slug: string) => ({
	label,
	href: `https://www.aihero.dev/${slug}`,
})

const LINKS = [
	[page('/grill-with-docs', 'grill-with-docs')],
	[page('/prototype', 'skills-prototype'), page('/handoff', 'skills-handoff')],
	[
		page('/to-spec', 'skills-to-spec'),
		page('/to-tickets', 'skills-to-tickets'),
	],
	[{ label: 'Sandcastle', href: 'https://github.com/mattpocock/sandcastle' }],
	[
		page('/code-review', 'skills-code-review'),
		page(
			'/improve-codebase-architecture',
			'skills-improve-codebase-architecture',
		),
	],
]

/** Subject lines, as drovr sends them. Both paths share lesson 1. */
const TITLES = {
	personal: [
		'Install the skills, then pick your path',
		'Do not let the agent build from fog',
		'Some questions need a toy version',
		'Big work needs smaller handles',
		'Give your agents a safer place to work',
		'Make every agent run teach the next one',
		'Put the whole workflow together',
	],
	team: [
		'Install the skills, then pick your path',
		'Your team needs shared words before shared agents',
		"You can't standardize a workflow you haven't tried",
		'Do not hand your team a blob of AI work',
		'Let agents work without hiding the work',
		'Make the workflow easier for the next teammate',
		'Share the workflow with your teammates',
	],
} satisfies Record<SkillsCoursePath, string[]>

/** Every lesson of a path. Lessons 1 and 7 exist only as emails. */
export const skillsCourseLessons = (
	path: SkillsCoursePath,
): SkillsCourseLesson[] =>
	TITLES[path].map((title, index) => ({
		number: index + 1,
		title,
		...(index === 0 && { command: SKILLS_PORTABLE_INSTALL_COMMAND }),
		links: LINKS[index - 1] ?? [],
	}))

/**
 * What to tell someone the course has nothing left to send. `asked` is the path
 * their answer picked, which may not be the one they were sent.
 */
export function finishedCourseNotice({
	sent,
	asked,
}: {
	sent: readonly SkillsCoursePath[]
	asked: SkillsCoursePath
}) {
	if (sent.includes(asked))
		return {
			heading: "You've already been sent every lesson in this course.",
			intro:
				'Here they all are. Lessons 1 and 7 were only ever emails, so look for those two in your inbox.',
			lessons: skillsCourseLessons(asked),
		}
	return {
		heading: `The ${asked} lessons won't arrive by email.`,
		intro: `The course sends one path, and you've already been sent every lesson in the ${asked === 'team' ? 'personal' : 'team'} one. The ${asked} lessons use the same guides, and here they are.`,
		// They never got this path's emails, so leave out what is only in those.
		lessons: skillsCourseLessons(asked).filter(({ links }) => links.length > 0),
	}
}

export type FinishedCourseNotice = ReturnType<typeof finishedCourseNotice>
