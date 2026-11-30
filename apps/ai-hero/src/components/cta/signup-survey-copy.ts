import type { z } from 'zod'

import type { signupSurveyRole } from '@/lib/signup-survey/contract'

// Newsletter confirmation wording from #829 (691a7edaf1ec).
export const NEWSLETTER_CONFIRMATION_COPY =
	"New here? Check your inbox to confirm. Already subscribed? You're all set."

export const SIGNUP_SURVEY_COPY = {
	inboxHelp:
		'Click the link in the email to confirm. If it hasn’t arrived, check spam and other folders.',
	newsletterConfirmation: NEWSLETTER_CONFIRMATION_COPY,
	saving: 'Saving your answer…',
	progress: {
		1: 'Question 1 of 3',
		2: 'Question 2 of 3',
		3: 'Question 3 of 3',
	},
	questions: {
		1: 'What do you most want help with?',
		2: 'Why now?',
		3: 'What would that help you do?',
	},
	roles: {
		ship_first_ai_feature: 'Ship my first AI feature',
		improve_existing_codebase: 'Improve an existing codebase',
		run_agents_safely_afk: 'Run AI agents safely while I’m away',
		team_workflows: 'Build AI workflows with my team',
		ai_fundamentals_judgment: 'Learn the AI fundamentals',
	} satisfies Record<z.infer<typeof signupSurveyRole>, string>,
	other: 'Something else',
	otherPrompt: 'What else would you like help with?',
	optional: 'Optional',
	next: 'Save and continue',
	finish: 'Save answer',
	skip: 'Skip question',
	skipAll: 'Skip survey',
	thanks: 'Thanks for sharing.',
	saveFailed: 'Couldn’t save your answer. Retry or skip.',
} as const
