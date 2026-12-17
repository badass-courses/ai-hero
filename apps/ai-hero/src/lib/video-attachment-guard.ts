import 'server-only'

import type { AppAbility } from '@/ability'
import { db, type DbExecutor } from '@/db'
import { contentResource } from '@/db/schema'
import { subject } from '@casl/ability'
import { eq } from 'drizzle-orm'

export class VideoAttachmentForbidden extends Error {
	constructor() {
		super('Unauthorized')
	}
}

/** A new video edge requires update access to the live video, not just its parent. */
export async function requireAttachableVideo({
	videoResourceId,
	ability,
	dbContext = db,
}: {
	videoResourceId: string
	ability: AppAbility
	dbContext?: DbExecutor
}) {
	const video = await dbContext.query.contentResource.findFirst({
		where: eq(contentResource.id, videoResourceId),
	})
	if (
		!video ||
		video.type !== 'videoResource' ||
		video.deletedAt !== null ||
		ability.cannot('update', subject('Content', { ...video, resources: [] }))
	) {
		throw new VideoAttachmentForbidden()
	}
}
