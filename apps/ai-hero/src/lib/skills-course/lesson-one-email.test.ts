import { expect, it } from 'vitest'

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
	const { body } = buildSkillsCourseLessonOneEmail(fields, 'not-finished')
	expect(body).toContain('Your next email will start with the skill')
	expect(body).toMatch(
		/Pick one and I will send the next lesson in a few minutes\.$/,
	)
})

it("sends the same lesson without a promise when we can't tell", () => {
	const { subject, body } = buildSkillsCourseLessonOneEmail(fields, 'unknown')
	expect(subject).toBe('Your first AI Skills lesson, sent again')
	expect(body).toContain('https://www.aihero.dev/ask/team')
	expect(body).not.toMatch(PROMISE)
	expect(body).not.toContain('finished')
})

it('sends every lesson to someone whose course has finished', () => {
	const { subject, body } = buildSkillsCourseLessonOneEmail(fields, 'finished')
	expect(subject).toBe('Every AI Skills lesson, in one place')
	expect(body).not.toMatch(PROMISE)
	expect(body).not.toContain('/ask/')
	expect(body.split('\n\n')).toEqual([
		"You asked for lesson 1 again. Your course has already finished. There are no more lesson emails to come. Here's what the lessons cover, in order. You don't need to sign in.",
		'**Lesson 1:** Install the skills with `npx skills@latest add mattpocock/skills`, then run `/setup-matt-pocock-skills` once in each repo',
		'**Lesson 2:** [/grill-with-docs](https://www.aihero.dev/grill-with-docs), to agree on the plan before your agent builds',
		'**Lesson 3:** [/prototype](https://www.aihero.dev/skills-prototype), to answer a design question with throwaway code, and [/handoff](https://www.aihero.dev/skills-handoff), to continue in a fresh session',
		'**Lesson 4:** [/to-spec](https://www.aihero.dev/skills-to-spec) and [/to-tickets](https://www.aihero.dev/skills-to-tickets), to turn the plan into small tickets',
		'**Lesson 5:** [Sandcastle](https://github.com/mattpocock/sandcastle), to run agents in a sandbox',
		'**Lesson 6:** [/code-review](https://www.aihero.dev/skills-code-review) and [/improve-codebase-architecture](https://www.aihero.dev/skills-improve-codebase-architecture), to check the work and improve the codebase',
		'**Lesson 7:** The full loop, start to finish',
		'The original emails may be in your spam or Promotions folder.',
	])
})
