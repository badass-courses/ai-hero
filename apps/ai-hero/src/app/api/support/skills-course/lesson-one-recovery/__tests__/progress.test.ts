import { createHmac } from 'node:crypto'

import { NextRequest } from 'next/server'
import { beforeEach, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ progress: vi.fn() }))
vi.mock('@/db', () => ({ db: {} }))
vi.mock('@/env.mjs', () => ({
	env: {
		SUPPORT_WEBHOOK_SECRET: 'secret',
		POSTMARK_API_KEY: 'key',
		NEXT_PUBLIC_SITE_TITLE: 'AI Hero',
		NEXT_PUBLIC_SUPPORT_EMAIL: 'support@example.com',
		NEXT_PUBLIC_URL: 'https://www.aihero.dev',
	},
}))
vi.mock('@/server/logger', () => ({ log: { info: vi.fn(async () => {}) } }))
vi.mock('@/server/with-skill', () => ({ withSkill: (fn: unknown) => fn }))
vi.mock('@/lib/preview-effects', () => ({
	withoutPreviewWrites: (_: string, fn: unknown) => fn,
}))
vi.mock('@/lib/skills-course/course-progress.server', () => ({
	readSkillsCourseProgress: mocks.progress,
	readCourseRunning: vi.fn(),
	readSentLesson: vi.fn(),
}))
vi.mock('@/lib/skills-course/recovery-standing.server', () => ({
	createRecoveryStandingReader: () => ({
		findContactByEmail: async () => ({
			id: 'contact_41',
			email: 'learner@example.com',
		}),
		findKitSubscriberIds: async () => ['kit_41'],
		findContactEventsByType: async (_: string, eventType: string) =>
			eventType === 'value-path.entered'
				? [
						{
							eventType,
							occurredAt: '2026-09-01T10:00:00.000Z',
							providerReference: 'value-path:ai-hero-skills-workflow',
						},
					]
				: [],
		readDrovrCourse: async () => undefined,
		readDrovrStops: async () => ({ confirmed: true, stops: [] }),
	}),
}))
vi.mock('@/lib/subscriber-marketing/drizzle-capture-repository', () => ({
	DrizzleCaptureMarketingRepository: class {
		findContactByEmail = async () => ({ id: 'contact_41' })
		findValuePathEmailSideEffectIntentsByContact = async () => [
			{
				id: 'intent_1',
				nextActionId: 'action_1',
				metadata: {
					valuePathSlug: 'ai-hero-skills-workflow',
					emailResourceId: 'ai-hero-skills-workflow.email-0',
				},
			},
		]
		findSideEffectIntentByIdempotencyKey = async () => undefined
	},
}))
vi.mock('@/lib/subscriber-marketing/value-path-answer-page', () => ({
	getValuePathAnswerPages: async () => [],
}))
vi.mock('@/lib/subscriber-marketing/value-path-email-executor', () => ({
	buildValuePathEmailPersonalization: () => ({
		passed: true,
		fields: {
			aih_value_path_answer_links_json: JSON.stringify(
				['personal', 'team', 'unsure'].map((optionValue) => ({
					optionValue,
					href: `https://example.com/${optionValue}`,
				})),
			),
		},
	}),
}))

import { POST } from '../route'

/** The preview support reads, from the route as it runs in production. */
const preview = async () => {
	const body = JSON.stringify({
		operation: 'preview',
		identity: { email: 'learner@example.com', kitSubscriberId: 'kit_41' },
		recoveryId: 'case-1',
		audit: {
			runId: 'run_1',
			conversationId: 'conversation_1',
			operatorId: 'operator_1',
			approvalReference: 'approved',
			expectedInboundId: 'inbound_1',
		},
	})
	const timestamp = Math.floor(Date.now() / 1000)
	const signature = createHmac('sha256', 'secret')
		.update(`${timestamp}.${body}`)
		.digest('hex')
	const response = await POST(
		new NextRequest('http://localhost/api/support', {
			method: 'POST',
			headers: {
				'x-support-signature': `timestamp=${timestamp},v1=${signature}`,
			},
			body,
		}),
	)
	expect(response.status).toBe(200)
	return (await response.json()).message
}

beforeEach(() => {
	vi.stubEnv('AI_HERO_VALUE_PATH_TOKEN_SECRET', 'path-secret')
})

it.each([
	['not-finished', 'send the next lesson in a few minutes', 'finished'],
	['finished', 'Your course has already finished.', 'few minutes'],
	['unknown', 'Choose your path', 'few minutes'],
])('previews the mail for someone %s', async (progress, says, not) => {
	mocks.progress.mockResolvedValue(progress)
	const { body } = await preview()
	expect(mocks.progress).toHaveBeenCalledWith('contact_41')
	expect(body).toContain(says)
	expect(body).not.toContain(not)
})
