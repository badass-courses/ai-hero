import { Context, Effect, Schema } from 'effect'

import type {
	TeamTelemetryReport,
	TelemetryPrincipal,
	TelemetryTeam,
} from './domain.js'

export class TeamTelemetryNotFoundError extends Schema.TaggedError<TeamTelemetryNotFoundError>()(
	'TeamTelemetryNotFoundError',
	{},
) {}

export class TeamTelemetryUnavailableError extends Schema.TaggedError<TeamTelemetryUnavailableError>()(
	'TeamTelemetryUnavailableError',
	{},
) {}

/** Full-team reports require an explicit management grant for this exact pool. */
export function assertCanReadTeam(
	principal: TelemetryPrincipal,
	teamId: string,
) {
	return principal.kind === 'team_manager' &&
		principal.userId &&
		teamId &&
		principal.managedTeamIds.includes(teamId)
		? Effect.void
		: Effect.fail(new TeamTelemetryNotFoundError())
}

type Operation<A, E = never> = Effect.Effect<
	A,
	E | TeamTelemetryUnavailableError
>

export class TelemetryAuthPort extends Context.Service<
	TelemetryAuthPort,
	{
		resolve: () => Operation<TelemetryPrincipal | null>
	}
>()('@ai-hero/team-telemetry/Auth') {}

export class TelemetryReadPort extends Context.Service<
	TelemetryReadPort,
	{
		listTeams: (
			principal: TelemetryPrincipal,
		) => Operation<readonly TelemetryTeam[]>
		readTeam: (
			principal: TelemetryPrincipal,
			teamId: string,
		) => Operation<TeamTelemetryReport, TeamTelemetryNotFoundError>
	}
>()('@ai-hero/team-telemetry/Read') {}

export type TelemetryReadEvent = {
	viewerId: string
	surface: 'web_csv' | 'http_api' | 'cli' | 'mcp' | 'weekly_email'
	teamId: string | null
	rowCount: number
	format: 'json' | 'csv'
	weekKey?: string
}

export class TelemetryAuditPort extends Context.Service<
	TelemetryAuditPort,
	{
		record: (event: TelemetryReadEvent) => Operation<void>
	}
>()('@ai-hero/team-telemetry/Audit') {}
