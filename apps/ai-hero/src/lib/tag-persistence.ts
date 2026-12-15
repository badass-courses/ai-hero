import 'server-only'

import { revalidateTag } from 'next/cache'
import { db } from '@/db'
import {
	contentResourceTag as contentResourceTagTable,
	tag as tagTable,
} from '@/db/schema'
import { and, eq } from 'drizzle-orm'

import { TagSchema, type Tag } from './tags'

// Persistence only. Each action, HTTP handler, or tRPC procedure authorizes
// its own caller before reaching these writers.
export async function insertTag(input: Tag): Promise<Tag> {
	const validatedInput = TagSchema.parse(input)
	await db.insert(tagTable).values(validatedInput)
	return validatedInput
}

export async function insertPostTag(postId: string, tagId: string) {
	// Retries should not create duplicate join rows. The natural key
	// (contentResourceId, tagId) does not have a unique constraint.
	const existing = await db.query.contentResourceTag.findFirst({
		where: and(
			eq(contentResourceTagTable.contentResourceId, postId),
			eq(contentResourceTagTable.tagId, tagId),
		),
	})
	if (existing) return

	await db.insert(contentResourceTagTable).values({
		contentResourceId: postId,
		tagId,
	})

	revalidateTag('posts', 'max')
	revalidateTag('tags', 'max')
}

export async function deletePostTag(postId: string, tagId: string) {
	await db
		.delete(contentResourceTagTable)
		.where(
			and(
				eq(contentResourceTagTable.contentResourceId, postId),
				eq(contentResourceTagTable.tagId, tagId),
			),
		)

	revalidateTag('posts', 'max')
	revalidateTag('tags', 'max')
}
