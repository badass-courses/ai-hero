import { canMutateOwnContent } from '@/ability'
import { contentResource } from '@/db/schema'
import type { Ability } from '@casl/ability'
import { and, eq, inArray, or, sql } from 'drizzle-orm'

import { getContentReadFilters } from './content-read-policy'

export function contentReadWhere(ability: Ability, userId?: string) {
	const { states, visibility } = getContentReadFilters(ability)
	const state = sql`JSON_EXTRACT (${contentResource.fields}, "$.state")`
	const visible = sql`JSON_EXTRACT (${contentResource.fields}, "$.visibility")`
	const ordinary = and(inArray(state, states), inArray(visible, visibility))
	if (!userId || !canMutateOwnContent(ability, userId)) return ordinary

	return or(
		ordinary,
		and(
			eq(contentResource.createdById, userId),
			inArray(state, ['draft', 'published']),
			inArray(visible, ['public', 'private', 'unlisted']),
		),
	)
}
