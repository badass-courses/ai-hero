import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
	repository: undefined as unknown,
	env: {} as Record<string, string | undefined>,
	log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
	list: vi.fn(),
	local: vi.fn(),
	tag: vi.fn(),
	tagOptions: vi.fn(),
	verify: vi.fn(),
	verifyWithKit: vi.fn(),
	sent: [] as { name: string }[],
}))

vi.mock('@/env.mjs', () => ({ env: mocks.env }))
vi.mock('@/db', () => ({ db: {} }))
vi.mock('@/server/logger', () => ({ log: mocks.log }))
vi.mock('@/lib/subscriber-marketing/drovr-list-state', () => ({
	readDrovrListState: mocks.list,
}))
vi.mock('@/inngest/inngest.server', () => ({
	inngest: {
		createFunction: (_config: unknown, _trigger: unknown, handler: unknown) =>
			handler,
		send: async (event: { name: string }) => void mocks.sent.push(event),
	},
}))
vi.mock('@/lib/email-preferences', () => ({
	verifyKitPreferenceLinkLocally: mocks.verify,
	validateKitPreferenceIdentity: mocks.verifyWithKit,
	getLocalEmailPreferences: mocks.local,
}))
vi.mock('@/lib/subscriber-marketing/drizzle-capture-repository', () => ({
	DrizzleCaptureMarketingRepository: function () {
		return mocks.repository
	},
}))
vi.mock('@/lib/subscriber-marketing/drovr-list-unsubscribe', () => ({
	createKitUnsubscriber: (options: { apiKey?: string }) => {
		mocks.tagOptions(options)
		return options.apiKey ? mocks.tag : undefined
	},
}))

import { applyCohortUpdatesStopFunction } from '@/inngest/functions/apply-cohort-updates-stop'
import {
	CONTACT_STOP_RULE_EVENT_TYPES,
	stopSignalOfEvent,
} from '@/lib/subscriber-marketing/contact-stop-rule'
import { mapDrovrShadowFact } from '@/lib/subscriber-marketing/drovr-shadow-emitter'
import type { ContactEventRecord } from '@/lib/subscriber-marketing/types'

import {
	acceptCohortUpdatesStop,
	knownOnNewsletter,
} from './cohort-updates-stop'
import { readKnownOnNewsletter } from './cohort-updates-stop.server'
import type { PreferenceLinkVerification } from './email-preferences-local'

const email = 'reader@example.test'
const shKit = 'a'.repeat(64)
const verified: PreferenceLinkVerification = {
	status: 'verified',
	subscriber: { id: '123', email_address: email, contactId: 'contact-1' },
}
const press = {
	kitSubscriberId: '123',
	shKit,
	requestedAt: '2026-12-26T12:00:00.000Z',
	email,
}

let stored: ContactEventRecord[]

/** The real writer over one contact Kit already knows. */
function memoryRepository() {
	const contact = { id: 'contact-1', email }
	const identity = {
		id: 'identity-1',
		contactId: 'contact-1',
		provider: 'kit',
		externalId: '123',
	}
	return {
		findProviderIdentity: async (provider: string, externalId: string) =>
			provider === 'kit' && externalId === '123' ? identity : undefined,
		findContactById: async () => contact,
		findContactByEmail: async () => contact,
		findContactsByEmail: async () => [contact],
		findContactEventBySemanticKey: async (key: string) =>
			stored.find((event) => event.semanticIdempotencyKey === key),
		findContactEventsByType: async (_id: string, type: string) =>
			stored.filter((event) => event.eventType === type),
		createProviderIdentity: async () => identity,
		createContactEvent: async (event: ContactEventRecord) => {
			const record = { ...event, id: `event-${stored.length + 1}` }
			stored.push(record)
			return record
		},
	}
}

const failedSteps: string[] = []
const run = (data: Partial<typeof press>) =>
	(applyCohortUpdatesStopFunction as unknown as (args: unknown) => unknown)({
		event: { data },
		step: {
			run: async (name: string, work: () => unknown) => {
				try {
					return await work()
				} catch (error) {
					failedSteps.push(name)
					throw error
				}
			},
			sendEvent: async (_name: string, event: { name: string }) =>
				void mocks.sent.push(event),
		},
	})

