import { and, eq, isNull, sql } from 'drizzle-orm'
import { contentResource, contentResourceResource } from '../db/schema'
import { SIGNED_PLAYBACK_COHORT } from './signed-playback'

/** Which videos the operator script signs. No product/user reads. */
export function c5SignedPlaybackInventoryQuery() {
	return sql`
		WITH RECURSIVE tree AS (
			SELECT id, type, CAST(NULL AS CHAR(255)) AS workshopId,
				CAST(NULL AS CHAR(255)) AS lessonId, 0 AS depth
			FROM ${contentResource}
			WHERE id = ${SIGNED_PLAYBACK_COHORT} AND type = 'cohort' AND deletedAt IS NULL
			UNION ALL
			SELECT child.id, child.type,
				CASE WHEN child.type = 'workshop' THEN child.id ELSE tree.workshopId END,
				CASE WHEN child.type IN ('lesson', 'exercise', 'solution') THEN child.id ELSE tree.lessonId END,
				tree.depth + 1
			FROM tree
			JOIN ${contentResourceResource} edge ON edge.resourceOfId = tree.id AND edge.deletedAt IS NULL
			JOIN ${contentResource} child ON child.id = edge.resourceId AND child.deletedAt IS NULL
			WHERE tree.depth < 8 AND child.type IN ('workshop', 'section', 'lesson', 'exercise', 'solution', 'videoResource')
				AND COALESCE(edge.metadata->>'$.tier', '') <> 'free'
				AND (child.type NOT IN ('lesson', 'exercise', 'solution')
					OR COALESCE(child.fields->>'$.visibility', '') <> 'public')
		)
		SELECT DISTINCT video.id AS resourceId, tree.lessonId, tree.workshopId,
			video.fields->>'$.muxAssetId' AS assetId,
			video.fields->>'$.muxPlaybackId' AS publicPlaybackId,
			video.fields->>'$.muxSignedPlaybackId' AS signedPlaybackId,
			video.fields->>'$.muxSignedPlaybackAssetId' AS signedPlaybackAssetId
		FROM tree JOIN ${contentResource} video ON video.id = tree.id
		WHERE tree.type = 'videoResource' AND tree.lessonId IS NOT NULL AND tree.workshopId IS NOT NULL
	`
}

export type C5PlaybackRow = {
	resourceId: string
	lessonId: string
	workshopId: string
	assetId: string | null
	publicPlaybackId: string | null
	signedPlaybackId: string | null
	signedPlaybackAssetId: string | null
}

/** The page's own rule: a signed ID counts only for the asset it was made for. */
export const hasCurrentSignedId = (row: C5PlaybackRow) =>
	Boolean(row.signedPlaybackId && row.assetId) &&
	row.signedPlaybackAssetId === row.assetId

/**
 * Matches the video only while it is what the inventory read. A video replaced
 * or signed since then is left alone.
 */
export const unchangedSinceInventory = (row: C5PlaybackRow) =>
	and(
		eq(contentResource.id, row.resourceId),
		eq(contentResource.type, 'videoResource'),
		isNull(contentResource.deletedAt),
		sql`${contentResource.fields}->>'$.muxAssetId' = ${row.assetId}`,
		sql`COALESCE(${contentResource.fields}->>'$.muxSignedPlaybackId', '') = ${row.signedPlaybackId ?? ''}`,
		sql`COALESCE(${contentResource.fields}->>'$.muxSignedPlaybackAssetId', '') = ${row.signedPlaybackAssetId ?? ''}`,
	)
