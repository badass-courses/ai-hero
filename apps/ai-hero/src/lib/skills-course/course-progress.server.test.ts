import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
	delivery: vi.fn(),
	emails: vi.fn(),
	course: vi.fn(),
	list: vi.fn(),
	key: vi.fn((): string | undefined => 'key'),
}))
vi.mock('@/db', () => ({ db: {} }))
vi.mock('@/lib/subscriber-marketing/drovr-email-delivery', () => ({
	readDrovrEmailDelivery: mocks.delivery,
}))
vi.mock('@/lib/subscriber-marketing/drovr-shadow-emitter', () => ({
	DROVR_AUTHORITY_TENANT_ID: 'org-aihero',
	DROVR_SKILLS_COURSE_JOURNEY_ID: 'value-path-skills-course',
	drovrApiKeyForTenant: mocks.key,
}))
vi.mock('@/lib/subscriber-marketing/drovr-contact-actor', () => ({
	readDrovrContactActor: mocks.course,
}))
vi.mock('@/lib/subscriber-marketing/drovr-list-state', () => ({
	readDrovrListState: mocks.list,
}))
vi.mock('@/lib/subscriber-marketing/drizzle-capture-repository', () => ({
	DrizzleCaptureMarketingRepository: class {
		findValuePathEmailSideEffectIntentsByContact = mocks.emails
	},
}))