beforeEach(() => {
	vi.clearAllMocks()
	stored = []
	failedSteps.length = 0
	mocks.env.KIT_V4_API_KEY = 'kit-test-key'
	mocks.sent.length = 0
	mocks.repository = memoryRepository()
	mocks.tag.mockResolvedValue('tagged')
})

describe('the job behind "Stop these emails"', () => {
	it('records the press and sets the Kit tag for cohort updates', async () => {
		await expect(run(press)).resolves.toEqual({
			status: 'applied',
			verifiedBy: 'page',
			kitTag: 'tagged',
		})
		expect(mocks.tagOptions).toHaveBeenCalledWith({
			apiKey: 'kit-test-key',
			tagId: '19562218',
		})
		expect(mocks.tag).toHaveBeenCalledWith({ email, kitSubscriberId: '123' })
		expect(stored).toHaveLength(1)
		expect(stored[0]).toMatchObject({
			contactId: 'contact-1',
			eventType: 'contact.cohort-updates-stopped',
			occurredAt: press.requestedAt,
		})
		expect(stored[0]!.payloadSummary.keywords).toContain(
			'scope-course:aih-c5-launch',
		)
	})

	it('never records or sends a stop for all mail', async () => {
		await run(press)

		expect(mocks.sent).toEqual([])
		for (const event of stored) {
			expect(CONTACT_STOP_RULE_EVENT_TYPES).not.toContain(event.eventType)
			expect(stopSignalOfEvent(event)).toBeUndefined()
			expect(mapDrovrShadowFact({ kind: 'contact-event', event })).toEqual([])
		}
	})

	it('changes nothing on a second press', async () => {
		await run(press)
		mocks.tag.mockResolvedValue('already-tagged')
		await expect(
			run({ ...press, requestedAt: '2026-12-27T12:00:00.000Z' }),
		).resolves.toMatchObject({ status: 'applied', kitTag: 'already-tagged' })
		expect(stored).toHaveLength(1)
	})

	it('keeps our record when Kit is down, and tries the tag again', async () => {
		mocks.tag.mockRejectedValueOnce(new Error('Kit is down'))
		await expect(run(press)).rejects.toThrow('Kit is down')
		expect(stored).toHaveLength(1)
		await run(press)
		expect(stored).toHaveLength(1)
		expect(mocks.tag).toHaveBeenCalledTimes(2)
	})

	it('fails loudly without a Kit key, and warns when Kit has no such person', async () => {
		vi.stubEnv('CONVERTKIT_V4_API_KEY', '')
		mocks.env.KIT_V4_API_KEY = undefined
		await expect(run(press)).rejects.toThrow('Kit key missing')
		vi.unstubAllEnvs()

		mocks.env.KIT_V4_API_KEY = 'kit-test-key'
		mocks.tag.mockResolvedValue('not-in-kit')
		await run(press)
		expect(mocks.log.warn).toHaveBeenCalledWith(
			'email-preferences.cohort-updates-stop.untagged',
			expect.objectContaining({ kitSubscriberId: '123' }),
		)
	})

	it('reads our records again after an outage, inside the step', async () => {
		const { email: _unverified, ...unchecked } = press
		mocks.verify.mockResolvedValueOnce({
			status: 'unverifiable',
			reason: 'directory-unavailable',
		})
		await expect(run(unchecked)).rejects.toThrow('Contact directory')
		// A step that answered would be replayed on the retry, outage and all.
		expect(failedSteps).toEqual(['verify link against the directory'])
		expect(stored).toEqual([])
	})

	it('is registered', () => {
		const config = readFileSync(
			new URL('../inngest/inngest.config.ts', import.meta.url),
			'utf8',
		)
		expect(config.split('const allFunctions = [')[1]).toMatch(
			/^\tapplyCohortUpdatesStopFunction,$/m,
		)
	})

	it('checks a link the page could not, and drops a tampered one', async () => {
		const { email: _unverified, ...unchecked } = press
		mocks.verify.mockResolvedValueOnce({
			status: 'invalid',
			reason: 'hash-mismatch',
		})
		await expect(run(unchecked)).resolves.toEqual({
			status: 'dropped',
			reason: 'invalid-link',
		})
		expect(stored).toEqual([])
		expect(mocks.tag).not.toHaveBeenCalled()

		mocks.verify.mockResolvedValueOnce({
			status: 'unverifiable',
			reason: 'unknown-id',
		})
		mocks.verifyWithKit.mockResolvedValueOnce({ email_address: email })
		await expect(run(unchecked)).resolves.toMatchObject({
			status: 'applied',
			verifiedBy: 'kit',
		})
	})
})

