import 'server-only'

import { db } from '@/db'
import { LearningTeamNotFoundError } from '@/lib/analytics/learning-teams-query'
import {
	filterOrganizationlessTeamIds,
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

import { resolveTeamTelemetryBearer } from './token'

export const unavailable = () => new TeamTelemetryUnavailableError()

export async function resolveManagedTeamIdsForUser(
	userId: string,
	purchases?: {
		managed: Awaited<ReturnType<typeof getTeamPurchasesForMember>>
		unlinked: Awaited<ReturnType<typeof getUnlinkedBulkPurchasesForUser>>
	},
) {
	const managed =
		purchases?.managed ?? (await getTeamPurchasesForMember(userId))
	const managedIds = managedTeamIds(managed)
	const managedSet = new Set(managedIds)
	const unlinked =
		purchases?.unlinked ??
		(await getUnlinkedBulkPurchasesForUser(userId, managed))
	// Match /team, resolved per canonical seat pool. An unlinked add-seat
	// purchase never grants access to a pool owned by an organization.
	const unlinkedCandidates = managedTeamIds(
		unlinked
			.filter(({ link }) => link === 'no-organization')
			.map(({ purchase }) => purchase),
	).filter((teamId) => !managedSet.has(teamId))
	const standaloneIds = unlinkedCandidates.length
		? await filterOrganizationlessTeamIds(
				(query) => db.execute(query),
				unlinkedCandidates,
			)
		: []
	return [...managedIds, ...standaloneIds]
}

export async function resolvePrincipalForUserId(
	userId: string,
): Promise<TelemetryPrincipal> {
	const ids = await resolveManagedTeamIdsForUser(userId)
	return ids.length
		? { kind: 'team_manager', userId, managedTeamIds: ids }
		: { kind: 'seat_holder', userId, ownTeamIds: [] }
}

export function bearerOnlyAuth(request: Request) {
	return Layer.succeed(TelemetryAuthPort, {
		resolve: () =>
			Effect.tryPromise({
				try: async () => {
					const caller = await resolveTeamTelemetryBearer(request)
					return typeof caller === 'string'
						? null
						: resolvePrincipalForUserId(caller.userId)
				},
				catch: unavailable,
			}),
	})
}

export function sessionOrBearerAuth(request: Request) {
	if (request.headers.has('authorization')) return bearerOnlyAuth(request)
	return Layer.succeed(TelemetryAuthPort, {
		resolve: () =>
			Effect.tryPromise({
				try: async () => {
					const { session } = await getServerAuthSession()
					const userId = session?.user?.id
					return userId ? resolvePrincipalForUserId(userId) : null
				},
				catch: unavailable,
			}),
	})
}

export const teamTelemetryReads = Layer.succeed(TelemetryReadPort, {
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

export const teamTelemetryAudit = Layer.succeed(TelemetryAuditPort, {
	record: ({ viewerId, surface, teamId, rowCount, format, weekKey }) =>
		Effect.tryPromise({
			try: () =>
				log.info('team.telemetry.read', {
					viewerId,
					surface,
					teamId,
					rowCount,
					format,
					...(weekKey ? { weekKey } : {}),
				}),
			catch: unavailable,
		}),
})

export function teamTelemetryLive(request: Request) {
	return Layer.mergeAll(
		sessionOrBearerAuth(request),
		teamTelemetryReads,
		teamTelemetryAudit,
	)
}
