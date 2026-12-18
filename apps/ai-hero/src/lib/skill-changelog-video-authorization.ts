import 'server-only'

import type { AppAbility } from '@/ability'

import {
	inspectChangelogVideoEmbeds,
	type ChangelogVideoEmbeds,
} from './skill-changelog-video-embeds'
import {
	requireAttachableVideo,
	VideoAttachmentForbidden,
} from './video-attachment-guard'

export class InvalidChangelogMdx extends Error {
	constructor() {
		super('Invalid changelog MDX body')
	}
}

export async function requireAttachableChangelogBody({
	body,
	ability,
	allowEmbeds = true,
}: {
	body: unknown
	ability: AppAbility
	allowEmbeds?: boolean
}) {
	if (typeof body !== 'string') return
	const embeds = inspectChangelogVideoEmbeds(body)
	if (
		!allowEmbeds &&
		(embeds.kind === 'video' || embeds.kind === 'unresolved')
	) {
		throw new VideoAttachmentForbidden()
	}
	await requireAttachableChangelogEmbeds({ embeds, ability })
}

export async function requireAttachableChangelogEmbeds({
	embeds,
	ability,
}: {
	embeds: ChangelogVideoEmbeds
	ability: AppAbility
}) {
	if (embeds.kind === 'invalid-mdx') throw new InvalidChangelogMdx()
	if (embeds.kind === 'unresolved') throw new VideoAttachmentForbidden()
	if (embeds.kind === 'video') {
		for (const videoResourceId of embeds.ids) {
			await requireAttachableVideo({ videoResourceId, ability })
		}
	}
}
