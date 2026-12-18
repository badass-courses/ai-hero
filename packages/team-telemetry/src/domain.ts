import { Schema } from 'effect'

export const TelemetryPrincipal = Schema.Union([
	Schema.Struct({
		kind: Schema.Literal('team_manager'),
		userId: Schema.NonEmptyString,
		managedTeamIds: Schema.Array(Schema.NonEmptyString),
	}),
	Schema.Struct({
		kind: Schema.Literal('seat_holder'),
		userId: Schema.NonEmptyString,
		ownTeamIds: Schema.Array(Schema.NonEmptyString),
	}),
	Schema.Struct({
		kind: Schema.Literal('operator_admin'),
		actorId: Schema.NonEmptyString,
	}),
])
export type TelemetryPrincipal = typeof TelemetryPrincipal.Type

export const CsvColumnMode = Schema.Literals(['percent', 'ratio', 'both'])
export type CsvColumnMode = typeof CsvColumnMode.Type

export const ModuleColumn = Schema.Struct({
	moduleId: Schema.NonEmptyString,
	slug: Schema.NonEmptyString,
	title: Schema.String,
	requiredLessons: Schema.Natural,
})
export type ModuleColumn = typeof ModuleColumn.Type

const percent = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 100 }))
const instant = Schema.String.check(
	Schema.isPattern(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z$/),
)

export const LearnerMatrixRow = Schema.Struct({
	email: Schema.NullOr(Schema.String),
	name: Schema.NullOr(Schema.String),
	redeemedAt: instant,
	signedIn: Schema.Boolean,
	lastActiveAt: Schema.NullOr(instant),
	lessonsCompleted: Schema.Natural,
	openRequiredLessons: Schema.Natural,
	completionPercent: percent,
	byModule: Schema.Record(
		Schema.String,
		Schema.Struct({
			completed: Schema.Natural,
			total: Schema.Natural,
			percent,
		}),
	),
})
export type LearnerMatrixRow = typeof LearnerMatrixRow.Type

export const TelemetryTeam = Schema.Struct({
	teamId: Schema.NonEmptyString,
	organizationName: Schema.NullOr(Schema.String),
	productId: Schema.NonEmptyString,
	productName: Schema.String,
	seatsBought: Schema.Natural,
	seatsRedeemed: Schema.Natural,
	seatsUnredeemed: Schema.Natural,
})
export type TelemetryTeam = typeof TelemetryTeam.Type

export const TeamTelemetryReport = Schema.Struct({
	schemaVersion: Schema.Literal('2026-12-18.v1'),
	asOf: instant,
	pii: Schema.Literal(true),
	team: TelemetryTeam,
	modules: Schema.Array(ModuleColumn),
	rows: Schema.Array(LearnerMatrixRow),
})
export type TeamTelemetryReport = typeof TeamTelemetryReport.Type
