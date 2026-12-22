import type { DbExecutor } from '@/db/client'
import { contact } from '@/db/schema'
import { inArray } from 'drizzle-orm'

/**
 * The AI Hero user each contact is linked to, null when it has none. A
 * contact only drovr holds is absent.
 */
export async function readContactOwners(
	db: Pick<DbExecutor, 'select'>,
	contactIds: readonly string[],
): Promise<Map<string, string | null>> {
	if (contactIds.length === 0) return new Map()
	const rows = await db
		.select({ id: contact.id, userId: contact.userId })
		.from(contact)
		.where(inArray(contact.id, [...new Set(contactIds)]))
	return new Map(rows.map((row) => [row.id, row.userId ?? null]))
}
