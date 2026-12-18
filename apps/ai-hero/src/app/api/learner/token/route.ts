import { randomUUID } from 'crypto'
import { NextResponse } from 'next/server'
import { db } from '@/db'
import { deviceAccessToken } from '@/db/schema'
import { deviceAccessTokenForInsert } from '@/server/device-token-store'
import {
	LEARNER_READ_SCOPE,
	LEARNER_TOKEN_TTL_MS,
	learnerTokenId,
} from '@/lib/learner-agent/identity'
import { clientNamesFor } from '@/lib/learner-agent/oauth/client-name'
import {
	learnerSignInOpen,
	RETIREMENT_COPY,
} from '@/lib/learner-agent/retirement'
import { readLearnerAgentStage } from '@/lib/learner-agent/retirement.server'
import { learnerSiteUrls } from '@/lib/learner-agent/site'
import { getServerAuthSession } from '@/server/auth'
import { deviceAccessTokenStatus } from '@/server/device-access-token'
import { log } from '@/server/logger'
import { and, eq, isNull } from 'drizzle-orm'
import { z } from 'zod'

export const dynamic = 'force-dynamic'

const NO_STORE = { 'Cache-Control': 'no-store' }

const respond = (body: unknown, status = 200) =>
	NextResponse.json(body, { status, headers: NO_STORE })

async function signedInUserId(request?: Request) {
	if (request?.headers.has('authorization')) return null
	const { session } = await getServerAuthSession()
	return session?.user?.id ?? null
}

const unauthorized = () =>
	respond(
		{ ok: false, error: 'Sign in to aihero.dev to manage agent tokens.' },
		401,
	)

/** Mints a `learner:read` token for the signed-in learner, shown once. */
export async function POST(request?: Request) {
	const userId = await signedInUserId(request)
	if (!userId) return unauthorized()
	if (!learnerSignInOpen(await readLearnerAgentStage()))
		return respond({ ok: false, error: RETIREMENT_COPY.signInClosed }, 403)

	const token = randomUUID()
	const expiresAt = new Date(Date.now() + LEARNER_TOKEN_TTL_MS)
	try {
		await db.insert(deviceAccessTokenForInsert).values({
			token,
			userId,
			scope: LEARNER_READ_SCOPE,
			clientName: 'learner-token',
			expiresAt,
			revokedAt: null,
		})
	} catch {
		void log.error('learner_agent.token.mint_failed', { userId })
		return respond(
			{ ok: false, error: 'Could not create a token. Try again.' },
			500,
		)
	}

	void log.info('learner_agent.token.minted', {
		userId,
		tokenId: learnerTokenId(token),
	})
	const site = learnerSiteUrls()
	return respond({
		ok: true,
		token,
		id: learnerTokenId(token),
		scope: LEARNER_READ_SCOPE,
		expiresAt: expiresAt.toISOString(),
		mcpUrl: site.mcpUrl,
		next_actions: [
			{
				description:
					'Give your agent this token as `Authorization: Bearer <token>` and point it at the MCP URL.',
				href: site.mcpUrl,
			},
		],
	})
}

/**
 * Lists the signed-in learner's agent tokens, without the tokens. OAuth
 * sign-ins and the token button mint the same rows, so this is the one list.
 */
export async function GET(request?: Request) {
	const userId = await signedInUserId(request)
	if (!userId) return unauthorized()

	const rows = await db.query.deviceAccessToken.findMany({
		where: and(
			eq(deviceAccessToken.userId, userId),
			eq(deviceAccessToken.scope, LEARNER_READ_SCOPE),
		),
		columns: {
			token: true,
			scope: true,
			createdAt: true,
			expiresAt: true,
			revokedAt: true,
		},
	})

	// The app that signed in through OAuth, once the clientName column exists.
	const clientNames = await clientNamesFor(
		userId,
		rows.map((row) => row.token),
	)

	const now = Date.now()
	const guide = learnerSiteUrls().instructionsUrl
	// Only this session-owned inventory gets a reason-specific remedy.
	return respond({
		ok: true,
		tokens: rows.map((row) => {
			const status = deviceAccessTokenStatus(row, now)
			const recovery =
				status === 'revoked'
					? `This token was revoked and cannot be reused. If you still need the connection, check ${guide} for how to set it up again.`
					: status === 'expired'
						? `This token expired. Check ${guide} for how to reconnect with a fresh token.`
						: null
			return {
				id: learnerTokenId(row.token),
				clientName: clientNames.get(row.token) ?? null,
				scope: row.scope,
				createdAt: row.createdAt?.toISOString() ?? null,
				expiresAt: row.expiresAt?.toISOString() ?? null,
				revokedAt: row.revokedAt?.toISOString() ?? null,
				...(recovery ? { recovery } : {}),
			}
		}),
	})
}

const RevokeSchema = z.object({ id: z.string().regex(/^[0-9a-f]{16}$/) })

/** Revokes one of the signed-in learner's agent tokens by its listed id. */
export async function DELETE(request: Request) {
	const userId = await signedInUserId(request)
	if (!userId) return unauthorized()

	const parsed = RevokeSchema.safeParse(await request.json().catch(() => null))
	if (!parsed.success)
		return respond({ ok: false, error: 'Send { "id": "<token id>" }.' }, 400)

	const rows = await db.query.deviceAccessToken.findMany({
		where: and(
			eq(deviceAccessToken.userId, userId),
			eq(deviceAccessToken.scope, LEARNER_READ_SCOPE),
			isNull(deviceAccessToken.revokedAt),
		),
		columns: { token: true },
	})
	const match = rows.find((row) => learnerTokenId(row.token) === parsed.data.id)
	if (!match)
		return respond({ ok: false, error: 'No active token with that id.' }, 404)

	await db
		.update(deviceAccessToken)
		.set({ revokedAt: new Date() })
		.where(
			and(
				eq(deviceAccessToken.token, match.token),
				eq(deviceAccessToken.userId, userId),
			),
		)

	void log.info('learner_agent.token.revoked', {
		userId,
		tokenId: parsed.data.id,
	})
	return respond({ ok: true, id: parsed.data.id })
}
