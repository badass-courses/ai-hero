import { randomUUID } from 'node:crypto'
import { env } from '@/env.mjs'
import {
	TEAM_TELEMETRY_WEEKLY_DIGEST_RUN_EVENT,
	weeklyDigestRun,
} from '@/inngest/events/team-telemetry-weekly-digest'
import { inngest } from '@/inngest/inngest.server'
import { skipPreviewEffect } from '@/lib/preview-effects'
import {
	postmarkDigestDelivery,
	UnconfirmedDigestDelivery,
} from '@/lib/team-telemetry/digest-delivery'
import { verifiedDigestRecipient } from '@/lib/team-telemetry/digest-recipient'
import { weeklyDigestStore as store } from '@/lib/team-telemetry/digest-store'
import {
	resolvePrincipalForUserId,
	teamTelemetryAudit,
	teamTelemetryReads,
} from '@/lib/team-telemetry/ports'
import { log } from '@/server/logger'
import {
	assertCanReadTeam,
	deliverWeeklyDigestForTeam,
	isoWeekKey,
	TeamTelemetryUnavailableError,
	TelemetryDeliveryPort,
} from '@ai-hero/team-telemetry'
import { Effect } from 'effect'

async function resolveTarget(weekKey: string, teamId: string, userId: string) {
	// The list step can be replayed long after an opt-out or grant change.
	const [sub] = await store.listForUser(userId, [teamId])
	if (!sub?.enabled) return 'disabled' as const
	const [principal, to] = await Promise.all([
		resolvePrincipalForUserId(userId),
		verifiedDigestRecipient(userId),
	])
	if (
		!to ||
		principal.kind !== 'team_manager' ||
		principal.userId !== userId ||
		(await Effect.runPromise(
			Effect.isFailure(assertCanReadTeam(principal, teamId)),
		))
	) {
		await store.remove(teamId, userId)
		await log.info('team_telemetry.weekly_digest.skipped_revoked', {
			viewerId: userId,
			teamId,
			weekKey,
		})
		return 'skipped_revoked' as const
	}
	return { sub, principal, to }
}

class DigestSkipped extends TeamTelemetryUnavailableError {
	constructor(readonly outcome: 'disabled' | 'skipped_revoked') {
		super()
	}
}

async function deliver(weekKey: string, teamId: string, userId: string) {
	const target = await resolveTarget(weekKey, teamId, userId)
	if (typeof target === 'string') return target
	const { sub, principal, to } = target
	const claimToken = randomUUID()
	if (!(await store.claimWeekSend(weekKey, teamId, userId, claimToken)))
		return 'already_sent'
	try {
		await deliverWeeklyDigestForTeam({
			principal,
			teamId,
			to,
			weekKey,
			columnMode: sub.columnMode,
			includeBom: sub.includeBom,
			teamPageUrl: new URL('/team', env.NEXT_PUBLIC_URL).href,
		}).pipe(
			Effect.provide(teamTelemetryReads),
			Effect.provide(teamTelemetryAudit),
			// Report generation can outlive a grant, address change or opt-out.
			Effect.updateService(TelemetryDeliveryPort, (delivery) => ({
				sendWeeklyDigest: (message) =>
					Effect.gen(function* () {
						const live = yield* Effect.tryPromise({
							try: () => resolveTarget(weekKey, teamId, userId),
							catch: () => new TeamTelemetryUnavailableError(),
						})
						if (typeof live === 'string')
							return yield* Effect.fail(new DigestSkipped(live))
						return yield* delivery.sendWeeklyDigest({ ...message, to: live.to })
					}),
			})),
			Effect.provide(postmarkDigestDelivery),
			Effect.runPromise,
		)
		return 'sent'
	} catch (error) {
		if (error instanceof UnconfirmedDigestDelivery) {
			await log.error('team_telemetry.weekly_digest.unconfirmed', {
				viewerId: userId,
				teamId,
				weekKey,
			})
			return 'unconfirmed'
		}
		await store.releaseWeekSend(weekKey, teamId, userId, claimToken)
		if (error instanceof DigestSkipped) return error.outcome
		throw error
	}
}

export const teamTelemetryWeeklyDigest = inngest.createFunction(
	{
		id: 'team-telemetry-weekly-digest',
		name: 'Weekly team progress CSV',
		concurrency: { limit: 4 },
	},
	[
		{ cron: 'TZ=UTC 0 13 * * 1' },
		{ event: TEAM_TELEMETRY_WEEKLY_DIGEST_RUN_EVENT },
	],
	async ({ event, step }) => {
		if (skipPreviewEffect('email')) return { outcome: 'preview' }
		const { weekKey, targets } = await step.run(
			'weekly-digest-targets',
			async () => {
				const input = weeklyDigestRun.safeParse(
					event.name === TEAM_TELEMETRY_WEEKLY_DIGEST_RUN_EVENT
						? event.data
						: {},
				)
				if (!input.success) throw new Error('Invalid weekly digest filters')
				const filter = input.data
				const subscriptions = await store.listAll().catch(() => {
					throw new Error('Weekly digest subscriptions unavailable')
				})
				return {
					weekKey:
						filter.forceWeekKey ?? isoWeekKey(new Date(event.ts ?? Date.now())),
					targets: subscriptions
						.filter(
							({ enabled, teamId, userId }) =>
								enabled &&
								(!filter.teamId || filter.teamId === teamId) &&
								(!filter.userId || filter.userId === userId),
						)
						.map(({ teamId, userId }) => ({ teamId, userId })),
				}
			},
		)
		// Inngest persists step results and errors. Keep all PII inside the step.
		return Promise.all(
			targets.map(({ teamId, userId }) =>
				step.run(`${weekKey}:${teamId}:${userId}`, async () => {
					try {
						return await deliver(weekKey, teamId, userId)
					} catch {
						throw new Error('Weekly digest delivery unavailable')
					}
				}),
			),
		)
	},
)
