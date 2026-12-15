import { createAppAbility } from '@/ability'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
	attach: vi.fn(),
	detach: vi.fn(),
	createAndAttach: vi.fn(),
	updateHours: vi.fn(),
	getEvent: vi.fn(),
	getPurchasers: vi.fn(),
	getEventEmails: vi.fn(),
	getAllEventEmails: vi.fn(),
	getCohort: vi.fn(),
	getWorkshops: vi.fn(),
	getCohortRecipients: vi.fn(),
	getCohortEmails: vi.fn(),
	getAllCohortEmails: vi.fn(),
	attachCohort: vi.fn(),
	detachCohort: vi.fn(),
	createAndAttachCohort: vi.fn(),
	updateCohortSchedule: vi.fn(),
	getEmail: vi.fn(),
	updateEmail: vi.fn(),
	send: vi.fn(),
}))
vi.mock('@/db', () => ({ db: {} }))
vi.mock('@/db/schema', () => ({ products: {}, purchases: {} }))
vi.mock('@/emails/basic-email', () => ({ default: () => null }))
vi.mock('@/env.mjs', () => ({
	env: {
		NEXT_PUBLIC_URL: 'https://example.test',
		NEXT_PUBLIC_SITE_TITLE: 'Test',
		NEXT_PUBLIC_SUPPORT_EMAIL: 'support@example.test',
	},
}))
vi.mock('@/lib/emails-query', () => ({
	getEmailSimple: mocks.getEmail,
	updateEmailSimple: mocks.updateEmail,
}))
vi.mock('@/lib/events-query', () => ({
	attachReminderEmailToEvent: mocks.attach,
	createAndAttachReminderEmailToEvent: mocks.createAndAttach,
	detachReminderEmailFromEvent: mocks.detach,
	getAllReminderEmails: mocks.getAllEventEmails,
	getEvent: mocks.getEvent,
	getEventPurchasers: mocks.getPurchasers,
	getEventReminderEmails: mocks.getEventEmails,
	updateReminderEmailHours: mocks.updateHours,
}))
vi.mock('@/server/auth', () => ({ getServerAuthSession: vi.fn() }))
vi.mock('@/server/logger', () => ({ log: { error: vi.fn(), warn: vi.fn() } }))
vi.mock('@coursebuilder/utils/send-an-email', () => ({
	sendAnEmail: mocks.send,
}))

vi.mock('@/lib/cohorts-query', () => ({
	getCohort: mocks.getCohort,
	getAllWorkshopsInCohort: mocks.getWorkshops,
}))
vi.mock('@/lib/cohort-email-reminders-query', () => ({
	attachReminderEmailToCohort: mocks.attachCohort,
	createAndAttachReminderEmailToCohort: mocks.createAndAttachCohort,
	detachReminderEmailFromCohort: mocks.detachCohort,
	getAllCohortReminderEmails: mocks.getAllCohortEmails,
	getCohortReminderEmails: mocks.getCohortEmails,
	getCohortReminderRecipients: mocks.getCohortRecipients,
	updateReminderEmailScheduleForCohort: mocks.updateCohortSchedule,
}))
vi.mock('@/coursebuilder/send-email', () => ({ sendAnEmail: mocks.send }))

import { cohortsRouter } from './cohorts'
import { eventsRouter } from './events'

const rules = {
	learner: [{ action: 'read', subject: 'Content' }],
	editor: [{ action: 'create', subject: 'Content' }],
	contributor: [
		{ action: 'create', subject: 'Content' },
		{ action: 'manage', subject: 'Content', conditions: { createdById: 'u1' } },
	],
	admin: [{ action: 'manage', subject: 'all' }],
} satisfies Record<string, NonNullable<Parameters<typeof createAppAbility>[0]>>

type Role = keyof typeof rules

function context(role: Role) {
	return {
		session: { user: { id: 'u1' } },
		ability: createAppAbility(rules[role]),
		headers: new Headers(),
		db: {},
	} as Parameters<typeof eventsRouter.createCaller>[0]
}

const ids = { eventId: 'event-1', emailId: 'email-1' }
const fields = {
	title: 'Reminder',
	subject: 'Hi {{ user.name }}',
	body: 'Body',
}

