import { Buffer } from 'node:buffer'
import { Context, Effect, Schema } from 'effect'

import { formatTeamTelemetryCsv } from './csv.js'
import {
	CsvColumnMode,
	type TeamTelemetryReport,
	type TelemetryPrincipal,
} from './domain.js'
import {
	assertCanReadTeam,
	TeamTelemetryNotFoundError,
	TeamTelemetryUnavailableError,
	TelemetryAuditPort,
	TelemetryReadPort,
} from './services.js'

export const WeeklyDigestSubscription = Schema.Struct({
	teamId: Schema.NonEmptyString,
	userId: Schema.NonEmptyString,
	enabled: Schema.Boolean,
	columnMode: CsvColumnMode,
	includeBom: Schema.Boolean,
	updatedAt: Schema.NonEmptyString,
})
export type WeeklyDigestSubscription = typeof WeeklyDigestSubscription.Type

export const WeeklyDigestMessage = Schema.Struct({
	to: Schema.NonEmptyString,
	subject: Schema.NonEmptyString,
	textBody: Schema.NonEmptyString,
	htmlBody: Schema.NonEmptyString,
	attachment: Schema.Struct({
		name: Schema.NonEmptyString,
		contentType: Schema.Literal('text/csv; charset=utf-8'),
		contentBase64: Schema.NonEmptyString,
	}),
	tag: Schema.Literal('team-telemetry-weekly-digest'),
	metadata: Schema.Struct({
		teamId: Schema.NonEmptyString,
		weekKey: Schema.NonEmptyString,
	}),
})
export type WeeklyDigestMessage = typeof WeeklyDigestMessage.Type

export class TelemetryDeliveryPort extends Context.Service<
	TelemetryDeliveryPort,
	{
		sendWeeklyDigest: (
			message: WeeklyDigestMessage,
		) => Effect.Effect<void, TeamTelemetryUnavailableError>
	}
>()('@ai-hero/team-telemetry/Delivery') {}

export function isoWeekKey(date: Date): string {
	// ISO weeks belong to the year containing their Thursday.
	const thursday = new Date(date)
	thursday.setUTCHours(0, 0, 0, 0)
	thursday.setUTCDate(date.getUTCDate() + 4 - (date.getUTCDay() || 7))
	const year = thursday.getUTCFullYear()
	const week =
		1 + Math.floor((thursday.getTime() - Date.UTC(year, 0, 1)) / 604800000)
	return `${year}-W${String(week).padStart(2, '0')}`
}

type DigestOptions = {
	to: string
	weekKey: string
	columnMode: CsvColumnMode
	includeBom?: boolean
	teamPageUrl: string
}

function html(text: string) {
	return text
		.replaceAll('&', '&amp;')
		.replaceAll('<', '&lt;')
		.replaceAll('>', '&gt;')
		.replaceAll('"', '&quot;')
		.replaceAll("'", '&#39;')
}

export function renderWeeklyDigestEmail(
	report: TeamTelemetryReport,
	{ to, weekKey, columnMode, includeBom = false, teamPageUrl }: DigestOptions,
): WeeklyDigestMessage {
	const { team, rows } = report
	const date = report.asOf.slice(0, 10)
	if (!/^\d{4}-\d\d-\d\d$/.test(date)) throw new Error('Invalid report date')
	const average = rows.length
		? Math.round(
				rows.reduce((sum, row) => sum + row.completionPercent, 0) / rows.length,
			)
		: 0
	// Some organizations default to the purchaser's email address.
	const organization = team.organizationName?.includes('@')
		? null
		: team.organizationName
	const title = [team.productName, organization].filter(Boolean).join(' / ')
	const summary = `${team.seatsRedeemed} of ${team.seatsBought} seats redeemed. ${rows.length} ${rows.length === 1 ? 'learner' : 'learners'}. Average completion: ${average}%.`
	const manage = 'Manage or turn off weekly emails'
	const csv = formatTeamTelemetryCsv(report, { columnMode, includeBom })
	return {
		to,
		subject: `AI Hero team progress for ${date}`,
		textBody: `${title}\n\n${summary}\n\nSee the attached CSV for individual progress.\n\n${manage}: ${teamPageUrl}`,
		htmlBody: `<p><strong>${html(title)}</strong></p><p>${summary}</p><p>See the attached CSV for individual progress.</p><p><a href="${html(teamPageUrl)}">${manage}</a></p>`,
		attachment: {
			name: `aihero-team-progress-${date}.csv`,
			contentType: 'text/csv; charset=utf-8',
			contentBase64: Buffer.from(csv, 'utf8').toString('base64'),
		},
		tag: 'team-telemetry-weekly-digest',
		metadata: { teamId: team.teamId, weekKey },
	}
}

export const deliverWeeklyDigestForTeam = Effect.fn(
	'Telemetry.deliverWeeklyDigestForTeam',
)(function* ({
	principal,
	teamId,
	...options
}: DigestOptions & {
	principal: TelemetryPrincipal
	teamId: string
}) {
	yield* assertCanReadTeam(principal, teamId)
	const read = yield* TelemetryReadPort
	const report = yield* read.readTeam(principal, teamId)
	if (report.team.teamId !== teamId || principal.kind !== 'team_manager')
		return yield* Effect.fail(new TeamTelemetryNotFoundError())
	const message = yield* Effect.try({
		try: () => renderWeeklyDigestEmail(report, options),
		catch: () => new TeamTelemetryUnavailableError(),
	})
	// Audit the read before dispatch. No fallible work after provider acceptance.
	const audit = yield* TelemetryAuditPort
	yield* audit.record({
		viewerId: principal.userId,
		surface: 'weekly_email',
		teamId,
		rowCount: report.rows.length,
		format: 'csv',
		weekKey: options.weekKey,
	})
	const delivery = yield* TelemetryDeliveryPort
	yield* delivery.sendWeeklyDigest(message)
})
