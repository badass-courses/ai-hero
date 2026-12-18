import 'server-only'

import type { AppAbility } from '@/ability'
import type { DbExecutor } from '@/db'

import { inspectBodyVideoEmbeds } from './body-video-embeds'
import {
	requireAttachableVideo,
	VideoAttachmentForbidden,
} from './video-attachment-guard'

export class BodyVideoScopeRequired extends VideoAttachmentForbidden {}

export type BodyVideoPolicy = {
	ability: AppAbility
	allowEmbeds?: boolean
}

// Each of these fields can reach compileMDX. Undefined, null, and unchanged
// fields do not introduce an attachment, including on metadata-only saves.
const renderedFields = ['body', 'forTeamsBody', 'attendeeInstructions'] as const

export async function requireAttachableBodyVideos({
	previous,
	changes,
	ability,
	allowEmbeds = true,
	dbContext,
}: BodyVideoPolicy & {
	previous?: Record<string, unknown> | null
	changes?: Record<string, unknown> | null
	dbContext?: DbExecutor
}) {
	const admin = ability.can('manage', 'all')
	if (admin && allowEmbeds) return

	const ids = new Set<string>()
	for (const field of renderedFields) {
		const body = changes?.[field]
		if (typeof body !== 'string' || body === previous?.[field]) continue
		const embeds = inspectBodyVideoEmbeds(body)
		if (embeds.kind === 'none') continue
		if (!allowEmbeds) throw new BodyVideoScopeRequired()
		if (embeds.kind === 'unresolved') throw new VideoAttachmentForbidden()
		for (const id of embeds.ids) ids.add(id)
	}

	for (const videoResourceId of ids) {
		await requireAttachableVideo({ videoResourceId, ability, dbContext })
	}
}
