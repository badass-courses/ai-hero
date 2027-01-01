import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const f = vi.hoisted(() => ({
	contact: vi.fn(),
	events: vi.fn(),
	send: vi.fn(),
	doi: vi.fn(),
	delivery: vi.fn(),
	info: vi.fn(),
	error: vi.fn(),
	session: vi.fn(),
	guard: vi.fn(),
	list: vi.fn(),
	token: vi.fn(),
	aliases: vi.fn(),
}))
vi.mock('server-only', () => ({}))
vi.mock('@/db', () => ({
	db: { select: () => ({ from: () => ({ where: f.aliases }) }) },
}))
vi.mock('@/lib/subscriber-marketing/drizzle-capture-repository', () => ({
	DrizzleCaptureMarketingRepository: class {
		findContactByEmail = f.contact
		findContactEventsByType = f.events
	},
}))
vi.mock('@/env.mjs', () => ({
	env: {
		DROVR_API_BASE_URL: 'https://drovr.test',
		DROVR_API_KEY_ORG_AIHERO: 'synthetic',
	},
}))
vi.mock('next/headers', () => ({
	cookies: async () => new Map(),
	headers: async () => new Headers(),
}))
vi.mock('@/server/auth', () => ({ getServerAuthSession: f.session }))
vi.mock('@/server/logger', () => ({ log: { info: f.info, error: f.error } }))
vi.mock('@/lib/subscribe-bot-defense.server', () => ({
	guardSubscribe: f.guard,
}))
vi.mock('@/inngest/inngest.server', () => ({ inngest: { send: f.send } }))
vi.mock('@/lib/subscriber-marketing/drovr-doi-signup.server', () => ({
	requestDrovrDoiSignup: f.doi,
}))
vi.mock(
	'@/lib/subscriber-marketing/skills-course-recovery-token.server',
	() => ({ readSkillsCourseRecoveryToken: f.token }),
)
vi.mock('@/lib/skills-course/course-progress.server', () => ({
	readSkillsCourseProgress: async () => 'not-finished',
	readSentLesson: async () => undefined,
	isCourseRunning: async () => true,
}))
import {
	resendSkillsCourseLessonOne,
	subscribeAgainForSkills,
} from './skills-course-restart-actions'

