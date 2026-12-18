import { randomUUID } from 'node:crypto'
import { db } from '@/db'
import { deviceAccessToken } from '@/db/schema'
import { env } from '@/env.mjs'
import { isPreviewDeployment } from '@/lib/preview-deployment.mjs'
import {
	methodResponse,
	privateHeaders as headers,
} from '@/lib/team-telemetry/methods'
import { resolvePrincipalForUserId } from '@/lib/team-telemetry/ports'
import {
	TEAM_TELEMETRY_READ_SCOPE as scope,
	TEAM_TELEMETRY_TOKEN_TTL_MS,
	teamTelemetryTokenId,
} from '@/lib/team-telemetry/token'
import { getServerAuthSession } from '@/server/auth'
import {
	deviceAccessTokenStatus,
	isDeviceAccessTokenActive,
} from '@/server/device-access-token'
import { deviceAccessTokenForInsert } from '@/server/device-token-store'
import { log } from '@/server/logger'
import { and, eq, gt, isNull } from 'drizzle-orm'
import { z } from 'zod'

export const dynamic = 'force-dynamic'
const methods = 'DELETE, GET, HEAD, OPTIONS, POST'
export const OPTIONS = methodResponse(204, methods)
export const PUT = methodResponse(405, methods)
export const PATCH = PUT

const failure = (status: number) => new Response(null, { status, headers })

function sessionOnly(
	action: (userId: string, request: Request) => Promise<Response>,
) {
	return async (request: Request) => {
		if (isPreviewDeployment()) return failure(404)
		if (request.headers.has('authorization')) return failure(401)
		try {
			const { session } = await getServerAuthSession()
			const userId = session?.user?.id
			return userId ? await action(userId, request) : failure(401)
		} catch {
			// Database errors can include query parameters, including raw tokens.
			return failure(503)
		}
	}
}

export const POST = sessionOnly(async (userId) => {
	const principal = await resolvePrincipalForUserId(userId)
	if (principal.kind !== 'team_manager') return failure(403)

	const token = randomUUID()
	const id = teamTelemetryTokenId(token)
	const expiresAt = new Date(Date.now() + TEAM_TELEMETRY_TOKEN_TTL_MS)
	await db.insert(deviceAccessTokenForInsert).values({
		token,
		userId,
		scope,
		clientName: 'team-telemetry-token',
		expiresAt,
		revokedAt: null,
	})
	await log.info('team_telemetry.token.minted', { userId, tokenId: id })
	const base = (env.NEXT_PUBLIC_URL || 'https://www.aihero.dev').replace(
		/\/+$/,
		'',
	)
	return Response.json(
		{
			ok: true,
			token,
			id,
			scope,
			expiresAt,
			apiUrl: `${base}/api/team-telemetry`,
			mcpUrl: `${base}/mcp/team`,
		},
		{ headers },
	)
})

const owned = (userId: string) =>
	and(eq(deviceAccessToken.userId, userId), eq(deviceAccessToken.scope, scope))

function inventory(userId: string) {
	return db.query.deviceAccessToken.findMany({
		where: owned(userId),
		columns: { token: true, createdAt: true, expiresAt: true, revokedAt: true },
	})
}

export const GET = sessionOnly(async (userId) => {
	const rows = await inventory(userId)
	const now = Date.now()
	const tokens = rows.map((row) => ({
		id: teamTelemetryTokenId(row.token),
		scope,
		createdAt: row.createdAt,
		expiresAt: row.expiresAt,
		revokedAt: row.revokedAt,
		status: deviceAccessTokenStatus(row, now),
	}))
	return Response.json({ ok: true, tokens }, { headers })
})

const revoke = z.object({ id: z.string().regex(/^[0-9a-f]{16}$/) }).strict()

export const DELETE = sessionOnly(async (userId, request) => {
	const parsed = revoke.safeParse(await request.json().catch(() => null))
	if (!parsed.success) return failure(400)
	const { id } = parsed.data
	const rows = await inventory(userId)
	const match = rows.find((row) => teamTelemetryTokenId(row.token) === id)
	if (!match || !isDeviceAccessTokenActive(match)) return failure(404)

	const now = new Date()
	const result = await db
		.update(deviceAccessToken)
		.set({ revokedAt: now })
		.where(
			and(
				owned(userId),
				eq(deviceAccessToken.token, match.token),
				isNull(deviceAccessToken.revokedAt),
				gt(deviceAccessToken.expiresAt, now),
			),
		)
	if (result.rowsAffected !== 1) return failure(404)
	await log.info('team_telemetry.token.revoked', { userId, tokenId: id })
	return Response.json({ ok: true, id }, { headers })
})
