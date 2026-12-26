import { COURSE_FINISHED, SKILLS_COURSE_LESSONS } from './course-lessons'
import type { SkillsCourseProgress } from './course-progress.server'

type AnswerLink = {
	optionValue?: string
	href: string
}

export const SKILLS_COURSE_LESSON_ONE_SUBJECT =
	'Your first AI Skills lesson, sent again'
export const SKILLS_COURSE_LESSON_ONE_PREVIEW =
	'Choose the AI workflow path that fits your work.'

/**
 * Lesson 1 again, or every lesson for someone who has been sent them all. The
 * next lesson is promised only to someone who will get one.
 */
export function buildSkillsCourseLessonOneEmail(
	fields: Record<string, string>,
	progress: SkillsCourseProgress,
) {
	if (progress === 'finished') return finishedCourseEmail()
	const promise = progress === 'not-finished'
	const links = parseAnswerLinks(fields.aih_value_path_answer_links_json)
	const personalUrl = answerUrl(links, 'personal')
	const teamUrl = answerUrl(links, 'team')
	const unsureUrl = answerUrl(links, 'unsure')

	return {
		subject: SKILLS_COURSE_LESSON_ONE_SUBJECT,
		preview: SKILLS_COURSE_LESSON_ONE_PREVIEW,
		body: `Agents work best when you are not just collecting prompts.

Prompts are disposable. Workflows are reusable.

That is what skills give you: a way to teach your agent how you want work done, then reuse that instruction again and again.

This email course gives you a repeatable workflow for working with agents, not a pile of one-off prompts.

Choose the path that best fits what you are trying to do.${
			promise
				? ' Your next email will start with the skill and practice step that matches your goal.'
				: ''
		}

**Choose your path:**

[My Own AI Agent Workflows](${personalUrl})

[Team Agent Workflows](${teamUrl})

[Help me choose the right workflow.](${unsureUrl})${
			promise
				? '\n\nPick one and I will send the next lesson in a few minutes.'
				: ''
		}`,
	}
}

function finishedCourseEmail() {
	const lessons = SKILLS_COURSE_LESSONS.map(
		(parts, index) =>
			`**Lesson ${index + 1}:** ${parts
				.map((part) =>
					typeof part === 'string'
						? part
						: 'command' in part
							? `\`${part.command}\``
							: `[${part.label}](${part.href})`,
				)
				.join('')}`,
	)
	return {
		subject: 'Every AI Skills lesson, in one place',
		preview: 'You asked for lesson 1 again. Here is the whole course.',
		body: [
			`You asked for lesson 1 again. ${COURSE_FINISHED.heading} ${COURSE_FINISHED.intro}`,
			...lessons,
			COURSE_FINISHED.originals,
		].join('\n\n'),
	}
}

function parseAnswerLinks(value?: string): AnswerLink[] {
	if (!value) throw new Error('Course recovery links are missing')
	const parsed: unknown = JSON.parse(value)
	if (!Array.isArray(parsed)) {
		throw new Error('Course recovery links are invalid')
	}
	return parsed.filter((link): link is AnswerLink =>
		Boolean(
			link &&
				typeof link === 'object' &&
				'href' in link &&
				typeof link.href === 'string' &&
				(!('optionValue' in link) ||
					typeof link.optionValue === 'undefined' ||
					typeof link.optionValue === 'string'),
		),
	)
}

function answerUrl(links: AnswerLink[], optionValue: string) {
	const href = links.find((link) => link.optionValue === optionValue)?.href
	if (!href) throw new Error(`Course recovery link is missing: ${optionValue}`)
	return href
}
