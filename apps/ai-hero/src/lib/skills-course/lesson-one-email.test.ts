import { expect, it } from 'vitest'

import { skillsCourseLessons } from './course-lessons'
import { buildSkillsCourseLessonOneEmail } from './lesson-one-email'

const fields = {
	aih_value_path_answer_links_json: JSON.stringify(
		['personal', 'team', 'unsure'].map((optionValue) => ({
			optionValue,
			href: `https://www.aihero.dev/ask/${optionValue}`,
		})),
	),
}
const PROMISE = /next (lesson|email)|few minutes/i

it('promises the next lesson to someone still in the course', () => {
	const { body } = buildSkillsCourseLessonOneEmail(fields, {
		status: 'not-finished',
	})
	expect(body).toContain('Your next email will start with the skill')
	expect(body).toMatch(
		/Pick one and I will send the next lesson in a few minutes\.$/,
	)
})

it("sends the same lesson without a promise when we can't tell", () => {
	const { subject, body } = buildSkillsCourseLessonOneEmail(fields, {
		status: 'unknown',
	})
	expect(subject).toBe('Your first AI Skills lesson, sent again')
	expect(body).toContain('https://www.aihero.dev/ask/team')
	expect(body).not.toMatch(PROMISE)
	expect(body).not.toContain('already')
})

it.each([
	[['personal'] as const, 'personal' as const],
	[['team'] as const, 'team' as const],
	[['personal', 'team'] as const, 'personal' as const],
])('lists every lesson for someone sent %s', (sent, path) => {
	const { subject, body } = buildSkillsCourseLessonOneEmail(fields, {
		status: 'finished',
		sent: [...sent],
	})
	expect(subject).toBe('Every AI Skills lesson, in one place')
	expect(body).toContain("You've already been sent every lesson")
	expect(body).not.toMatch(PROMISE)
	expect(body).not.toContain('/ask/')
	const lessons = skillsCourseLessons(path)
	expect(lessons).toHaveLength(7)
	for (const { number, title, links } of lessons) {
		expect(body).toContain(`**${number}. ${title}**`)
		for (const { label, href } of links)
			expect(body).toContain(`[${label}](${href})`)
	}
	expect(body).toContain('npx skills@latest add mattpocock/skills')
})
