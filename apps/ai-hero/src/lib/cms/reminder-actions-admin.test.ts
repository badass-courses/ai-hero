import { createAppAbility } from '@/ability'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import * as cohort from './cohort-actions'
import * as event from './event-actions'

const mocks = vi.hoisted(() => ({
	auth: vi.fn(),
	findMany: vi.fn(),
	eventAttach: vi.fn(),
	eventDetach: vi.fn(),
	eventSchedule: vi.fn(),
	cohortAttach: vi.fn(),
	cohortDetach: vi.fn(),
	cohortSchedule: vi.fn(),
}))

vi.mock('@/db', () => ({
	db: {
		query: {
			contentResourceResource: { findMany: mocks.findMany },
		},
	},
}))
vi.mock('@/server/auth', () => ({ getServerAuthSession: mocks.auth }))
vi.mock('@/lib/events-query', () => ({
	attachReminderEmailToEvent: mocks.eventAttach,
	detachReminderEmailFromEvent: mocks.eventDetach,
	updateReminderEmailHours: mocks.eventSchedule,
	getEvent: vi.fn(),
}))
vi.mock('@/lib/cohorts-query', () => ({ getCohort: vi.fn() }))
vi.mock('@/lib/cohort-email-reminders-query', () => ({
	attachReminderEmailToCohort: mocks.cohortAttach,
	detachReminderEmailFromCohort: mocks.cohortDetach,
	updateReminderEmailScheduleForCohort: mocks.cohortSchedule,
}))
vi.mock('@/lib/resources-query', () => ({ updateResource: vi.fn() }))

beforeEach(() => {
	vi.resetAllMocks()
	mocks.auth.mockResolvedValue({
		session: { user: { id: 'contributor' } },
		ability: createAppAbility([
			{ action: 'manage', subject: 'Content', conditions: { createdById: 'contributor' } },
		]),
	})
	mocks.findMany.mockResolvedValue([])
})

describe.each([
	{
		type: 'event',
		list: event.listEventReminders,
		attach: event.attachEventReminder,
		detach: event.detachEventReminder,
		schedule: event.updateEventReminderSchedule,
		writes: [mocks.eventAttach, mocks.eventDetach, mocks.eventSchedule],
	},
	{
		type: 'cohort',
		list: cohort.listCohortReminders,
		attach: cohort.attachCohortReminder,
		detach: cohort.detachCohortReminder,
		schedule: cohort.updateCohortReminderSchedule,
		writes: [mocks.cohortAttach, mocks.cohortDetach, mocks.cohortSchedule],
	},
])('$type reminder actions', ({ list, attach, detach, schedule, writes }) => {
	const parentId = 'fixture-parent'
	const emailId = 'fixture-email'

	function invokeAll() {
		const delay = { hoursInAdvance: 24 }
		return [
			() => list(parentId),
			() => attach(parentId, emailId, delay),
			() => detach(parentId, emailId),
			() => schedule(parentId, emailId, delay),
		]
	}

	it('refuses all four actions even when the caller can manage their own content', async () => {
		for (const invoke of invokeAll()) {
			await expect(invoke()).rejects.toThrow('Unauthorized')
		}
		expect(mocks.findMany).not.toHaveBeenCalled()
		for (const write of writes) expect(write).not.toHaveBeenCalled()
	})

	it('lets a manage-all viewer read and write reminders', async () => {
		mocks.auth.mockResolvedValue({
			session: { user: { id: 'admin' } },
			ability: createAppAbility([{ action: 'manage', subject: 'all' }]),
		})
		for (const invoke of invokeAll()) await invoke()
		expect(mocks.findMany).toHaveBeenCalledOnce()
		for (const write of writes) expect(write).toHaveBeenCalledOnce()
	})
})
