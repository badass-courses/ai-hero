import { z } from 'zod'

export const TEAM_TELEMETRY_WEEKLY_DIGEST_RUN_EVENT =
	'team-telemetry/weekly-digest.requested' as const

export const weeklyDigestRun = z
	.object({
		teamId: z.string().min(1).optional(),
		userId: z.string().min(1).optional(),
		forceWeekKey: z
			.string()
			.regex(/^\d{4}-W(0[1-9]|[1-4]\d|5[0-3])$/)
			.optional(),
	})
	.strict()

export type WeeklyDigestRun = {
	name: typeof TEAM_TELEMETRY_WEEKLY_DIGEST_RUN_EVENT
	data: z.infer<typeof weeklyDigestRun>
}
