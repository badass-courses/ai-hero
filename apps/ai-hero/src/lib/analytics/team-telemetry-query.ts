import type { SQL } from 'drizzle-orm'
import type {
	ModuleColumn,
	TeamTelemetryReport,
	TelemetryTeam,
} from '@ai-hero/team-telemetry'

import { countOf, rowsOf, type LearningNode } from './learning-progress'
import { readLearningStructure } from './learning-progress-query'
import {
	formatLearningTeamMember,
	learningTeamSeats,
	openRequiredLessonIds,
	openWorkshops,
	type LearningTeamMemberRow,
	type LearningTeamRow,
} from './learning-teams'
import {
	learningTeamMembersSql,
	learningTeamsSql,
	LearningTeamNotFoundError,
} from './learning-teams-query'

type Execute = (query: SQL) => Promise<unknown>

/** Only canonical bulk coupon ids. Never resolve a purchase alias for an export. */
export async function listTelemetryTeams(
	execute: Execute,
	teamIds: readonly string[],
): Promise<TelemetryTeam[]> {
	if (!teamIds.length) return []
	const allowed = new Set(teamIds)
	const teams = rowsOf<LearningTeamRow>(
		await execute(
			learningTeamsSql(
				{ kind: 'managed', teamIds },
				{ withOrganization: true },
			),
		),
		'Managed teams',
	)
	return teams
		.filter((team) => allowed.has(team.teamId))
		.map((team) => {
			const seats = learningTeamSeats(team)
			return {
				teamId: team.teamId,
				productId: team.productId,
				productName: team.productName,
				organizationName: team.organizationName,
				seatsBought: seats.bought,
				seatsRedeemed: seats.redeemed,
				seatsUnredeemed: seats.unredeemed,
			}
		})
}

function moduleColumns(workshops: LearningNode[]): ModuleColumn[] {
	const used = new Set<string>()
	return workshops.map(({ id, slug, title, lessonIds }) => {
		const base = slug || id
		let key = base
		for (let i = 2; used.has(key); i++) key = `${base}_${i}`
		used.add(key)
		return { moduleId: id, slug: key, title, requiredLessons: lessonIds.length }
	})
}

function percentage(completed: number, total: number) {
	if (completed > total)
		throw new Error('Team progress counts do not reconcile')
	return total ? Math.round((100 * completed) / total) : 0
}

type MatrixRow = LearningTeamMemberRow & { openCompleted: unknown } & Record<
		string,
		unknown
	>

/** Uncached PII. The read port authorizes the exact team before this query. */
export async function readTeamTelemetry(
	execute: Execute,
	teamId: string,
	asOf: Date,
): Promise<TeamTelemetryReport> {
	const [team] = await listTelemetryTeams(execute, [teamId])
	if (!team) throw new LearningTeamNotFoundError()
	const structure = await readLearningStructure(execute, team.productId, asOf)
	const open = openRequiredLessonIds(structure)
	const nodes = openWorkshops(structure)
	const modules = moduleColumns(nodes)
	const members = rowsOf<MatrixRow>(
		await execute(
			learningTeamMembersSql(team, { ...structure, nodes }, undefined, open),
		),
		'Team progress matrix',
	)
	return {
		schemaVersion: '2026-12-18.v1',
		asOf: asOf.toISOString(),
		pii: true,
		team,
		modules,
		rows: members.map((row) => {
			const {
				email,
				name,
				redeemedAt,
				signedIn,
				lastActiveAt,
				lessonsCompleted,
			} = formatLearningTeamMember(row, modules.length, false)
			return {
				email,
				name,
				redeemedAt,
				signedIn,
				lastActiveAt,
				lessonsCompleted,
				openRequiredLessons: open.length,
				completionPercent: percentage(
					countOf(row.openCompleted, 'open completions'),
					open.length,
				),
				byModule: Object.fromEntries(
					modules.map(({ slug, requiredLessons: total }, index) => {
						const completed = total
							? countOf(row[`d${index}`], 'workshop completions')
							: 0
						return [
							slug,
							{ completed, total, percent: percentage(completed, total) },
						]
					}),
				),
			}
		}),
	}
}
