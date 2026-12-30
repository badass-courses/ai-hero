import { DROVR_CONTACT_PROFILE_SYNC_EVENT } from '@/inngest/events/drovr'
import { inngest } from '@/inngest/inngest.server'
import { parseDrovrProfileSyncConfig } from '@/lib/subscriber-marketing/drovr-contact-profile-sync-requests'

export const waitingProfiles = inngest.createFunction(
	{
		id: 'waiting-profiles-v1',
		retries: 3,
		singleton: { mode: 'skip' },
		concurrency: [{ limit: 1 }],
	},
	{ cron: 'TZ=UTC 0 8 * * *' },
	async ({ step }) => {
		const [
			{ db },
			{ env },
			{ log },
			{ findWaitingProfiles, rememberRequests },
			{ drovrApiKeyForTenant, DROVR_AUTHORITY_TENANT_ID },
		] = await Promise.all([
			import('@/db'),
			import('@/env.mjs'),
			import('@/server/logger'),
			import('@/lib/subscriber-marketing/waiting-profiles'),
			import('@/lib/subscriber-marketing/drovr-shadow-emitter'),
		])
		const now = await step.run('start', async () => new Date().toISOString())
		const { count, newCount, contactIds, level, ids } = await step.run(
			'count',
			() => findWaitingProfiles(db, now),
		)
		await step.run('report', async () => {
			await log[level]('drovr.profile_sync.waiting', {
				count,
				newCount,
				contactIds,
			})
		})
		if (
			!parseDrovrProfileSyncConfig(process.env).enabled ||
			!env.DROVR_SHADOW_INGEST_URL ||
			!drovrApiKeyForTenant(DROVR_AUTHORITY_TENANT_ID)
		)
			return { count, queued: 0 }
		await step.run('reserve', () => rememberRequests(db, now, ids))
		// Match the existing restatement sweep's delivery pace.
		for (let i = 0; i < ids.length; i += 10) {
			if (i) await step.sleep(`pace-${i}`, '24s')
			await step.sendEvent(
				`request-${i}`,
				ids.slice(i, i + 10).map((contactId) => ({
					id: `waiting-profile:${now.slice(0, 10)}:${contactId}`,
					name: DROVR_CONTACT_PROFILE_SYNC_EVENT,
					data: { contactId, reason: 'restatement-due' as const },
				})),
			)
		}
		return { count, queued: ids.length }
	},
)
