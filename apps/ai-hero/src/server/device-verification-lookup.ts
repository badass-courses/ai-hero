import { db } from '@/db'
import { deviceVerifications } from '@/db/schema'
import { desc, eq } from 'drizzle-orm'

/**
 * Finds the one sign-in request a normalized user code names. A code shared by
 * two unexpired rows is ambiguous, so it counts as unknown. The row returned
 * can be expired; callers check that and choose what to say.
 */
export async function findDeviceVerification(userCode: string | undefined) {
	if (!userCode) return null
	// Latest expiry first: if the second row is still live, so is the first.
	const [verification, other] = await db.query.deviceVerifications.findMany({
		where: eq(deviceVerifications.userCode, userCode),
		orderBy: desc(deviceVerifications.expires),
		limit: 2,
	})
	if (!verification || (other && other.expires > new Date())) return null
	return verification
}