const email = 'reader@example.test'
const at = '2026-01-01T00:00:00Z'
const list = (state = 'unknown', reasons: string[] = []) => ({
	contactId: 'local',
	kitSubscriberId: null,
	tenantId: 'org-aihero',
	scope: 'all',
	forms: [],
	state,
	unknownReason: state === 'unknown' ? 'no-consent-evidence' : null,
	stops: reasons.map((reason) => ({ reason, scope: 'all', createdAt: at })),
})
beforeEach(() => {
	vi.resetAllMocks()
	vi.stubEnv('AI_HERO_VALUE_PATH_TOKEN_SECRET', 'synthetic')
	vi.stubGlobal('fetch', f.list)
	f.delivery.mockReturnValue({ status: 'not-started' })
	f.list.mockImplementation(async (url: string) => {
		if (url.includes('/contacts?'))
			return Response.json(
				{ type: 'urn:drovr:problem:contact-not-found' },
				{ status: 404 },
			)
		if (url.includes('/email-delivery?')) return Response.json(f.delivery())
		if (url.includes('kit-subscriber-stops'))
			return Response.json({ kitSubscriberId: 'old', stops: [] })
		return Response.json(list())
	})
	f.aliases.mockResolvedValue([])
	f.token.mockResolvedValue(null)
	f.session.mockResolvedValue({ session: { user: { email } } })
	f.contact.mockResolvedValue({ id: 'local', email })
	f.events.mockImplementation(async (_, type) =>
		type === 'value-path.entered'
			? [
					{
						occurredAt: at,
						providerReference: 'value-path:ai-hero-skills-workflow',
					},
				]
			: [],
	)
})
afterEach(() => {
	vi.unstubAllEnvs()
	vi.unstubAllGlobals()
})
it.each(['delivered', 'pending', 'not-started', 'unavailable'])(
	'checks drovr %s without a local entry or Kit id',
	async (status) => {
		f.events.mockResolvedValue([])
		f.list.mockImplementation(async (url: string) => {
			if (url.includes('/contacts?'))
				return status === 'unavailable'
					? new Response(null, { status: 503 })
					: Response.json({ stateName: 'email0.pending' })
			if (url.includes('/email-delivery?'))
				return Response.json({
					status: status === 'unavailable' ? 'not-started' : status,
					deliveredAt: status === 'delivered' ? at : null,
				})
			return Response.json(list())
		})
		const result = await resendSkillsCourseLessonOne()
		if (status === 'delivered')
			expect(result).toMatchObject({ reason: 'already-sent', sentAt: at })
		else if (status === 'unavailable')
			expect(result).toMatchObject({ reason: 'request-failed' })
		else {
			expect(result.success).toBe(true)
			expect(f.send).toHaveBeenCalledWith(
				expect.objectContaining({
					data: expect.objectContaining({
						contactId: 'local',
						drovrCourse: true,
					}),
				}),
			)
		}
		expect(f.doi).not.toHaveBeenCalled()
	},
)
it.each([true, false])(
	'answers a returning confirmed reader without reviving old mail (delivered: %s)',
	async (delivered) => {
		const events = f.events.getMockImplementation()!
		f.events.mockImplementation(async (id, type) => {
			if (type === 'contact.unsubscribed')
				return [{ occurredAt: '2026-01-02T00:00:00Z' }]
			if (type === 'contact.resubscribed')
				return [{ occurredAt: '2026-01-03T00:00:00Z' }]
			return events(id, type)
		})
		const fetch = f.list.getMockImplementation()!
		f.list.mockImplementation(async (url: string) =>
			url.includes('/contact-list-state')
				? Response.json(list('confirmed'))
				: fetch(url),
		)
		if (delivered)
			f.delivery.mockReturnValue({ status: 'delivered', deliveredAt: at })
		expect(await resendSkillsCourseLessonOne()).toMatchObject(
			delivered
				? { reason: 'already-sent', sentAt: at, running: false }
				: { reason: 'course-ended' },
		)
		expect(await subscribeAgainForSkills()).toMatchObject({
			reason: 'standing-changed',
		})
		expect(f.doi).not.toHaveBeenCalled()
		expect(f.send).not.toHaveBeenCalled()
	},
)
it.each(['pending', 'live'])(
	'puts a %s drovr lesson ahead of an ended local course',
	async (status) => {
		const events = f.events.getMockImplementation()!
		f.events.mockImplementation(async (id, type) => {
			if (type === 'contact.unsubscribed')
				return [{ occurredAt: '2026-01-02T00:00:00Z' }]
			if (type === 'contact.resubscribed')
				return [{ occurredAt: '2026-01-03T00:00:00Z' }]
			return events(id, type)
		})
		const fetch = f.list.getMockImplementation()!
		f.list.mockImplementation(async (url: string) => {
			if (url.includes('/contact-list-state'))
				return Response.json(list('confirmed'))
			if (status === 'live' && url.includes('/contacts?'))
				return Response.json({
					stateName: 'email0.pending',
					wakes: [{ at: new Date(Date.now() + 60000).toISOString() }],
				})
			return fetch(url)
		})
		if (status === 'pending')
			f.delivery.mockReturnValue({ status: 'pending', deliveredAt: null })
		expect(await resendSkillsCourseLessonOne()).toEqual({ success: true })
		expect(f.send).toHaveBeenCalledWith(
			expect.objectContaining({
				data: expect.objectContaining({ drovrCourse: true }),
			}),
		)
		expect(f.doi).not.toHaveBeenCalled()
	},
)
it.each(['pending', 'delivered', 'absent', 'alias', 'bounce', 'course'])(
	'answers from confirmed standing during a local lift delay: %s',
	async (scenario) => {
		f.events.mockImplementation(async (_, type) =>
			type === 'contact.unsubscribed' ||
			(scenario === 'bounce' && type === 'contact.bounced')
				? [{ occurredAt: at }]
				: [],
		)
		if (scenario === 'alias')
			f.aliases.mockResolvedValue([{ externalId: 'old' }])
		const fetch = f.list.getMockImplementation()!
		f.list.mockImplementation(async (url: string) => {
			if (url.includes('/contact-list-state'))
				return Response.json({
					...list('confirmed'),
					stops:
						scenario === 'course'
							? [
									{
										scope: 'course:value-path-skills-course',
										reason: 'unsubscribed',
										createdAt: at,
									},
								]
							: [],
				})
			if (url.includes('kit-subscriber-stops'))
				return Response.json({
					kitSubscriberId: 'old',
					stops: [{ scope: 'all', reason: 'unsubscribed' }],
				})
			return fetch(url)
		})
		if (scenario === 'pending' || scenario === 'delivered')
			f.delivery.mockReturnValue({
				status: scenario,
				deliveredAt: scenario === 'delivered' ? at : null,
			})
		const expected = {
			pending: { success: true },
			delivered: { reason: 'already-sent', sentAt: at },
			absent: { reason: 'course-ended' },
			alias: { reason: 'unsubscribed' },
			bounce: { reason: 'undeliverable' },
			course: { reason: 'unsubscribed' },
		}
		expect(await resendSkillsCourseLessonOne()).toMatchObject(
			expected[scenario as keyof typeof expected],
		)
		if (scenario !== 'pending') expect(f.send).not.toHaveBeenCalled()
		expect(f.doi).not.toHaveBeenCalled()
	},
)
it('allows a slow recovery list read past the ordinary signup deadline', async () => {
	vi.useFakeTimers()
	try {
		const fetch = f.list.getMockImplementation()!
		f.list.mockImplementation(async (url: string) => {
			if (url.includes('/contact-list-state'))
				await new Promise((resolve) => setTimeout(resolve, 3000))
			return fetch(url)
		})
		const answer = resendSkillsCourseLessonOne()
		await vi.advanceTimersByTimeAsync(3100)
		expect(await answer).toEqual({ success: true })
	} finally {
		vi.useRealTimers()
	}
})
it.each([
	['unsubscribed', 'course-ended'],
	['blocked', 'course-ended'],
	['undeliverable', 'course-ended'],
	['completed', 'course-ended'],
	['email0.pending', 'queued'],
	['email6.waiting', 'queued'],
	['teamEmail1.waiting', 'queued'],
	['teamEmail7.pending', 'queued'],
	['email7.waiting', 'request-failed'],
	['teamEmail0.pending', 'request-failed'],
	['entry', 'request-failed'],
	['future-state', 'request-failed'],
])(
	'uses the first actor snapshot for %s even with a pending route',
	async (stateName, expected) => {
		const fetch = f.list.getMockImplementation()!
		f.list.mockImplementation(async (url: string) => {
			if (url.includes('/contacts?')) return Response.json({ stateName })
			if (url.includes('/contact-list-state'))
				return Response.json(list('confirmed'))
			return fetch(url)
		})
		f.delivery.mockReturnValue({ status: 'pending', deliveredAt: null })
		const result = await resendSkillsCourseLessonOne()
		expect(result.success ? 'queued' : result.reason).toBe(expected)
		expect(f.send).toHaveBeenCalledTimes(expected === 'queued' ? 1 : 0)
		expect(f.doi).not.toHaveBeenCalled()
		expect(
			f.list.mock.calls.filter(([url]) => url.includes('/contacts?')),
		).toHaveLength(1)
	},
)
it.each([
	['email1.waiting', -61, 'confirmed', false],
	['email1.waiting', 5, 'confirmed', true],
	['email1.waiting', 5, 'unconfirmed', false],
	['renamed-step', 5, 'confirmed', false],
] as const)(
	'keeps the delivery date for %s due in %i minutes (%s)',
	async (stateName, minutes, state, running) => {
		const fetch = f.list.getMockImplementation()!
		f.list.mockImplementation(async (url: string) => {
			if (url.includes('/contacts?'))
				return Response.json({
					stateName,
					wakes: [
						{ at: new Date(Date.now() + minutes * 60_000).toISOString() },
					],
				})
			if (url.includes('/contact-list-state')) return Response.json(list(state))
			return fetch(url)
		})
		f.delivery.mockReturnValue({ status: 'delivered', deliveredAt: at })
		expect(await resendSkillsCourseLessonOne()).toMatchObject({
			reason: 'already-sent',
			sentAt: at,
			running,
		})
		expect(
			f.list.mock.calls.filter(([url]) => url.includes('/contacts?')),
		).toHaveLength(1)
		expect(f.send).not.toHaveBeenCalled()
		expect(f.doi).not.toHaveBeenCalled()
	},
)
it('reports a delivered lesson without treating an ended actor as running', async () => {
	const fetch = f.list.getMockImplementation()!
	f.list.mockImplementation(async (url: string) =>
		url.includes('/contacts?')
			? Response.json({ stateName: 'unsubscribed' })
			: fetch(url),
	)
	f.delivery.mockReturnValue({ status: 'delivered', deliveredAt: at })
	expect(await resendSkillsCourseLessonOne()).toMatchObject({
		reason: 'already-sent',
		sentAt: at,
		running: false,
	})
	expect(f.send).not.toHaveBeenCalled()
})
it('distinguishes a Skills-only stop on a confirmed list', async () => {
	f.list.mockImplementation(async () =>
		Response.json({
			...list('confirmed'),
			stops: [
				{
					scope: 'course:value-path-skills-course',
					reason: 'unsubscribed',
					createdAt: at,
				},
			],
		}),
	)
	expect(await resendSkillsCourseLessonOne()).toMatchObject({
		reason: 'unsubscribed',
		courseOnly: true,
	})
	expect(f.doi).not.toHaveBeenCalled()
	await subscribeAgainForSkills()
	expect(f.doi).toHaveBeenCalledOnce()
	expect(f.send).not.toHaveBeenCalled()
})
it('reports a delivered lesson for a contact without Kit', async () => {
	f.delivery.mockReturnValue({ status: 'delivered', deliveredAt: at })
	expect(await resendSkillsCourseLessonOne()).toMatchObject({
		reason: 'already-sent',
		sentAt: at,
	})
	expect(f.list.mock.calls[0]?.[0]).toContain('contactId=local')
	expect(f.send).not.toHaveBeenCalled()
})
it('queues by contact with one opaque key even if an alias appears later', async () => {
	await resendSkillsCourseLessonOne()
	f.aliases.mockResolvedValue([{ externalId: 'old' }])
	await resendSkillsCourseLessonOne()
	expect(f.send).toHaveBeenCalledTimes(2)
	const [first, next] = f.send.mock.calls.map(([event]) => event.data)
	expect(first).toMatchObject({
		contactId: 'local',
		recoveryKey: expect.any(String),
	})
	expect(first.recoveryKey).toBe(next.recoveryKey)
})
it('offers an unsubscribe return, then rechecks the session and only requests DOI', async () => {
	f.list.mockImplementation(async () =>
		Response.json(list('stopped', ['unsubscribed'])),
	)
	expect(await resendSkillsCourseLessonOne()).toMatchObject({
		reason: 'unsubscribed',
	})
	expect(f.doi).not.toHaveBeenCalled()
	expect(await subscribeAgainForSkills()).toMatchObject({
		confirmationUrl: '/confirm',
	})
	expect(f.guard).toHaveBeenCalledOnce()
	expect(f.doi).toHaveBeenCalledWith(
		expect.objectContaining({ email, entry: 'recovery' }),
	)
	f.session.mockResolvedValue(null)
	await subscribeAgainForSkills()
	expect(f.doi).toHaveBeenCalledOnce()
	expect(f.send).not.toHaveBeenCalled()
})
it.each([['bounced'], ['complained'], [], ['unsubscribed', 'bounced']])(
	'does not confirm a delivery stop %s',
	async (...reasons) => {
		f.list.mockImplementation(async () =>
			Response.json(list('stopped', reasons)),
		)
		expect(await resendSkillsCourseLessonOne()).toMatchObject({
			reason: 'undeliverable',
		})
		await subscribeAgainForSkills()
		expect(f.doi).not.toHaveBeenCalled()
		expect(f.send).not.toHaveBeenCalled()
	},
)
it('requests confirmation for a signed-in reader missing from the directory', async () => {
	f.contact.mockResolvedValue(undefined)
	expect(await resendSkillsCourseLessonOne()).toMatchObject({
		confirmationUrl: '/confirm',
	})
	expect(f.doi).toHaveBeenCalledOnce()
})
it('keeps a historical alias stop even if the contact reads clear', async () => {
	f.aliases.mockResolvedValue([{ externalId: 'old' }])
	f.list.mockImplementation(async (url: string) =>
		Response.json(
			url.includes('kit-subscriber-stops')
				? {
						kitSubscriberId: 'old',
						stops: [{ scope: 'all', reason: 'complained' }],
					}
				: list('confirmed'),
		),
	)
	expect(await resendSkillsCourseLessonOne()).toMatchObject({
		reason: 'undeliverable',
	})
	expect(f.send).not.toHaveBeenCalled()
	expect(f.doi).not.toHaveBeenCalled()
})
it('rechecks for a new block or a different session before asking for mail', async () => {
	f.list.mockImplementation(async () =>
		Response.json(list('stopped', ['unsubscribed'])),
	)
	f.token.mockResolvedValue({
		valid: true,
		payload: { email, kitSubscriberId: 'old' },
	})
	f.aliases.mockResolvedValue([{ externalId: 'old' }])
	f.list.mockImplementation(async (url: string) =>
		Response.json(
			url.includes('kit-subscriber-stops')
				? { kitSubscriberId: 'old', stops: [] }
				: list('stopped', ['unsubscribed']),
		),
	)
	f.session.mockResolvedValue({
		session: { user: { email: 'another@example.test' } },
	})
	expect(await subscribeAgainForSkills()).toMatchObject({
		reason: 'not-identified',
	})
	f.token.mockResolvedValue(null)
	f.aliases.mockResolvedValue([])
	f.session.mockResolvedValue({ session: { user: { email } } })
	f.list.mockImplementation(async () =>
		Response.json(list('stopped', ['bounced'])),
	)
	expect(await subscribeAgainForSkills()).toMatchObject({
		reason: 'undeliverable',
	})
	expect(f.doi).not.toHaveBeenCalled()
})
it('does not bypass a form guard refusal', async () => {
	f.contact.mockResolvedValue(undefined)
	f.guard.mockResolvedValue(new Response())
	await resendSkillsCourseLessonOne()
	expect(f.doi).not.toHaveBeenCalled()
})
it('logs unreadable standing without an address and never queues', async () => {
	f.list.mockRejectedValue(new Error(email))
	expect(await resendSkillsCourseLessonOne()).toMatchObject({
		reason: 'request-failed',
	})
	expect(f.error).toHaveBeenCalled()
	expect(JSON.stringify([f.info.mock.calls, f.error.mock.calls])).not.toContain(
		email,
	)
	expect(f.send).not.toHaveBeenCalled()
	expect(f.doi).not.toHaveBeenCalled()
})