describe('acceptCohortUpdatesStop', () => {
	const args = { subscriberId: '123', shKit }
	const now = () => new Date(press.requestedAt)

	it('queues a verified press with its address', async () => {
		const queue = vi.fn(async () => undefined)
		await expect(
			acceptCohortUpdatesStop(
				{ ...args, verification: verified },
				{ queue, now },
			),
		).resolves.toEqual({ status: 'accepted' })
		expect(queue).toHaveBeenCalledWith(press)
	})

	it('queues one nobody can check yet, and refuses a tampered link', async () => {
		const queue = vi.fn(async () => undefined)
		await acceptCohortUpdatesStop(
			{
				...args,
				verification: { status: 'unverifiable', reason: 'unknown-id' },
			},
			{ queue, now },
		)
		expect(queue).toHaveBeenCalledOnce()
		await expect(
			acceptCohortUpdatesStop(
				{
					...args,
					verification: { status: 'invalid', reason: 'hash-mismatch' },
				},
				{ queue, now },
			),
		).resolves.toEqual({ status: 'rejected' })
		expect(queue).toHaveBeenCalledOnce()
	})
})

describe('readKnownOnNewsletter', () => {
	afterEach(() => {
		vi.useRealTimers()
	})
	const newsletter = { known: true, subscribed: true }

	it('asks drovr and our own records', async () => {
		mocks.list.mockResolvedValue({ state: 'confirmed', stops: [] })
		mocks.local.mockResolvedValue({ newsletter })
		await expect(readKnownOnNewsletter(verified)).resolves.toBe(true)
		mocks.local.mockRejectedValue(new Error('down'))
		await expect(readKnownOnNewsletter(verified)).resolves.toBe(false)
	})

	it('gives up on a read that never answers', async () => {
		vi.useFakeTimers()
		mocks.list.mockResolvedValue({ state: 'confirmed', stops: [] })
		mocks.local.mockReturnValue(new Promise(() => {}))
		const answer = vi.fn()
		void readKnownOnNewsletter(verified).then(answer)
		await vi.advanceTimersByTimeAsync(3000)
		expect(answer).toHaveBeenCalledWith(false)
	})
})

describe('knownOnNewsletter', () => {
	const list = (state: string, scopes: string[] = []) =>
		({
			state,
			stops: scopes.map((scope) => ({ scope })),
		}) as unknown as Parameters<typeof knownOnNewsletter>[0]
	const on = { known: true, subscribed: true }

	it('says yes only when both sides know it', () => {
		expect(knownOnNewsletter(list('confirmed'), on)).toBe(true)
		expect(
			knownOnNewsletter(list('confirmed', ['course:aih-c5-launch']), on),
		).toBe(true)
	})

	it.each([
		['drovr did not answer', null, on],
		['not signed up', list('unconfirmed'), on],
		['nothing known', list('unknown'), on],
		['everything stopped', list('stopped', ['all']), on],
		[
			'only the newsletter stopped',
			list('confirmed', ['course:aihero-nl-newest']),
			on,
		],
		[
			'our own opt-out, not at drovr yet',
			list('confirmed'),
			{ known: true, subscribed: false },
		],
		['our own records unread', list('confirmed'), { known: false }],
	])('says no: %s', (_why, state, local) => {
		expect(knownOnNewsletter(state, local)).toBe(false)
	})
})
