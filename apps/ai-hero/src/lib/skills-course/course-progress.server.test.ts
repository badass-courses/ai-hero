import { beforeEach, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ delivery: vi.fn(), emails: vi.fn() }))
vi.mock('@/db', () => ({ db: {} }))
vi.mock('@/lib/subscriber-marketing/drovr-email-delivery', () => ({
	readDrovrEmailDelivery: mocks.delivery,
}))
vi.mock('@/lib/subscriber-marketing/drovr-shadow-emitter', () => ({
	DROVR_AUTHORITY_TENANT_ID: 'org-aihero',
	drovrApiKeyForTenant: () => 'key',
}))
vi.mock('@/lib/subscriber-marketing/drizzle-capture-repository', () => ({
	DrizzleCaptureMarketingRepository: class {
		findValuePathEmailSideEffectIntentsByContact = mocks.emails
	},
}))

import { readSkillsCourseProgress } from './course-progress.server'

const PERSONAL = 'ai-hero-skills-workflow.email-7'
const TEAM = 'ai-hero-skills-team-workflow.team-email-7'

/** What drovr says about the last email of each path. `null` is no answer. */
const drovrSays = (personal: string | null, team: string | null) =>
	mocks.delivery.mockImplementation(async ({ email }) => {
		const status = { [PERSONAL]: personal, [TEAM]: team }[email as string]
		return status
			? { ok: true, delivery: { status } }
			: { ok: false, reason: 'drovr answered 503' }
	})
const ourRecord = (emailResourceId: string, more = {}) => ({
	status: 'completed',
	completedAt: '2026-07-01T00:00:00.000Z',
	metadata: { emailResourceId },
	...more,
})

beforeEach(() => {
	mocks.delivery.mockReset()
	mocks.emails.mockReset().mockResolvedValue([])
})

it.each([
	['delivered', 'pending', ['personal']],
	['pending', 'delivered', ['team']],
	['delivered', 'delivered', ['personal', 'team']],
	['delivered', null, ['personal']],
])('is finished when drovr sent a last email (%s, %s)', async (a, b, sent) => {
	drovrSays(a, b)
	expect(await readSkillsCourseProgress('c')).toEqual({
		status: 'finished',
		sent,
	})
	expect(mocks.delivery.mock.calls.map(([args]) => args.timeoutMs)).toEqual([
		2_000, 2_000,
	])
})

it.each([
	['pending', 'pending'],
	['not-routed', 'not-started'],
])(
	'trusts drovr over our own record when it is sending the course (%s, %s)',
	async (a, b) => {
		drovrSays(a, b)
		mocks.emails.mockResolvedValue([ourRecord(PERSONAL)])
		expect(await readSkillsCourseProgress('c')).toEqual({
			status: 'not-finished',
		})
	},
)

it.each([
	[null, null],
	['pending', null],
	[null, 'not-started'],
])('is unknown when drovr does not answer (%s, %s)', async (a, b) => {
	drovrSays(a, b)
	mocks.emails.mockResolvedValue([ourRecord(PERSONAL)])
	expect(await readSkillsCourseProgress('c')).toEqual({ status: 'unknown' })
})

it('uses our own record for someone drovr never sent the course', async () => {
	drovrSays('not-started', 'not-started')
	mocks.emails.mockResolvedValue([ourRecord(TEAM)])
	expect(await readSkillsCourseProgress('c')).toEqual({
		status: 'finished',
		sent: ['team'],
	})
	expect(mocks.emails).toHaveBeenCalledWith('c')
})

it.each([
	['lesson 7', ourRecord('ai-hero-skills-workflow.email-6')],
	['a last email not sent yet', ourRecord(PERSONAL, { status: 'pending' })],
	['one with no time on it', ourRecord(PERSONAL, { completedAt: null })],
])('is not finished with only %s on our record', async (_, email) => {
	drovrSays('not-started', 'not-started')
	mocks.emails.mockResolvedValue([email])
	expect(await readSkillsCourseProgress('c')).toEqual({
		status: 'not-finished',
	})
})

it('never throws', async () => {
	drovrSays('not-started', 'not-started')
	mocks.emails.mockRejectedValue(new Error('down'))
	expect(await readSkillsCourseProgress('c')).toEqual({ status: 'unknown' })
	mocks.delivery.mockRejectedValue(new Error('down'))
	expect(await readSkillsCourseProgress('c')).toEqual({ status: 'unknown' })
})