function eventCalls(role: Role) {
	const c = eventsRouter.createCaller(context(role))
	return {
		getEventReminderEmails: () => c.getEventReminderEmails({ eventId: ids.eventId }),
		getAllReminderEmails: () => c.getAllReminderEmails(),
		attachReminderEmailToEvent: () => c.attachReminderEmailToEvent(ids),
		detachReminderEmailFromEvent: () => c.detachReminderEmailFromEvent(ids),
		createAndAttachReminderEmailToEvent: () =>
			c.createAndAttachReminderEmailToEvent({
				eventId: ids.eventId,
				input: { fields },
			} as any),
		updateReminderEmailHours: () =>
			c.updateReminderEmailHours({ ...ids, hoursInAdvance: 24 }),
		updateReminderEmail: () =>
			c.updateReminderEmail({ ...ids, hoursInAdvance: 24, fields } as any),
		previewReminderEmail: () => c.previewReminderEmail(ids),
		sendReminderEmailNow: () => c.sendReminderEmailNow(ids),
	}
}

function cohortCalls(role: Role) {
	const c = cohortsRouter.createCaller(context(role))
	const cohortIds = { cohortId: 'cohort-1', emailId: ids.emailId }
	return {
		getCohortReminderEmails: () => c.getCohortReminderEmails({ cohortId: cohortIds.cohortId }),
		getAllCohortReminderEmails: () => c.getAllCohortReminderEmails(),
		attachReminderEmailToCohort: () => c.attachReminderEmailToCohort(cohortIds),
		detachReminderEmailFromCohort: () => c.detachReminderEmailFromCohort(cohortIds),
		createAndAttachReminderEmailToCohort: () =>
			c.createAndAttachReminderEmailToCohort({
				cohortId: cohortIds.cohortId,
				input: { fields },
			}),
		updateReminderEmailScheduleForCohort: () =>
			c.updateReminderEmailScheduleForCohort({ ...cohortIds, schedule: { hoursInAdvance: 24 } }),
		updateReminderEmailForCohort: () =>
			c.updateReminderEmailForCohort({ ...cohortIds, fields }),
		previewReminderEmail: () => c.previewReminderEmailForCohort(cohortIds),
		sendReminderEmailNow: () => c.sendReminderEmailNowForCohort(cohortIds),
	}
}

beforeEach(() => {
	vi.clearAllMocks()
	mocks.getCohort.mockResolvedValue({ fields: { title: 'Cohort', slug: 'cohort' } })
	mocks.getWorkshops.mockResolvedValue([])
	mocks.getCohortRecipients.mockResolvedValue([
		{ name: 'Buyer', email: 'buyer@example.test' },
	])
	mocks.getEvent.mockResolvedValue({
		fields: { title: 'Event', slug: 'event' },
	})
	mocks.getEmail.mockResolvedValue({ id: 'email-1', fields })
	mocks.getPurchasers.mockResolvedValue([
		{ name: 'Buyer', email: 'buyer@example.test' },
	])
})

describe.each([
	{ name: 'event', calls: eventCalls },
	{ name: 'cohort', calls: cohortCalls },
])('$name reminder email procedures', ({ calls }) => {
	describe.each(['learner', 'contributor', 'editor'] as const)('%s', (role) => {
		it.each(Object.entries(calls(role)))(
			'%s refuses access before reading, writing or sending',
			async (_name, run) => {
				await expect(run()).rejects.toMatchObject({ code: 'FORBIDDEN' })
				for (const fn of Object.values(mocks)) {
					expect(fn).not.toHaveBeenCalled()
				}
			},
		)
	})

	it('lets an admin preview recipients', async () => {
		const out = await calls('admin').previewReminderEmail()
		expect(out.recipientCount).toBe(1)
		expect(out.subject).toBe('Hi Buyer')
	})

	it('lets an admin send', async () => {
		const out = await calls('admin').sendReminderEmailNow()
		expect(out).toMatchObject({ sent: 1 })
		expect(mocks.send).toHaveBeenCalledTimes(1)
	})
})
