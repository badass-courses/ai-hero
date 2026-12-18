import 'server-only'

import { db } from '@/db'
import { LearningTeamNotFoundError } from '@/lib/analytics/learning-teams-query'
import {
	listTelemetryTeams,
	readTeamTelemetry,
} from '@/lib/analytics/team-telemetry-query'
import { managedTeamIds } from '@/lib/team-progress'
import {
	getTeamPurchasesForMember,
	getUnlinkedBulkPurchasesForUser,
} from '@/lib/team-purchases'
import { getServerAuthSession } from '@/server/auth'
import { log } from '@/server/logger'
import {
	assertCanReadTeam,
	TeamTelemetryNotFoundError,
	TeamTelemetryUnavailableError,
	TelemetryAuditPort,
	TelemetryAuthPort,
	TelemetryReadPort,
	type TelemetryPrincipal,
} from '@ai-hero/team-telemetry'
import { Effect, Layer } from 'effect'

const unavailable = () => new TeamTelemetryUnavailableError()

async function sessionPrincipal(): Promise<TelemetryPrincipal | null> {
	const { session } = await getServerAuthSession()
	const userId = session?.user?.id
	if (!userId) return null

	const managed = await getTeamPurchasesForMember(userId)
	const unlinked = await getUnlinkedBulkPurchasesForUser(userId, managed)
	// Match /team. A buyer who handed off management no longer has access.
	const ids = managedTeamIds([
		...managed,
		...unlinked
			.filter(({ link }) => link === 'no-organization')
			.map(({ purchase }) => purchase),
	])
	return { kind: 'team_manager', userId, managedTeamIds: ids }
}

function sessionAuth(request: Request) {
	return Layer.succeed(TelemetryAuthPort, {
		// Bearer credentials need their own team scope. Never fall back to a cookie.
		resolve: () =>
			request.headers.has('authorization')
				? Effect.succeed(null)
				: Effect.tryPromise({ try: sessionPrincipal, catch: unavailable }),
	})
}

const reads = Layer.succeed(TelemetryReadPort, {
	listTeams: (principal) =>
		Effect.tryPromise({
			try: () =>
				listTelemetryTeams(
					(query) => db.execute(query),
					principal.kind === 'team_manager' ? principal.managedTeamIds : [],
				),
			catch: unavailable,
		}),
	readTeam: Effect.fn('Telemetry.readTeam')(function* (
		principal: TelemetryPrincipal,
		teamId: string,
	) {
		yield* assertCanReadTeam(principal, teamId)
		return yield* Effect.tryPromise({
			try: () =>
				readTeamTelemetry((query) => db.execute(query), teamId, new Date()),
			catch: (error) =>
				error instanceof LearningTeamNotFoundError
					? new TeamTelemetryNotFoundError()
					: unavailable(),
		})
	}),
})

const audit = Layer.succeed(TelemetryAuditPort, {
	record: ({ viewerId, surface, teamId, rowCount, format }) =>
		Effect.tryPromise({
			try: () =>
				log.info('team.telemetry.read', {
					viewerId,
					surface,
					teamId,
					rowCount,
					format,
				}),
			catch: unavailable,
		}),
})

export function teamTelemetryLive(request: Request) {
	return Layer.mergeAll(sessionAuth(request), reads, audit)
}
