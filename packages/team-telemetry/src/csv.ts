import type { CsvColumnMode, TeamTelemetryReport } from './domain.js'

function cell(value: string | number | boolean | null) {
	const text = String(value ?? '')
	const safe = /^[=+@\t\r\n-]/.test(text) ? "'" + text : text
	return /[",\r\n]/.test(safe) ? '"' + safe.replaceAll('"', '""') + '"' : safe
}

export function formatTeamTelemetryCsv(
	report: TeamTelemetryReport,
	{
		columnMode = 'percent',
		includeBom = false,
	}: {
		columnMode?: CsvColumnMode
		includeBom?: boolean
	} = {},
): string {
	// Keep curriculum order, independent of object key order or learner activity.
	const modes = columnMode === 'both' ? ['percent', 'ratio'] : [columnMode]
	const columns = report.modules.flatMap(({ slug }, index) =>
		modes.map((mode) => ({
			slug,
			mode,
			header: `module_${String(index + 1).padStart(2, '0')}_${slug}_${mode === 'percent' ? 'pct' : 'ratio'}`,
		})),
	)
	const header = [
		'email',
		'name',
		'redeemed_at',
		'signed_in',
		'last_active_at',
		'lessons_completed',
		'open_required_lessons',
		'completion_pct',
		...columns.map(({ header }) => header),
	]
	const lines = [header.map(cell).join(',')]
	for (const row of report.rows) {
		lines.push(
			[
				row.email,
				row.name,
				row.redeemedAt,
				row.signedIn,
				row.lastActiveAt,
				row.lessonsCompleted,
				row.openRequiredLessons,
				row.completionPercent,
				...columns.map(({ slug, mode }) => {
					const progress = row.byModule[slug]
					if (!progress) throw new Error('Incomplete team telemetry matrix')
					return mode === 'percent'
						? progress.percent
						: `${progress.completed}/${progress.total}`
				}),
			]
				.map(cell)
				.join(','),
		)
	}
	return (includeBom ? '\uFEFF' : '') + lines.join('\r\n') + '\r\n'
}
