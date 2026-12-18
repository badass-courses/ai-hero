import 'server-only'

import { createHash } from 'node:crypto'
import { db } from '@/db'
import { deviceAccessToken } from '@/db/schema'
import { PERSONAL_ACCESS_TOKEN_PREFIX } from '@/lib/personal-access-tokens'
import { isDeviceAccessTokenActive } from '@/server/device-access-token'
import { eq } from 'drizzle-orm'

export const TEAM_TELEMETRY_READ_SCOPE = 'team:telemetry:read'
export const TEAM_TELEMETRY_TOKEN_TTL_MS = 90 * 24 * 60 * 60 * 1000

export const teamTelemetryTokenId = (token: string) =>
	createHash('sha256').update(token).digest('hex').slice(0, 16)

export async function resolveTeamTelemetryBearer(
	request: Request,
): Promise<
	'anonymous' | 'invalid' | { kind: 'token'; userId: string; tokenId: string }
> {
	const header = request.headers.get('authorization')
	if (header === null) return 'anonymous'
	const token = /^Bearer\s+(\S+)$/i.exec(header.trim())?.[1]
	if (
		!token ||
		token.startsWith('pat_') ||
		token.startsWith(`${PERSONAL_ACCESS_TOKEN_PREFIX}_`)
	)
		return 'invalid'

	const row = await db.query.deviceAccessToken.findFirst({
		where: eq(deviceAccessToken.token, token),
		columns: {
			userId: true,
			scope: true,
			createdAt: true,
			expiresAt: true,
			revokedAt: true,
		},
	})
	if (
		row?.scope !== TEAM_TELEMETRY_READ_SCOPE ||
		!isDeviceAccessTokenActive(row)
	)
		return 'invalid'
	return {
		kind: 'token',
		userId: row.userId,
		tokenId: teamTelemetryTokenId(token),
	}
}
