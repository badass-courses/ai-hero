import { courseBuilderAdapter, db } from '@/db'
import { resourceProgress } from '@/db/schema'
import { canCompleteLesson } from '@/lib/lesson-completion-access.server'
import { getLesson } from '@/lib/lesson-read-query'
import {
	addProgress,
	getModuleProgressForUser,
	sendInngestProgressEvent,
	setPlaybackPositionForResource,
	setProgressForResource,
} from '@/lib/progress'
import { getNextResource } from '@/lib/resources/get-next-resource'
import { getServerAuthSession } from '@/server/auth'
import { log } from '@/server/logger'
import { redactedErrorMessage } from '@/server/logger-utils'
import {
	createTRPCRouter,
	procedure,
	publicProcedure,
} from '@/trpc/api/trpc'
import { and, eq, inArray, isNotNull } from 'drizzle-orm'
import { z } from 'zod'

export const progressRouter = createTRPCRouter({
	/**
	 * Which of the given resources the signed-in user has completed. For a
	 * surface that shows lessons from a module other than the page's (lesson
	 * prerequisites), where the page's module progress does not cover them.
	 * One indexed read of the caller's own rows; null when signed out.
	 */
	completedOf: procedure
		.public({ reason: "Reads only the caller's own progress; null when signed out." })
		.output(z.array(z.string()).nullable())
		.input(z.object({ resourceIds: z.array(z.string()).min(1).max(50) }))
		.query(async ({ ctx, input }) => {
			const userId = ctx.session?.user?.id
			if (!userId) return null
			const rows = await db
				.select({ resourceId: resourceProgress.resourceId })
				.from(resourceProgress)
				.where(
					and(
						eq(resourceProgress.userId, userId),
						inArray(resourceProgress.resourceId, input.resourceIds),
						isNotNull(resourceProgress.completedAt),
					),
				)
			return rows.flatMap((row) => (row.resourceId ? [row.resourceId] : []))
		}),
	/**
	 * A module's completed lessons for the current user.
	 *
	 * Exists so a surface can render its structure from cached data and let the
	 * ✓ marks arrive separately. The hub sidebar's Skills entry used to await
	 * this on the server, which put a per-user, per-request query inside its
	 * Suspense boundary: every navigation re-suspended the whole entry and its
	 * fallback collapsed the tree, so a logged-in reader watched it close and
	 * reopen on the way to a page it was already open on.
	 *
	 * Returns empty progress when signed out, without a database read.
	 */
	moduleProgress: publicProcedure
		.input(z.object({ moduleIdOrSlug: z.string() }))
		.query(async ({ input }) => {
			return getModuleProgressForUser(input.moduleIdOrSlug)
		}),
	/**
	 * The lesson page's fire-and-forget writes (complete on end, the progress
	 * toggle, the playback position). They go over tRPC, not server actions:
	 * Next's router queues server actions with navigations, and one settling
	 * mid-navigation can replay the old page's tree over the new one.
	 * Both return null on failure or when signed out.
	 */
	setCompleted: publicProcedure
		.input(z.object({ resourceId: z.string(), isCompleted: z.boolean() }))
		.mutation(async ({ input }) => {
			return setProgressForResource(input)
		}),
	setPlaybackPosition: publicProcedure
		.input(z.object({ resourceId: z.string(), positionSeconds: z.number() }))
		.mutation(async ({ input }) => {
			return setPlaybackPositionForResource(input)
		}),
	add: publicProcedure
		.input(
			z.object({
				resourceId: z.string(),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			return addProgress(input)
		}),
	toggle: publicProcedure
		.input(
			z.object({
				lessonSlug: z.string(),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			const user = ctx.session?.user
			if (!user) return null

			try {
				const lesson = await getLesson(input.lessonSlug)
				if (!lesson) return { error: 'no lesson found' }

				const existing = await db.query.resourceProgress.findFirst({
					where: and(
						eq(resourceProgress.resourceId, lesson.id),
						eq(resourceProgress.userId, user.id),
					),
					columns: { completedAt: true },
				})
				// Clearing a mark is always allowed.
				if (!existing?.completedAt && !(await canCompleteLesson(lesson.id)))
					return null

				const progress = await courseBuilderAdapter.toggleLessonProgressForUser({
					userId: user.id,
					lessonId: lesson.id,
				})
				if (!progress) return { error: 'no progress found' }

				if (progress.completedAt) {
					await sendInngestProgressEvent({ user, lessonId: lesson.id })
				}

				return progress
			} catch (error) {
				await log.error('progress.complete.error', {
					operation: 'toggle',
					userId: user.id,
					lessonSlug: input.lessonSlug,
					error: error instanceof Error ? error.message : String(error),
				})
				let message = 'Unknown Error'
				if (error instanceof Error) message = error.message
				return { error: message }
			}
		}),
	getNextResource: publicProcedure
		.input(
			z.object({
				lessonId: z.string().nullish(),
				moduleSlug: z.string().nullish(),
			}),
		)
		.query(async ({ ctx, input }) => {
			const { moduleSlug, lessonId } = input
			if (!lessonId || !moduleSlug) {
				return null
			}
			if (input.moduleSlug) {
				return getNextResource(lessonId, moduleSlug)
			}
			return null
		}),
	getModuleProgressForUser: publicProcedure
		.input(
			z.object({
				moduleId: z.string().optional().nullable(),
			}),
		)
		.query(async ({ ctx, input }) => {
			const { session, ability } = await getServerAuthSession()
			const user = session?.user
			if (user && input.moduleId) {
				try {
					const moduleProgress =
						await getModuleProgressForUser(input.moduleId)
					return moduleProgress
				} catch (error) {
					await log.error('progress.update.error', {
						operation: 'get-module-progress',
						userId: user?.id,
						moduleId: input.moduleId,
						error: error instanceof Error ? error.message : String(error),
					})
					let message = 'Unknown Error'
					if (error instanceof Error) message = error.message
					return null
				}
			} else {
				return null
			}
		}),
	get: publicProcedure.query(async ({ ctx }) => {
		const user = ctx.session?.user
		if (!user) return []

		try {
			return (await courseBuilderAdapter.getLessonProgressForUser(user.id)) ?? []
		} catch (error) {
			await log.error('progress.update.error', {
				operation: 'get-progress',
				userId: user.id,
				error: redactedErrorMessage(error),
			})
			return []
		}
	}),
	clear: publicProcedure
		.input(
			z.object({
				lessons: z.array(
					z.object({
						id: z.string(),
						slug: z.string(),
					}),
				),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			const { session, ability } = await getServerAuthSession()
			const token = session?.user
			const lessons = input.lessons
			if (token) {
				try {
					await courseBuilderAdapter.clearLessonProgressForUser({
						userId: token.id as string,
						lessons: lessons,
					})
				} catch (error) {
					await log.error('progress.update.error', {
						operation: 'clear',
						userId: token?.id,
						lessonCount: input.lessons.length,
						error: error instanceof Error ? error.message : String(error),
					})
					let message = 'Unknown Error'
					if (error instanceof Error) message = error.message
					return { error: message }
				}
			}
		}),
})
