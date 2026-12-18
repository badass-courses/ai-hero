import { verifiedDigestRecipient } from '@/lib/team-telemetry/digest-recipient'
import { weeklyDigestStore } from '@/lib/team-telemetry/digest-store'
import {
	methodResponse,
	privateHeaders as headers,
} from '@/lib/team-telemetry/methods'
import { resolvePrincipalForUserId } from '@/lib/team-telemetry/ports'
import { failure, sessionOnly } from '@/lib/team-telemetry/session'
import { log } from '@/server/logger'
import { assertCanReadTeam } from '@ai-hero/team-telemetry'
import { Effect } from 'effect'
import { z } from 'zod'

export const dynamic = 'force-dynamic'
const methods = 'GET, HEAD, OPTIONS, PUT'
export const OPTIONS = methodResponse(204, methods)
export const POST = methodResponse(405, methods)
export const PATCH = POST
export const DELETE = POST

export const GET = sessionOnly(async (userId) => {
	const principal = await resolvePrincipalForUserId(userId)
	const subscriptions =
		principal.kind === 'team_manager'
			? await weeklyDigestStore.listForUser(userId, principal.managedTeamIds)
			: []
	return Response.json({ ok: true, subscriptions }, { headers })
})

const preference = z
	.object({
		teamId: z.string().trim().min(1),
		enabled: z.boolean(),
		columnMode: z.enum(['percent', 'ratio', 'both']).default('percent'),
		includeBom: z.boolean().default(false),
	})
	.strict()

export const PUT = sessionOnly(async (userId, request) => {
	const parsed = preference.safeParse(await request.json().catch(() => null))
	if (!parsed.success) return failure(400)
	const { teamId, enabled } = parsed.data
	const principal = await resolvePrincipalForUserId(userId)
	if (
		await Effect.runPromise(
			Effect.isFailure(assertCanReadTeam(principal, teamId)),
		)
	)
		return failure(404)

	if (enabled) {
		if (!(await verifiedDigestRecipient(userId))) return failure(400)
		await weeklyDigestStore.upsert({
			...parsed.data,
			userId,
			updatedAt: new Date().toISOString(),
		})
	} else {
		await weeklyDigestStore.remove(teamId, userId)
	}
	await log.info('team_telemetry.weekly_digest.updated', {
		viewerId: userId,
		teamId,
		outcome: enabled ? 'enabled' : 'disabled',
	})
	return Response.json({ ok: true }, { headers })
})
