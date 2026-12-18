import 'server-only'

import { db } from '@/db'
import { users } from '@/db/schema'
import { eq } from 'drizzle-orm'
import { z } from 'zod'

// Never trust a session snapshot, event payload or stored delivery address.
export async function verifiedDigestRecipient(userId: string) {
	const user = await db.query.users.findFirst({
		where: eq(users.id, userId),
		columns: { email: true, emailVerified: true },
	})
	if (!user?.emailVerified) return null
	const email = z.string().trim().email().safeParse(user.email)
	return email.success ? email.data : null
}
