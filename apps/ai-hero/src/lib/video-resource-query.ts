'use server'

import { courseBuilderAdapter, db } from '@/db'
import { contentResource, contentResourceResource } from '@/db/schema'
import { env } from '@/env.mjs'
import {
	VIDEO_ATTACHED_EVENT,
	VIDEO_DETACHED_EVENT,
} from '@/inngest/events/video-attachment'
import { inngest } from '@/inngest/inngest.server'
import { requireContentUpdate } from '@/lib/content-edit-guard'
import {
	invalidateLessonTranscript,
	lessonTranscriptTag,
} from '@/lib/lesson-transcript-cache'
import { getVideoResource as readVideoResource } from '@/lib/video-resource-read'
import { requireAttachableVideo } from '@/lib/video-attachment-guard'
import { getServerAuthSession } from '@/server/auth'
import { log } from '@/server/logger'
import { and, eq, notExists, notInArray, or, sql } from 'drizzle-orm'

export async function getVideoResource(id: string | null | undefined) {
	const { session, ability } = await getServerAuthSession()
	if (
		!session?.user ||
		(!ability.can('create', 'Content') && !ability.can('update', 'Content'))
	) {
		throw new Error('Unauthorized')
	}

	return readVideoResource(id)
}

/**
 * Attaches a video resource to an owning resource, replacing any existing
 * videoResource child — the safe-swap behind "Use as primary video" and the
 * Media tab's "Set as primary". Generic over the owner despite the legacy
 * `postId` name: the join write (`resourceOfId`) and the Inngest
 * attach/detach events (PartyKit room = the owner's id) work identically for
 * posts, lessons, solutions, and skill changelogs.
 *
 * Requires update permission on both the owning resource and the incoming
 * video. The CMS calls this directly, and tRPC delegates to the same action.
 *
 * @param postId - The ID of the owning resource (post/lesson/solution/…)
 * @param videoResourceId - The ID of the video resource to attach
 * @returns True if successful, false otherwise
 */
export async function attachVideoResourceToPost(
	postId: string,
	videoResourceId: string,
) {
	const { session, ability } = await getServerAuthSession()
	if (
		!session?.user ||
		typeof postId !== 'string' ||
		!postId ||
		typeof videoResourceId !== 'string' ||
		!videoResourceId
	) {
		throw new Error('Unauthorized')
	}
	await requireContentUpdate([postId])
	await requireAttachableVideo({ videoResourceId, ability })

	try {
		// First, check if the post already has a video resource attached
		const existingVideoResources =
			await db.query.contentResourceResource.findMany({
				where: and(
					eq(contentResourceResource.resourceOfId, postId),
					eq(
						sql`(SELECT type FROM ${contentResource} WHERE id = ${contentResourceResource.resourceId})`,
						'videoResource',
					),
				),
				with: {
					resource: true,
				},
			})

		const transcriptTag = lessonTranscriptTag(postId)

		// If there are existing video resources, detach them
		if (existingVideoResources.length > 0) {
			for (const existingResource of existingVideoResources) {
				await db
					.delete(contentResourceResource)
					.where(
						and(
							eq(contentResourceResource.resourceOfId, postId),
							eq(
								contentResourceResource.resourceId,
								existingResource.resourceId,
							),
						),
					)

				invalidateLessonTranscript(transcriptTag)
				await log.info('post.video.detached', {
					postId,
					videoResourceId: existingResource.resourceId,
				})

				// Send Inngest event for video detachment
				try {
					await inngest.send({
						name: VIDEO_DETACHED_EVENT,
						data: {
							postId,
							videoResourceId: existingResource.resourceId,
						},
					})
				} catch (error) {
					await log.error('post.video.detach.inngest.failed', {
						error: error instanceof Error ? error.message : String(error),
						stack: error instanceof Error ? error.stack : undefined,
						postId,
						videoResourceId: existingResource.resourceId,
					})
				}
			}
		}

		// Now attach the new video resource
		await db
			.insert(contentResourceResource)
			.values({ resourceOfId: postId, resourceId: videoResourceId })
		invalidateLessonTranscript(transcriptTag)

		await log.info('post.video.attached', {
			postId,
			videoResourceId,
		})

		// Send Inngest event for video attachment
		try {
			await inngest.send({
				name: VIDEO_ATTACHED_EVENT,
				data: {
					postId,
					videoResourceId,
				},
			})
		} catch (error) {
			await log.error('post.video.attach.inngest.failed', {
				error: error instanceof Error ? error.message : String(error),
				stack: error instanceof Error ? error.stack : undefined,
				postId,
				videoResourceId,
			})
		}

		return true
	} catch (error) {
		await log.error('post.video.attach.failed', {
			error: error instanceof Error ? error.message : String(error),
			stack: error instanceof Error ? error.stack : undefined,
			postId,
			videoResourceId,
		})
		return false
	}
}

