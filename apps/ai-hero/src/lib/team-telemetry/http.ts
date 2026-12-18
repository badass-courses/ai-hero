import { isPreviewDeployment } from '@/lib/preview-deployment.mjs'
import {
	CsvColumnMode,
	formatTeamTelemetryCsv,
	TelemetryAuditPort,
	TelemetryAuthPort,
	TelemetryReadPort,
} from '@ai-hero/team-telemetry'
import { Effect, Schema } from 'effect'

import { privateHeaders as headers } from './methods'
import { teamTelemetryLive, unavailable } from './ports'

const failure = (status: number) => new Response(null, { status, headers })

export async function teamTelemetryResponse(request: Request, teamId?: string) {
	if (isPreviewDeployment()) return failure(404)

	return Effect.gen(function* () {
		const auth = yield* TelemetryAuthPort
		const principal = yield* auth.resolve()
		if (!principal) return failure(401)
		const bearer = request.headers.has('authorization')
		const surface =
			bearer && request.headers.get('X-AI-Hero-Surface') === 'cli'
				? 'cli'
				: 'http_api'
		const viewerId =
			principal.kind === 'operator_admin' ? principal.actorId : principal.userId
		const read = yield* TelemetryReadPort
		const audit = yield* TelemetryAuditPort
		if (teamId === undefined) {
			const teams = yield* read.listTeams(principal)
			yield* audit.record({
				viewerId,
				surface,
				teamId: null,
				rowCount: teams.length,
				format: 'json',
			})
			return Response.json({ teams }, { headers })
		}

		const params = new URL(request.url).searchParams
		const format = params.get('format') ?? 'json'
		const columnMode = params.get('columnMode') ?? 'percent'
		if (
			(format !== 'csv' && format !== 'json') ||
			!Schema.is(CsvColumnMode)(columnMode)
		)
			return failure(400)

		const report = yield* read.readTeam(principal, teamId)
		const csv =
			format === 'csv'
				? yield* Effect.try({
						try: () => formatTeamTelemetryCsv(report, { columnMode }),
						catch: unavailable,
					})
				: null
		yield* audit.record({
			viewerId,
			surface: !bearer && format === 'csv' ? 'web_csv' : surface,
			teamId,
			rowCount: report.rows.length,
			format,
		})
		if (csv === null) return Response.json(report, { headers })
		const date = report.asOf.slice(0, 10)
		return new Response(csv, {
			headers: {
				...headers,
				'Content-Type': 'text/csv; charset=utf-8',
				'Content-Disposition': `attachment; filename="aihero-team-progress-${date}.csv"`,
			},
		})
	}).pipe(
		Effect.provide(teamTelemetryLive(request)),
		Effect.catchTags({
			TeamTelemetryNotFoundError: () => Effect.succeed(failure(404)),
			TeamTelemetryUnavailableError: () => Effect.succeed(failure(503)),
		}),
		Effect.catchCause(() => Effect.succeed(failure(500))),
		Effect.runPromise,
	)
}
