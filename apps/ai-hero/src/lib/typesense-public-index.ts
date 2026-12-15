import { z } from 'zod'

import { TypesenseResourceSchema, type TypesenseResource } from './typesense'

export function isPublicPublished(
	fields: { state?: unknown; visibility?: unknown } | null | undefined,
): boolean {
	return fields?.state === 'published' && fields.visibility === 'public'
}

// Workshop/tutorial/list/cohort and event pages are public overviews. Their
// separately stored lessons and solutions are gated by placement/entitlement.
// Unknown types get metadata only until their public body contract is known.
const DESCRIPTION_SAFE_TYPES: ReadonlySet<string> = new Set([
	'article',
	'post',
	'dictionary',
	'dictionary-entry',
	'page',
	'list',
	'skill',
	'skill-changelog',
	'podcast',
	'playlist',
	'course',
])

export function canReturnDescription(...types: string[]): boolean {
	return types.every((type) => DESCRIPTION_SAFE_TYPES.has(type))
}

// Only these stored values may pass through a full-document replacement.
// Keep this separate from the schema used to parse public search responses.
export const StoredContentAssetsSchema = z.object({
	embedding: z.array(z.number().finite()).optional(),
	image: TypesenseResourceSchema.shape.image,
})

// Build metadata from the allowed fields, never from an old body or player.
export const PublicMetadataDocumentSchema = TypesenseResourceSchema.pick({
	id: true,
	title: true,
	slug: true,
	summary: true,
	state: true,
	visibility: true,
	type: true,
	published_at_timestamp: true,
	updated_at_timestamp: true,
	created_at_timestamp: true,
	popularity_30d: true,
	parentResources: true,
	has_video: true,
	free: true,
	course_ids: true,
	duration_seconds: true,
	container_title: true,
	workshop_slug: true,
	video_resource_id: true,
	thumbnail_time: true,
	mux_playback_id: true,
})

export function toPublicMetadataDocument(resource: TypesenseResource) {
	const metadata = PublicMetadataDocumentSchema.parse({
		...resource,
		parentResources: resource.parentResources?.filter(isPublicPublished),
		// The grid may still play a free-tier preview, but never a paid video.
		mux_playback_id: resource.free === true ? resource.mux_playback_id : null,
	})
	// The collection requires a description even when public metadata has no body.
	return { ...metadata, description: '' as const }
}
