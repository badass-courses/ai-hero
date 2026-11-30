import { z } from 'zod'

import { GOAL_ROLES } from '@/lib/subscriber-marketing/survey-interest-facts'

export const SIGNUP_SURVEY_STEP_LEASE_SECONDS = 30
export const SIGNUP_SURVEY_PATH = '/api/signup-survey'
export const SIGNUP_SURVEY_ID = 'signup-survey-inline'
export const SIGNUP_SURVEY_AVAILABILITY_TAG = 'signup-survey-availability'
export const SIGNUP_SURVEY_PLACEMENT_HEADER = 'x-aihero-signup-survey-placement'
export const SIGNUP_SURVEY_HEADER = 'x-aihero-signup-survey'
export const SIGNUP_SURVEY_COOKIE = 'aih_signup_survey'
export const signupSurveyPlacement = z.enum([
	'newsletter',
	'learn-bookend',
	'dictionary-index',
	'dictionary-entry',
	'post-closing',
	'list-closing',
	'unknown',
])
export type SignupSurveyPlacement = z.infer<typeof signupSurveyPlacement>
export const SURVEY_TEXT_LIMIT = 500

export const signupSurveyRole = z.enum(GOAL_ROLES)

const text = z.string().trim().min(1).max(SURVEY_TEXT_LIMIT)
const step = z.union([z.literal(1), z.literal(2), z.literal(3)])

export const signupSurveyEvent = z.union([
	z
		.object({ action: z.enum(['shown', 'skipped', 'dismissed']), step })
		.strict(),
	z
		.object({
			action: z.literal('answered'),
			step: z.literal(1),
			role: signupSurveyRole,
		})
		.strict(),
	z
		.object({
			action: z.literal('answered'),
			step: z.literal(1),
			role: z.literal('other'),
			text,
		})
		.strict(),
	z
		.object({
			action: z.literal('answered'),
			step: z.union([z.literal(2), z.literal(3)]),
			text,
		})
		.strict(),
])
export type SignupSurveyEvent = z.infer<typeof signupSurveyEvent>
export type SignupSurveyAnswer = Extract<
	SignupSurveyEvent,
	{ action: 'answered' }
>
export type SignupSurveyStep = z.infer<typeof step>
