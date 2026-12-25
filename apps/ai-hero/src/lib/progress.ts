'use server'

import { headers } from 'next/headers'
import { db } from '@/db'
import { resourceProgress } from '@/db/schema'
import { LESSON_COMPLETED_EVENT } from '@/inngest/events/lesson-completed'
import { sendWithRetry } from '@/inngest/send-with-retry'
import { getServerAuthSession } from '@/server/auth'
import { getLogContext, log } from '@/server/logger'
import { measureIfSlow } from '@/server/perf'
import { and, eq, sql } from 'drizzle-orm'

import { resourceProgressSchema } from '@coursebuilder/core/schemas'

import { canCompleteLesson } from './lesson-completion-access.server'
import { getRequiredModuleProgressForUser } from './required-module-progress-query'
import type { RequiredModuleProgress } from './required-module-progress'
import {
	mergePlaybackPositionFields,
	normalizePlaybackPosition,
	readPlaybackPosition,
} from './playback-position'

function getErrorMessage(error: unknown) {
	return error instanceof Error ? error.message : String(error)
}

async function getRequestId() {
	const contextId = getLogContext()?.requestId
	if (contextId) return contextId
	try {
		return (await headers()).get('x-vercel-id') ?? undefined
	} catch {
		return undefined
	}
}

async function setResourceProgressForUser({
	resourceId,
	completedAt,
}: {
	resourceId: string
	completedAt: Date | null
}) {
	const user = await getUser()
	if (!user) return null
	const now = new Date()
	const existingProgress = await db.query.resourceProgress.findFirst({
		where: and(
			eq(resourceProgress.resourceId, resourceId),
			eq(resourceProgress.userId, user.id),
		),
	})

	// Clearing a mark is always allowed, and a mark already made stays as it is.
	if (completedAt && !(await canCompleteLesson(resourceId))) {
		return existingProgress?.completedAt
			? resourceProgressSchema.parse(existingProgress)
			: null
	}

	if (existingProgress) {
		await db
			.update(resourceProgress)
			.set({ completedAt, updatedAt: now })
			.where(
				and(
					eq(resourceProgress.resourceId, resourceId),
					eq(resourceProgress.userId, user.id),
				),
			)
	} else if (completedAt) {
		await db.insert(resourceProgress).values({
			userId: user.id,
			resourceId,
			completedAt,
			updatedAt: now,
		})
	} else {
		return null
	}

	const progress = {
		userId: user.id,
		resourceId,
		completedAt,
		updatedAt: now,
	}

	if (!completedAt) return null

	// The row is saved. A send failure must not turn it into a failed save.
	try {
		await sendInngestProgressEvent({
			user,
			lessonId: resourceId,
		})
	} catch (error) {
		void log.warn('progress.inngest_send_failed', {
			requestId: await getRequestId(),
			resourceId,
			error: getErrorMessage(error),
		})
	}

	return resourceProgressSchema.parse(progress)
}

async function getUser() {
	const { session } = await getServerAuthSession()
	return session?.user ?? null
}

export async function addProgress({ resourceId }: { resourceId: string }) {
	try {
		return setProgressForResource({ resourceId, isCompleted: true })
	} catch (error) {
		let message = 'Unknown Error'
		if (error instanceof Error) message = error.message
		void log.error('progress.add.error', {
			resourceId,
			error: message,
		})
		return { error: message }
	}
}

export async function setProgressForResource({
	resourceId,
	isCompleted,
}: {
	resourceId: string
	isCompleted: boolean
}) {
	try {
		const progress = await setResourceProgressForUser({
			resourceId: resourceId,
			completedAt: isCompleted ? new Date() : null,
		})
		return resourceProgressSchema.nullable().parse(progress)
	} catch (error) {
		let message = 'Unknown Error'
		if (error instanceof Error) message = error.message
		void log.error('progress.set.error', {
			requestId: await getRequestId(),
			resourceId,
			isCompleted,
			error: message,
		})
		return null
	}
}

export async function getPlaybackPositionForResource(
	resourceId: string,
): Promise<number | null> {
	const user = await getUser()
	if (!user) return null

	const progress = await db.query.resourceProgress.findFirst({
		where: and(
			eq(resourceProgress.resourceId, resourceId),
			eq(resourceProgress.userId, user.id),
		),
		columns: { fields: true },
	})

	return readPlaybackPosition(progress?.fields)
}

export async function setPlaybackPositionForResource({
	resourceId,
	positionSeconds,
}: {
	resourceId: string
	positionSeconds: number
}): Promise<number | null> {
	try {
		const normalizedPosition = normalizePlaybackPosition(positionSeconds)
		if (normalizedPosition === null) return null

		const user = await getUser()
		if (!user) return null

		const now = new Date()
		await db
			.insert(resourceProgress)
			.values({
				userId: user.id,
				resourceId,
				fields: mergePlaybackPositionFields(null, normalizedPosition),
				completedAt: null,
				updatedAt: now,
			})
			.onDuplicateKeyUpdate({
				set: {
					// Patch only the position, preserving completion and other fields.
					fields: sql`JSON_SET(COALESCE(${resourceProgress.fields}, JSON_OBJECT()), '$.playbackPositionSeconds', ${normalizedPosition})`,
					updatedAt: now,
				},
			})

		return normalizedPosition
	} catch (error) {
		void log.error('progress.playback-position.set.error', {
			resourceId,
			error: getErrorMessage(error),
		})
		return null
	}
}

export async function sendInngestProgressEvent({
	user,
	lessonId,
	lessonSlug,
}: {
	user: any
	lessonId: string
	lessonSlug?: string
}) {
	// TODO: execute a function that will email after a debounce to encourage
	await sendWithRetry({
		name: LESSON_COMPLETED_EVENT,
		data: {
			lessonId: lessonId,
		},
		user,
	})
}

export async function getModuleProgressForUser(
	moduleIdOrSlug: string,
): Promise<RequiredModuleProgress | null> {
	return measureIfSlow({
		event: 'perf.module-progress.fetch.slow',
		spanName: 'module-progress.fetch',
		thresholdMs: 100,
		data: { moduleIdOrSlug },
		operation: async () => {
			const user = await getUser()
			if (!user) {
				return {
					completedLessons: [],
					nextResource: null,
					percentCompleted: 0,
					completedLessonsCount: 0,
					totalLessonsCount: 0,
				}
			}

			return getRequiredModuleProgressForUser(user.id, moduleIdOrSlug)
		},
	})
}
