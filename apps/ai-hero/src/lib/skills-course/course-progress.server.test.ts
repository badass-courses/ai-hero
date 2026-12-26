import { beforeEach, describe, expect, it, vi } from 'vitest'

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

import {
	readSentLesson,
	readSkillsCourseProgress,
} from './course-progress.server'

const PERSONAL = 'ai-hero-skills-workflow.email-7'
const TEAM = 'ai-hero-skills-team-workflow.team-email-7'

/** What drovr says about the last email of each path. `null` is no answer. */
const drovrSays = (personal: string | null, team: string | null) =>
	mocks.delivery.mockImplementation(async ({ email }) => {
		const status = { [PERSONAL]: personal, [TEAM]: team }[email as string]
		return status
			? {
					ok: true,
					delivery: {
						status,
						deliveredAt: status === 'delivered' ? '2026-12-03T10:00:00Z' : null,
					},
				}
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
	['delivered', 'pending'],
	['pending', 'delivered'],
	['delivered', 'delivered'],
	['delivered', null],
])('is finished when drovr sent a last email (%s, %s)', async (a, b) => {
	drovrSays(a, b)
	expect(await readSkillsCourseProgress('c')).toBe('finished')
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
		expect(await readSkillsCourseProgress('c')).toBe('not-finished')
	},
)

it.each([
	[null, null],
	['pending', null],
	[null, 'not-started'],
])('is unknown when drovr does not answer (%s, %s)', async (a, b) => {
	drovrSays(a, b)
	mocks.emails.mockResolvedValue([ourRecord(PERSONAL)])
	expect(await readSkillsCourseProgress('c')).toBe('unknown')
})

it('uses our own record for someone drovr never sent the course', async () => {
	drovrSays('not-started', 'not-started')
	mocks.emails.mockResolvedValue([ourRecord(TEAM)])
	expect(await readSkillsCourseProgress('c')).toBe('finished')
	expect(mocks.emails).toHaveBeenCalledWith('c')
})

it.each([
	['lesson 7', ourRecord('ai-hero-skills-workflow.email-6')],
	['a last email not sent yet', ourRecord(PERSONAL, { status: 'pending' })],
	['one with no time on it', ourRecord(PERSONAL, { completedAt: null })],
])('is not finished with only %s on our record', async (_, email) => {
	drovrSays('not-started', 'not-started')
	mocks.emails.mockResolvedValue([email])
	expect(await readSkillsCourseProgress('c')).toBe('not-finished')
})

it('never throws', async () => {
	drovrSays('not-started', 'not-started')
	mocks.emails.mockRejectedValue(new Error('down'))
	expect(await readSkillsCourseProgress('c')).toBe('unknown')
	mocks.delivery.mockRejectedValue(new Error('down'))
	expect(await readSkillsCourseProgress('c')).toBe('unknown')
})

describe('when a lesson went out', () => {
	const at = '2026-12-03T10:00:00Z'
	/** drovr has delivered these emails and is still sending the rest. */
	const delivered = (...emails: string[]) =>
		mocks.delivery.mockImplementation(async ({ email }) => ({
			ok: true,
			delivery: emails.includes(email)
				? { status: 'delivered', deliveredAt: at }
				: { status: 'pending', deliveredAt: null },
		}))
	const asked = () => mocks.delivery.mock.calls.map(([args]) => args.email)

	it('asks only for the email both paths share for lesson 1', async () => {
		delivered('ai-hero-skills-workflow.email-0')
		expect(await readSentLesson('c', 1)).toEqual({
			number: 1,
			at,
			by: 'drovr',
		})
		expect(asked()).toEqual(['ai-hero-skills-workflow.email-0'])
	})

	it.each([
		['personal', 'ai-hero-skills-workflow.email-2'],
		['team', 'ai-hero-skills-team-workflow.team-email-2'],
	])('finds lesson 3 on the %s path', async (path, email) => {
		delivered(email)
		expect(await readSentLesson('c', 3)).toEqual({
			number: 3,
			at,
			by: 'drovr',
			path,
		})
		expect(asked()).toEqual([
			'ai-hero-skills-workflow.email-2',
			'ai-hero-skills-team-workflow.team-email-2',
		])
	})

	it('has nothing for a lesson that has not gone out', async () => {
		delivered('ai-hero-skills-workflow.email-1')
		expect(await readSentLesson('c', 3)).toBeUndefined()
	})

	it('uses our own record for someone drovr never sent the course', async () => {
		mocks.delivery.mockResolvedValue({
			ok: true,
			delivery: { status: 'not-started', deliveredAt: null },
		})
		mocks.emails.mockResolvedValue([
			ourRecord('ai-hero-skills-workflow.email-1'),
		])
		expect(await readSentLesson('c', 2)).toEqual({
			number: 2,
			at: '2026-07-01T00:00:00.000Z',
			by: 'ai-hero',
			path: 'personal',
		})
	})

	it("is unknown when drovr doesn't answer or can't say when", async () => {
		mocks.delivery.mockResolvedValue({ ok: false, reason: 'timeout' })
		expect(await readSentLesson('c', 2)).toBe('unknown')
		mocks.delivery.mockResolvedValue({
			ok: true,
			delivery: { status: 'delivered', deliveredAt: null },
		})
		expect(await readSentLesson('c', 2)).toBe('unknown')
	})
})