import {
	isCourseRunning,
	readCourseRunning,
	readLastLesson,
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

describe('whether more lessons are coming', () => {
	const minutes = (n: number) => new Date(Date.now() + n * 60_000).toISOString()
	const course = (stateName: string, dueAt?: string) =>
		mocks.course.mockResolvedValue({ ok: true, found: true, stateName, dueAt })
	const list = (state: string, ...scopes: string[]) =>
		mocks.list.mockResolvedValue({
			state,
			stops: scopes.map((scope) => ({ scope, reason: 'unsubscribed' })),
		})
	beforeEach(() => {
		vi.stubEnv('DROVR_API_BASE_URL', 'https://drovr.test')
		mocks.key.mockReturnValue('key')
		course('email2.waiting', minutes(600))
		list('confirmed')
	})

	it.each([
		['email0.waiting', 600],
		['teamEmail3.waiting', 600],
		['email2.waiting', -30],
		['email3.pending', -1],
		['teamEmail1.pending', -59],
	])('is running in %s, due in %i minutes', async (state, due) => {
		course(state, minutes(due))
		expect(await isCourseRunning('c')).toBe(true)
		expect(mocks.course).toHaveBeenCalledWith(
			expect.objectContaining({
				contactId: 'c',
				journeyId: 'value-path-skills-course',
				timeoutMs: 2_000,
			}),
		)
		expect(mocks.list.mock.calls.at(-1)![0]).toEqual({ contactId: 'c' })
	})

	it.each([
		['completed'],
		['unsubscribed'],
		['undeliverable'],
		['blocked'],
		['entry'],
	])('is not running once it is %s', async (state) => {
		course(state, minutes(600))
		expect(await isCourseRunning('c')).toBe(false)
	})

	it.each([
		['a timer over an hour late', 'email2.waiting', minutes(-61)],
		['a send that never finished', 'email2.pending', minutes(-61)],
		['nothing to wait for', 'email2.pending', undefined],
	])('is not running when stuck: %s', async (_, state, dueAt) => {
		course(state, dueAt)
		expect(await isCourseRunning('c')).toBe(false)
	})

	it.each([
		['stopped', 'all'],
		['confirmed', 'value-path-skills-course'],
		['unconfirmed'],
		['unknown'],
	])('is not running when their mail is %s (%s)', async (state, ...scopes) => {
		list(state, ...scopes)
		expect(await isCourseRunning('c')).toBe(false)
	})

	it('tells support when the actor or list could not be read', async () => {
		expect(await readCourseRunning('c')).toBe(true)
		course('completed')
		expect(await readCourseRunning('c')).toBe(false)
		course('renamed-step')
		expect(await readCourseRunning('c')).toBe('unknown')
		mocks.course.mockResolvedValue({ ok: false })
		expect(await readCourseRunning('c')).toBe('unknown')
		mocks.course.mockResolvedValue({ ok: true, found: false })
		expect(await readCourseRunning('c')).toBe(false)
		course('email2.waiting', minutes(600))
		mocks.list.mockResolvedValue(null)
		expect(await readCourseRunning('c')).toBe('unknown')
		mocks.list.mockRejectedValue(new Error('down'))
		expect(await readCourseRunning('c')).toBe('unknown')
	})

	it('runs on for someone who only stopped other mail', async () => {
		list('confirmed', 'course:something-else')
		expect(await isCourseRunning('c')).toBe(true)
	})

	it.each([
		['no course answer', () => mocks.course.mockResolvedValue({ ok: false })],
		[
			'no course in drovr',
			() => mocks.course.mockResolvedValue({ ok: true, found: false }),
		],
		['no list answer', () => mocks.list.mockResolvedValue(null)],
		['an error', () => mocks.list.mockRejectedValue(new Error('down'))],
		['no key', () => mocks.key.mockReturnValue(undefined)],
	])('promises nothing on %s', async (_, arrange) => {
		arrange()
		expect(await isCourseRunning('c')).toBe(false)
	})
})

describe('last lesson received, not the last scheduled step', () => {
	const first = 'ai-hero-skills-workflow.email-0'
	const personal = 'ai-hero-skills-workflow.email-1'
	const team = 'ai-hero-skills-team-workflow.team-email-6'
	const at = '2026-09-02T10:00:00Z'
	const fetcher = vi.fn()
	beforeEach(() => {
		vi.stubEnv('DROVR_API_BASE_URL', 'https://drovr.test')
		mocks.key.mockReturnValue('key')
		vi.stubGlobal('fetch', fetcher.mockReset())
	})
	afterEach(() => {
		vi.unstubAllGlobals()
		vi.unstubAllEnvs()
	})

	function batch(
		deliveries: Record<string, string>,
		status = 'pending',
		deliveryContact?: string,
	) {
		fetcher.mockImplementation(async (_, init) => {
			const { items } = JSON.parse(init.body)
			return Response.json({
				results: items.map(
					(
						{
							contact,
							journey,
							email,
						}: { contact: string; journey: string; email: string },
						index: number,
					) => ({
						index,
						contact,
						journey,
						status: status === 'not-started' ? 'missing' : 'projected',
						problem: null,
						delivery: {
							contactId: deliveryContact ?? contact,
							journeyId: journey,
							email,
							status: deliveries[email] ? 'delivered' : status,
							deliveredAt: deliveries[email] ?? null,
						},
					}),
				),
			})
		})
	}

	it('checks both paths in one bounded request and skips the follow-up after lesson 7', async () => {
		batch({ [first]: '2026-09-01T00:00:00Z', [team]: at })
		const timeout = vi.spyOn(AbortSignal, 'timeout')
		const lesson = await readLastLesson('c', true)
		const calls = timeout.mock.calls.slice()
		timeout.mockRestore()
		expect(calls).toEqual([[6_000]])
		expect(lesson).toEqual({
			number: 7,
			path: 'team',
			at,
		})
		expect(fetcher).toHaveBeenCalledTimes(1)
		const [url, init] = fetcher.mock.calls[0]!
		expect(String(url)).toBe('https://drovr.test/get_contacts')
		expect(init.method).toBe('POST')
		expect(init.signal).toBeInstanceOf(AbortSignal)
		const { items } = JSON.parse(init.body)
		expect(items).toHaveLength(13)
		expect(init.body).not.toContain('email-7')
		expect(mocks.emails).not.toHaveBeenCalled()
	})

	it('uses delivery time and omits the path for the shared lesson', async () => {
		batch({ [first]: at, [personal]: '2026-09-01T00:00:00Z' })
		expect(await readLastLesson('c', true)).toEqual({ number: 1, at })
		batch({ [personal]: at })
		expect(await readLastLesson('c', true)).toEqual({
			number: 2,
			path: 'personal',
			at,
		})
	})

	it('does not mix an older course into a live course with no delivery', async () => {
		mocks.emails.mockResolvedValue([ourRecord(team)])
		batch({}, 'not-started')
		expect(await readLastLesson('c', true)).toBeNull()
		expect(mocks.emails).not.toHaveBeenCalled()
	})

	it('finds the most recent local delivery, ignoring uncompleted and post-course mail', async () => {
		batch({}, 'not-started')
		expect(await readLastLesson('c', false)).toBeNull()
		mocks.emails.mockResolvedValue([
			ourRecord(personal, { completedAt: at }),
			ourRecord(first),
			ourRecord(team, { status: 'failed' }),
			ourRecord('ai-hero-skills-workflow.email-7', {
				completedAt: '2026-12-01T00:00:00Z',
			}),
		])
		expect(await readLastLesson('c', false)).toEqual({
			number: 2,
			path: 'personal',
			at: '2026-09-02T10:00:00.000Z',
		})
		mocks.emails.mockRejectedValue(new Error('down'))
		expect(await readLastLesson('c', false)).toBe('unknown')
	})

	it('never treats unreadable, partial or invalid delivery evidence as absence', async () => {
		fetcher
			.mockRejectedValueOnce(new Error('down'))
			.mockResolvedValueOnce(Response.json({ results: [] }))
		expect(await readLastLesson('c', true)).toBe('unknown')
		expect(await readLastLesson('c', true)).toBe('unknown')
		batch({ [first]: at }, 'pending', 'other')
		expect(await readLastLesson('c', true)).toBe('unknown')
		batch({ [first]: 'not a date' })
		expect(await readLastLesson('c', true)).toBe('unknown')
	})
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

	it.each(['pending', 'not-routed'])(
		'keeps earlier lesson one for support only when drovr says %s',
		async (status) => {
			mocks.delivery.mockResolvedValue({
				ok: true,
				delivery: { status, deliveredAt: null },
			})
			mocks.emails.mockResolvedValue([
				ourRecord('ai-hero-skills-workflow.email-0'),
			])
			expect(await readSentLesson('c', 1)).toBeUndefined()
			expect(await readSentLesson('c', 1, 'any-course')).toEqual({
				number: 1,
				at: '2026-07-01T00:00:00.000Z',
				by: 'ai-hero',
			})
			mocks.emails.mockResolvedValue([])
			expect(await readSentLesson('c', 1, 'any-course')).toBeUndefined()
			mocks.emails.mockRejectedValue(new Error('unavailable'))
			expect(await readSentLesson('c', 1, 'any-course')).toBe('unknown')
		},
	)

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
