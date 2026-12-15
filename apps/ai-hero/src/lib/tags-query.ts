'use server'

import { revalidateTag } from 'next/cache'
import { db } from '@/db'
import { tag as tagTable } from '@/db/schema'
import { getServerAuthSession } from '@/server/auth'
import { eq } from 'drizzle-orm'
import { z } from 'zod'

import { insertTag } from './tag-persistence'
import { Tag, TagSchema } from './tags'

export async function getTags(): Promise<Tag[]> {
	const tags = await db.query.tag.findMany()
	return z.array(TagSchema).parse(tags)
}

async function requireTagAdmin() {
	const { session, ability } = await getServerAuthSession()
	if (!session?.user || !ability.can('manage', 'all')) {
		throw new Error('Unauthorized')
	}
}

type CreateTagInput = z.infer<typeof TagSchema>

export async function createTag(input: CreateTagInput): Promise<Tag> {
	await requireTagAdmin()
	return insertTag(input)
}

type UpdateTagInput = z.infer<typeof TagSchema>

export async function updateTag(input: UpdateTagInput): Promise<Tag> {
	await requireTagAdmin()
	const validatedInput = TagSchema.parse(input)

	await db
		.update(tagTable)
		.set(validatedInput)
		.where(eq(tagTable.id, validatedInput.id))

	revalidateTag('tags', 'max')
	return validatedInput
}