/**
 * Detaches a video resource from an owning resource. Generic over the owner
 * despite the legacy `postId` name (see `attachVideoResourceToPost`).
 * Requires edit permission on the owning resource.
 *
 * @param postId - The ID of the owning resource (post/lesson/solution/…)
 * @param videoResourceId - The ID of the video resource to detach
 * @returns True if successful, false otherwise
 */
export async function detachVideoResourceFromPost(
	postId: string,
	videoResourceId: string,
) {
	const { session, ability } = await getServerAuthSession()
	if (!postId || !session?.user || !ability.can('update', 'Content')) {
		throw new Error('Unauthorized')
	}
	await requireContentUpdate([postId])

	try {
		await db
			.delete(contentResourceResource)
			.where(
				and(
					eq(contentResourceResource.resourceOfId, postId),
					eq(contentResourceResource.resourceId, videoResourceId),
				),
			)
		invalidateLessonTranscript(lessonTranscriptTag(postId))

		await log.info('post.video.detached', {
			postId,
			videoResourceId,
		})

		// Send Inngest event for video detachment
		try {
			await inngest.send({
				name: VIDEO_DETACHED_EVENT,
				data: {
					postId,
					videoResourceId,
				},
			})
		} catch (error) {
			await log.error('post.video.detach.inngest.failed', {
				error: error instanceof Error ? error.message : String(error),
				stack: error instanceof Error ? error.stack : undefined,
				postId,
				videoResourceId,
			})
		}

		return true
	} catch (error) {
		await log.error('post.video.detach.failed', {
			error: error instanceof Error ? error.message : String(error),
			stack: error instanceof Error ? error.stack : undefined,
			postId,
			videoResourceId,
		})
		return false
	}
}

/** JSON_UNQUOTE(JSON_EXTRACT(…)) yields the STRING 'null' for JSON null. */
function jsonString(value: string | null | undefined): string | null {
	return value != null && value !== 'null' && value !== '' ? value : null
}

/**
 * One video's full detail for the cms Media/Video surfaces
 * (`videoLibrary.get` → the kit's `VideoDetail`). Built server-side (rather
 * than in the client binding) because `muxHref` needs server-only env: with
 * BOTH `MUX_ORGANIZATION_ID` and `MUX_ENVIRONMENT_ID` set (and a Mux asset),
 * it becomes the dashboard deep link behind "Open in Mux ↗"; unset env →
 * omitted → the link is hidden.
 *
 * The adapter's `getVideoResource` SELECTs a fixed field list that predates
 * titles/resolution, so those two ride a single-row JSON read (no sort, no
 * Vitess risk).
 */
export async function getVideoResourceMediaDetail(videoResourceId: string) {
	const { session, ability } = await getServerAuthSession()
	if (!session?.user || !ability.can('create', 'Content')) {
		throw new Error('Unauthorized')
	}

	const video = await courseBuilderAdapter.getVideoResource(videoResourceId)
	if (!video) return null

	const extras = await db
		.select({
			title: sql<
				string | null
			>`JSON_UNQUOTE(JSON_EXTRACT(${contentResource.fields}, '$.title'))`,
			resolution: sql<
				string | null
			>`JSON_UNQUOTE(JSON_EXTRACT(${contentResource.fields}, '$.max_stored_resolution'))`,
		})
		.from(contentResource)
		.where(eq(contentResource.id, videoResourceId))
		.then((rows) => rows[0])

	const org = env.MUX_ORGANIZATION_ID
	const environment = env.MUX_ENVIRONMENT_ID
	const muxAssetId = video.muxAssetId ?? null

	return {
		id: video.id,
		state: video.state,
		muxPlaybackId: video.muxPlaybackId ?? null,
		title: jsonString(extras?.title) ?? video.title ?? null,
		duration: video.duration ?? null,
		transcript: video.transcript ?? null,
		muxAssetId,
		muxHref:
			muxAssetId && org && environment
				? `https://dashboard.mux.com/organizations/${org}/environments/${environment}/video/assets/${muxAssetId}`
				: null,
		createdAt: video.createdAt ?? null,
		resolution: jsonString(extras?.resolution),
		// Seeds the Media tab's chapters editor (`media.videoDetailSlot`) — the
		// adapter already SELECTs and parses `$.chapters`, so this is free.
		chapters: video.chapters ?? null,
	}
}

/**
 * Rename a videoResource (`videoLibrary.rename` — the preview dialog's
 * inline rename). Persists `fields.title` (already on the core
 * `VideoResourceSchema`); an empty/whitespace title clears it back to null
 * so the id-as-filename fallback returns.
 */
export async function renameVideoResource(
	videoResourceId: string,
	title: string,
) {
	const { session, ability } = await getServerAuthSession()
	if (!session?.user || !ability.can('update', 'Content')) {
		throw new Error('Unauthorized')
	}
	// Per record, not per type (security desk sec-050).
	await requireContentUpdate([videoResourceId])

	const trimmed = title.trim()
	await courseBuilderAdapter.updateContentResourceFields({
		id: videoResourceId,
		fields: { title: trimmed.length > 0 ? trimmed : null },
	})

	await log.info('video-resource.renamed', {
		videoResourceId,
		title: trimmed,
	})
}
