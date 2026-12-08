'use server'

import { revalidatePath } from 'next/cache'
import { db } from '@/db'
import { contentResource } from '@/db/schema'
import { RESOURCE_UPDATED_EVENT } from '@/inngest/events/resource-management'
import { inngest } from '@/inngest/inngest.server'
import { getServerAuthSession } from '@/server/auth'
import { eq } from 'drizzle-orm'

async function requireEditableEvent(eventId: string) {
	const { session, ability } = await getServerAuthSession()
	if (!session?.user || !ability.can('update', 'Content')) {
		throw new Error('Unauthorized')
	}

	if (typeof eventId !== 'string' || !eventId) {
		throw new Error('Invalid event ID')
	}
	const event = await db.query.contentResource.findFirst({
		where: eq(contentResource.id, eventId),
		columns: { id: true, type: true, deletedAt: true, fields: true },
	})
	if (event?.type !== 'event' || event.deletedAt) {
		throw new Error('Event not found')
	}
	return event
}

async function enqueueCalendarSync(eventId: string) {
	await inngest.send({
		name: RESOURCE_UPDATED_EVENT,
		data: { id: eventId, type: 'event' },
	})
}

export async function onEventSave(eventId: string) {
	const event = await requireEditableEvent(eventId)
	const slug = event.fields?.slug
	if (
		typeof slug !== 'string' ||
		!slug ||
		/[/\\]/.test(slug) ||
		slug === '.' ||
		slug === '..'
	) {
		throw new Error('Invalid event slug')
	}
	const path = `/events/${encodeURIComponent(slug)}`

	await enqueueCalendarSync(event.id)
	revalidatePath(path)
}

/** Backfill calendar sync for an existing event. */
export async function triggerCalendarSync(eventId: string) {
	const event = await requireEditableEvent(eventId)
	await enqueueCalendarSync(event.id)
	return { success: true, eventId: event.id }
}
